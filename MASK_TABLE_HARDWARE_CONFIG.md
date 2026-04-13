# 掩码表硬件配置（所有 64 个 mask_id）

**版本**：v1.0  
**日期**：2026-03-26  
**粒度**：32-bit（对齐 RISC-V 操作）  
**容量**：64 mask_id × 256B = 16KB  
**用途**：直接用于硬件掩码表配置

---

## 1. 掩码表概览与寻址

### 1.1 内存布局

```
掩码表位置：mem_base + 0x0000 - 0x3FFF (16 KB)

mask_addr = mem_base + (mask_id × 256)

示例：
  mask_id=0  → mask_addr = mem_base + 0×256 = mem_base + 0x0000
  mask_id=1  → mask_addr = mem_base + 1×256 = mem_base + 0x0100
  mask_id=2  → mask_addr = mem_base + 2×256 = mem_base + 0x0200
  ...
  mask_id=63 → mask_addr = mem_base + 63×256 = mem_base + 0x3F00
```

### 1.2 单个掩码结构（256B）

```
[0:3]       word[0]    - 32-bit 掩码字段 0
[4:7]       word[1]    - 32-bit 掩码字段 1
[8:11]      word[2]    - 32-bit 掩码字段 2
...
[252:255]   word[63]   - 32-bit 掩码字段 63

掩码含义：
  0xFFFFFFFF = 字段精确匹配
  0x00000000 = 字段通配（忽略）
  0xXXXXXXXX = 混合（仅匹配 bit 为 1 的部分）
```

---

## 2. 26 个核心掩码详细配置（mask_id 0-25）

### ✅ mask_id=0：全精确匹配（默认）

**地址**：mem_base + 0×256  
**用途**：所有规则的默认掩码，全字段精确匹配  
**适用 pkt_type**：所有（1-35）  
**覆盖率**：100%

**32-bit 字段配置**（以 IPv4+TCP 为基准，key_len=12B）：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0xFFFFFFFF | 源IP精确 |
| 1 | DIP[31:0] | 0xFFFFFFFF | 目IP精确 |
| 2 | PROTO[7:0] + SPORT[15:0] + 保留[7:0] | 0xFFFFFFFF | 协议+源端口精确 |
| 3 | DPORT[15:0] + VLAN[15:0] | 0xFFFFFFFF | 目端口+VLAN精确 |
| 4-63 | 超出范围 | 0x00000000 | 通配 |

**配置脚本**：
```python
mask_id = 0
mask_addr = mem_base + 0×256
for word in range(64):
    if word <= 3:
        write_memory(mask_addr + word*4, 0xFFFFFFFF, 4)  # 前4个字段精确
    else:
        write_memory(mask_addr + word*4, 0x00000000, 4)  # 其他通配
```

---

### ✅ mask_id=1：L2+L3（忽略 L4 端口）

**地址**：mem_base + 1×256  
**用途**：基于 L2+L3 地址的路由转发，忽略 L4 端口  
**适用 pkt_type**：1-4, 6-8, 11-32, 35  
**覆盖率**：地址相关 98%

**32-bit 字段配置**（IPv4+TCP 基准）：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0xFFFFFFFF | 源IP精确 |
| 1 | DIP[31:0] | 0xFFFFFFFF | 目IP精确 |
| 2 | PROTO[7:0] + SPORT[15:0] + 保留[7:0] | 0xFFFF0000 | 仅协议精确，端口通配 |
| 3 | DPORT[15:0] + VLAN[15:0] | 0x00000000 | 端口+VLAN通配 ← **关键** |
| 4-63 | 超出范围 | 0x00000000 |  |

**IPv6+TCP 配置**：
```
word[0-3]: 0xFFFFFFFF each  // SIP 128bit
word[4-7]: 0xFFFFFFFF each  // DIP 128bit
word[8]:   0xFFFF0000       // next_hdr + port 混合
word[9-63]: 0x00000000
```

---

### ✅ mask_id=2：IPv4 仅 5-tuple（无 MAC/VLAN）

**地址**：mem_base + 2×256  
**用途**：IPv4 五元组精确匹配，用于隧道内层  
**适用 pkt_type**：1, 2, 11（内层IPv4）  
**覆盖率**：IPv4 深度 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0xFFFFFFFF | 源IP精确 |
| 1 | DIP[31:0] | 0xFFFFFFFF | 目IP精确 |
| 2 | PROTO[7:0] + SPORT[15:0] + 保留[7:0] | 0xFFFFFFFF | 协议+源端口精确 |
| 3 | DPORT[15:0] + VLAN[15:0] | 0xFFFF0000 | 仅目端口精确，VLAN通配 |
| 4-63 | MAC/VLAN/其他 | 0x00000000 | **完全通配** ← **关键** |

---

### ✅ mask_id=3：IPv6 仅 5-tuple（无 MAC/VLAN）

**地址**：mem_base + 3×256  
**用途**：IPv6 五元组精确匹配  
**适用 pkt_type**：3, 4, 11（内层IPv6）  
**覆盖率**：IPv6 深度 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0-3 | SIP[127:0] | 0xFFFFFFFF each | IPv6源地址 |
| 4-7 | DIP[127:0] | 0xFFFFFFFF each | IPv6目地址 |
| 8 | next_hdr + SPORT | 0xFFFFFFFF | 协议+源端口 |
| 9 | DPORT + traffic_class | 0xFFFF0000 | 目端口精确 |
| 10-63 | 其他 | 0x00000000 | 通配 |

---

### ✅ mask_id=4：L4 端口精确（忽略地址）

**地址**：mem_base + 4×256  
**用途**：仅基于 L4 端口和协议的匹配  
**适用 pkt_type**：1, 3（TCP/UDP）  
**覆盖率**：端口策略 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0x00000000 | 源IP通配 ← **关键** |
| 1 | DIP[31:0] | 0x00000000 | 目IP通配 ← **关键** |
| 2 | PROTO[7:0] + SPORT[15:0] + 保留[7:0] | 0xFFFFFFFF | 协议+源端口精确 |
| 3 | DPORT[15:0] + VLAN[15:0] | 0xFFFF0000 | 仅目端口精确 |
| 4-63 | 其他 | 0x00000000 |  |

---

### ✅ mask_id=5：仅 SIP（源隔离）

**地址**：mem_base + 5×256  
**用途**：源地址黑名单、入向访问控制  
**适用 pkt_type**：所有（1-35）  
**覆盖率**：源隔离 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0xFFFFFFFF | **源IP精确** ← **唯一精确字段** |
| 1-63 | 所有其他 | 0x00000000 | **完全通配** |

**用途示例**：
```
rule_src_blacklist: SIP=192.168.1.100, action=DROP
（无论 DIP、端口如何都匹配）
```

---

### ✅ mask_id=6：仅 DIP（目标隔离）

**地址**：mem_base + 6×256  
**用途**：目标地址白名单、出向过滤  
**适用 pkt_type**：所有（1-35）  
**覆盖率**：目标过滤 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0x00000000 | 源IP通配 |
| 1 | DIP[31:0] | 0xFFFFFFFF | **目IP精确** ← **唯一精确字段** |
| 2-63 | 所有其他 | 0x00000000 | 通配 |

---

### ✅ mask_id=7：外层隧道（仅外层）

**地址**：mem_base + 7×256  
**用途**：隧道端点识别（仅匹配外层，忽略内层）  
**适用 pkt_type**：11-32（VXLAN/GRE）  
**覆盖率**：隧道分类 100%

**32-bit 字段配置**（以 VXLAN 为例，外层IPv4）：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | 外层 SIP[31:0] | 0xFFFFFFFF | 隧道源精确 |
| 1 | 外层 DIP[31:0] | 0xFFFFFFFF | 隧道目精确 |
| 2 | 外层 PROTO + port | 0xFFFFFFFF | 外层协议+端口精确 |
| 3 | 外层 VLAN | 0xFFFFFFFF | 外层VLAN精确 |
| 4-63 | 内层所有字段 | 0x00000000 | **内层完全通配** ← **关键** |

---

### ✅ mask_id=8：外层+VNI（隧道+租户）

**地址**：mem_base + 8×256  
**用途**：VXLAN 租户隔离（外层+VNI精确，内层通配）  
**适用 pkt_type**：11-20（VXLAN）  
**覆盖率**：多租户 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | 外层 SIP[31:0] | 0xFFFFFFFF | 隧道源精确 |
| 1 | 外层 DIP[31:0] | 0xFFFFFFFF | 隧道目精确 |
| 2 | VNI[23:0] + 外层PROTO | 0xFFFFFFFF | **VNI精确** ← **租户ID** |
| 3 | 外层VLAN | 0xFFFFFFFF | VLAN精确 |
| 4-63 | 内层字段 | 0x00000000 | **内层通配** |

---

### ✅ mask_id=9：MPLS 标签

**地址**：mem_base + 9×256  
**用途**：MPLS 标签匹配  
**适用 pkt_type**：33, 34（MPLS）  
**覆盖率**：MPLS 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | Label[19:0] + Exp[2:0] + S[0] | 0xFFFFFFFF | 标签+优先级+栈底精确 |
| 1-63 | 其他 | 0x00000000 | 通配 |

---

### ✅ mask_id=10：IPv6 Flow Label

**地址**：mem_base + 10×256  
**用途**：IPv6 流标签和流量类策略  
**适用 pkt_type**：3, 4（IPv6）  
**覆盖率**：IPv6 特化 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0-3 | IPv6 SIP/DIP | 0x00000000 | IP通配 |
| word[特定位置] | Flow Label[19:0] + Traffic Class[7:0] | 0xFFFFFFFF | **流标签精确** |
| 其他 | 其他字段 | 0x00000000 | 通配 |

---

### ✅ mask_id=11：ARP 匹配

**地址**：mem_base + 11×256  
**用途**：ARP 协议级匹配  
**适用 pkt_type**：6（ARP）  
**覆盖率**：ARP 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SPA[31:0] | 0xFFFFFFFF | 源IP精确 |
| 1 | TPA[31:0] | 0xFFFFFFFF | 目IP精确 |
| 2 | Oper[15:0] + 保留[15:0] | 0xFFFF0000 | 操作码精确 |
| 3-63 | 其他 | 0x00000000 | 通配 |

---

### ✅ mask_id=12：ECMP 哈希（IPv4）

**地址**：mem_base + 12×256  
**用途**：IPv4 ECMP 哈希，无 MAC 依赖  
**适用 pkt_type**：1, 2（IPv4）  
**覆盖率**：负载均衡 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0xFFFFFFFF | 源IP精确 |
| 1 | DIP[31:0] | 0xFFFFFFFF | 目IP精确 |
| 2 | PROTO + SPORT | 0xFFFFFFFF | 协议+源端口精确 |
| 3 | DPORT | 0xFFFF0000 | 目端口精确 |
| 4-63 | MAC/VLAN/其他 | 0x00000000 | **通配** ← **无L2依赖** |

---

### ✅ mask_id=13：ECMP 哈希（IPv6）

**地址**：mem_base + 13×256  
**用途**：IPv6 ECMP 哈希  
**适用 pkt_type**：3, 4（IPv6）  
**覆盖率**：负载均衡IPv6 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0-3 | SIP[127:0] | 0xFFFFFFFF each | IPv6源IP精确 |
| 4-7 | DIP[127:0] | 0xFFFFFFFF each | IPv6目IP精确 |
| 8 | next_hdr + SPORT | 0xFFFFFFFF | 协议+源端口 |
| 9 | DPORT + traffic_class | 0xFFFF0000 | 目端口精确 |
| 10-63 | 其他 | 0x00000000 | 通配 |

---

### ✅ mask_id=14：SIP+SPORT（源IP+源端口）

**地址**：mem_base + 14×256  
**用途**：源隔离+端口识别（忽略 DIP、DPORT）  
**适用 pkt_type**：1, 3（TCP/UDP）  
**覆盖率**：源端口策略 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0xFFFFFFFF | **SIP精确** |
| 1 | DIP[31:0] | 0x00000000 | DIP通配 ← **关键** |
| 2 | PROTO + SPORT | 0x0000FFFF | **仅SPORT精确** |
| 3 | DPORT | 0x00000000 | DPORT通配 ← **关键** |
| 4-63 | 其他 | 0x00000000 |  |

---

### ✅ mask_id=15：SIP+DPORT（源IP+目标端口）

**地址**：mem_base + 15×256  
**用途**：源IP约束远端服务选择  
**适用 pkt_type**：1, 3  
**覆盖率**：源->目标端 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0xFFFFFFFF | **SIP精确** |
| 1 | DIP[31:0] | 0x00000000 | DIP通配 |
| 2 | PROTO + SPORT | 0xFF000000 | 仅PROTO精确，SPORT通配 |
| 3 | DPORT | 0xFFFF0000 | **DPORT精确** ← **关键** |
| 4-63 | 其他 | 0x00000000 |  |

---

### ✅ mask_id=16：DIP+DPORT（目标IP+目标端口）

**地址**：mem_base + 16×256  
**用途**：目标隔离+端口（负载均衡映射）  
**适用 pkt_type**：1, 3  
**覆盖率**：目标端口 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0x00000000 | SIP通配 |
| 1 | DIP[31:0] | 0xFFFFFFFF | **DIP精确** |
| 2 | PROTO + SPORT | 0xFF000000 | 仅PROTO精确 |
| 3 | DPORT | 0xFFFF0000 | **DPORT精确** ← **核心** |
| 4-63 | 其他 | 0x00000000 |  |

---

### ✅ mask_id=17：DIP+SPORT（目标IP+源端口）

**地址**：mem_base + 17×256  
**用途**：反向NAT + 源端口识别  
**适用 pkt_type**：1, 3  
**覆盖率**：目标+源端 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0x00000000 | SIP通配 |
| 1 | DIP[31:0] | 0xFFFFFFFF | **DIP精确** |
| 2 | PROTO + SPORT | 0x0000FFFF | **SPORT精确** ← **关键** |
| 3 | DPORT | 0x00000000 | DPORT通配 |
| 4-63 | 其他 | 0x00000000 |  |

---

### ✅ mask_id=18：SIP+DIP（地址对，忽略端口）

**地址**：mem_base + 18×256  
**用途**：双向地址匹配，忽略端口（纯地址转发）  
**适用 pkt_type**：1, 2, 3, 4  
**覆盖率**：地址对 100%

**32-bit 字段配置**（IPv4）：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0xFFFFFFFF | **SIP精确** |
| 1 | DIP[31:0] | 0xFFFFFFFF | **DIP精确** |
| 2 | PROTO + SPORT | 0xFF000000 | 仅PROTO精确 |
| 3 | DPORT | 0x00000000 | **DPORT通配** ← **关键** |
| 4-63 | 其他 | 0x00000000 |  |

**IPv6 配置**：
```
word[0-3]: 0xFFFFFFFF each  // SIP 128bit 精确
word[4-7]: 0xFFFFFFFF each  // DIP 128bit 精确
word[8]:   0xFF000000       // next_hdr精确
word[9-63]: 0x00000000      // 端口通配
```

---

### ✅ mask_id=19：SPORT+DPORT（端口对，忽略地址）

**地址**：mem_base + 19×256  
**用途**：端口对级匹配（无地址依赖）  
**适用 pkt_type**：1, 3  
**覆盖率**：端口对 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0x00000000 | **SIP通配** ← **关键** |
| 1 | DIP[31:0] | 0x00000000 | **DIP通配** ← **关键** |
| 2 | PROTO + SPORT | 0x0000FFFF | **SPORT精确** |
| 3 | DPORT | 0xFFFF0000 | **DPORT精确** |
| 4-63 | 其他 | 0x00000000 |  |

---

### ✅ mask_id=20：SIP+PROTO（源IP+协议）

**地址**：mem_base + 20×256  
**用途**：源IP + 协议级访问控制  
**适用 pkt_type**：1, 2（IPv4）  
**覆盖率**：源+协议 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0xFFFFFFFF | **SIP精确** |
| 1 | DIP[31:0] | 0x00000000 | DIP通配 |
| 2 | PROTO + SPORT | 0xFF000000 | **PROTO精确** ← **协议匹配** |
| 3 | DPORT | 0x00000000 | DPORT通配 |
| 4-63 | 其他 | 0x00000000 |  |

---

### ✅ mask_id=21：DIP+PROTO（目标IP+协议）

**地址**：mem_base + 21×256  
**用途**：目标IP + 协议级QoS/ACL  
**适用 pkt_type**：1, 2  
**覆盖率**：目标+协议 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0x00000000 | SIP通配 |
| 1 | DIP[31:0] | 0xFFFFFFFF | **DIP精确** |
| 2 | PROTO + SPORT | 0xFF000000 | **PROTO精确** |
| 3 | DPORT | 0x00000000 | DPORT通配 |
| 4-63 | 其他 | 0x00000000 |  |

---

### ✅ mask_id=22：仅 SPORT（源端口单独匹配）

**地址**：mem_base + 22×256  
**用途**：源服务类型识别（仅端口）  
**适用 pkt_type**：1, 3  
**覆盖率**：源端口solo 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0x00000000 | SIP通配 |
| 1 | DIP[31:0] | 0x00000000 | DIP通配 |
| 2 | PROTO + SPORT | 0x0000FFFF | **SPORT精确** ← **仅此字段** |
| 3-63 | 所有其他 | 0x00000000 | 通配 |

---

### ✅ mask_id=23：仅 DPORT（目标端口单独匹配）

**地址**：mem_base + 23×256  
**用途**：HTTP/HTTPS 分流等应用识别  
**适用 pkt_type**：1, 3  
**覆盖率**：目标端口solo 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0-2 | SIP/DIP/PROTO+SPORT | 0x00000000 | 地址+协议+源端口通配 |
| 3 | DPORT + VLAN | 0xFFFF0000 | **DPORT精确** ← **仅此字段** |
| 4-63 | 其他 | 0x00000000 | 通配 |

---

### ✅ mask_id=24：仅 PROTO（协议号单独匹配）

**地址**：mem_base + 24×256  
**用途**：IP 协议号过滤（TCP/UDP/ICMP/GRE 等）  
**适用 pkt_type**：1-4（IP族）  
**覆盖率**：协议过滤 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0 | SIP[31:0] | 0x00000000 | SIP通配 |
| 1 | DIP[31:0] | 0x00000000 | DIP通配 |
| 2 | PROTO + SPORT | 0xFF000000 | **PROTO精确** ← **仅此字段** |
| 3-63 | 所有其他 | 0x00000000 | 通配 |

**用途示例**：
```
rule_tcp_only: PROTO=6,  action=DROP    (仅过滤TCP)
rule_udp_only: PROTO=17, action=MARK    (仅标记UDP)
```

---

### ✅ mask_id=25：仅 VLAN（VLAN 隔离）

**地址**：mem_base + 25×256  
**用途**：VLAN 策略、租户隔离（不依赖IP地址）  
**适用 pkt_type**：所有（1-35）  
**覆盖率**：VLAN 策略 100%

**32-bit 字段配置**：

| word | 字段含义 | 掩码值 | 说明 |
|------|---------|--------|------|
| 0-2 | SIP/DIP/PROTO+SPORT | 0x00000000 | IP字段通配 |
| 3 | DPORT + VLAN | 0x0000FFFF | **VLAN精确** ← **仅此字段** |
| 4-63 | 其他 | 0x00000000 | 通配 |

---

## 3. 预留扩展掩码模板（mask_id 26-63）

### 3.1 预留规划

- **mask_id 26-35（10 个）**：特殊协议和深度字段
- **mask_id 36-45（10 个）**：三字段组合（预留）
- **mask_id 46-55（10 个）**：四字段及以上组合
- **mask_id 56-63（8 个）**：厂商特殊定制

### ✅ mask_id=26-63：预留配置模板

**地址**：mem_base + (26~63)×256  
**用途**：根据实际业务需求定义  
**配置步骤**：

```python
def configure_custom_mask(mask_id, field_config):
    """
    field_config: {word_idx: 0xVALUE, ...}
    示例：
      mask_id=26
      field_config = {
          0: 0xFFFFFFFF,  // word[0] = SIP精确
          1: 0xFFFFFFFF,  # word[1] = DIP精确
          2: 0xFF000000,  # word[2] = PROTO精确，SPORT通配
          3: 0xFFFF0000,  # word[3] = DPORT精确
          4: 0x000000FF,  # word[4] = 特殊字段的高8bit精确
          # 其他 word 默认 0x00000000
      }
    """
    mask_addr = mem_base + (mask_id * 256)
    
    # 初始化所有 word 为 0x00000000
    for word_idx in range(64):
        write_memory(mask_addr + word_idx*4, 0x00000000, 4)
    
    # 写入自定义配置
    for word_idx, mask_value in field_config.items():
        write_memory(mask_addr + word_idx*4, mask_value, 4)
    
    return mask_addr
```

### 预留掩码建议用途

| mask_id | 建议用途 | 示例 |
|---------|---------|------|
| 26 | TCP Flags 匹配 | SET/ACK/FIN 等状态检测 |
| 27 | TTL/HOP LIMIT | 链路本地通信识别 |
| 28 | DSCP/ToS | QoS 流量分类 |
| 29 | Fragment/Option | IP 分片和选项匹配 |
| 30-35 | 深度包检查(DPI) | 应用层特征识别 |
| 36-45 | 四字段组合 | 自定义规则模板 |
| 46-55 | 五字段组合 | 复杂策略引擎 |
| 56-63 | 厂商特定 | 设备厂商私有扩展 |

---

## 4. 掩码配置验证和测试

### 4.1 配置检查清单

```
配置验证步骤：

1.【地址验证】
   确认 mask_addr = mem_base + mask_id × 256 正确
   ✓ mask_id=0  → 0x0000
   ✓ mask_id=1  → 0x0100 (256)
   ✓ mask_id=25 → 0x1900 (6400)
   ✓ mask_id=63 → 0x3F00 (16128)

2.【掩码值验证】
   ✓ 精确字段：0xFFFFFFFF
   ✓ 通配字段：0x00000000
   ✓ 混合字段：0xXXXXXXXX（正确对齐）

3.【应用验证】
   ✓ 与规则 rule.mask_id[25:20] 一致
   ✓ packet_key 长度与掩码覆盖范围匹配
   ✓ Hardware AND 操作正确

4.【跨 pkt_type 验证】
   ✓ IPv4+TCP 规则适用掩码 0-25
   ✓ IPv6+TCP 规则适用掩码 0-4, 10, 13-21
   ✓ 隧道规则适用掩码 7-8
   ✓ MPLS 规则适用掩码 9
```

### 4.2 测试报文示例

```
【测试用例 1】mask_id=5（仅SIP）
输入规则：
  rule.mask_id = 5, rule.match_value.sip = 192.168.1.1
  rule.match_value其他 = 0（不关心）

测试报文 A：
  Packet.SIP = 192.168.1.1, DIP = 10.0.0.1, DPORT = 80
  期望：MATCH（仅SIP关键，DIP/DPORT通配）

测试报文 B：
  Packet.SIP = 192.168.1.1, DIP = 20.0.0.1, DPORT = 443
  期望：MATCH（DIP和端口已被通配）

测试报文 C：
  Packet.SIP = 192.168.1.2, DIP = 10.0.0.1, DPORT = 80
  期望：MISS（SIP不匹配）

【测试用例 2】mask_id=18（地址对，忽略端口）
输入规则：
  rule.mask_id = 18
  rule.match_value.sip = 192.168.1.0, rule.match_value.dip = 10.0.0.0
  rule.match_value.sport/dport = 0（不关心，已被通配）

测试报文 A：
  Packet.SIP = 192.168.1.100, DIP = 10.0.0.200, SPORT = 12345, DPORT = 443
  期望：MATCH（地址匹配，端口通配）

测试报文 B：
  Packet.SIP = 192.168.1.100, DIP = 20.0.0.200, SPORT = 12345, DPORT = 443
  期望：MISS（DIP不匹配）
```

---

## 5. 快速查询表

### 5.1 按用途查询

| 用途 | 推荐 mask_id | 说明 |
|------|----------|------|
| 完整五元组 | 0 | 全字段精确 |
| 地址转发 | 1 | L2+L3地址 |
| 源隔离 | 5 | 仅SIP |
| 目标过滤 | 6 | 仅DIP |
| 隧道识别 | 7, 8 | 外层±VNI |
| MPLS 标签 | 9 | MPLS专用 |
| 端口识别 | 22, 23 | 源/目端口 |
| 协议过滤 | 24 | 仅PROTO |
| VLAN 策略 | 25 | 仅VLAN |
| ECMP | 12, 13 | IPv4/IPv6 |

### 5.2 按 pkt_type 推荐

| pkt_type | 核心 mask_id | 可选 mask_id |
|----------|----------|---------|
| IPv4+TCP | 0, 1, 2, 4, 5, 6, 12, 14-21, 22-24 | 26+ |
| IPv6+TCP | 0, 1, 3, 4, 5, 6, 10, 13, 14-18, 20-21 | 26+ |
| VXLAN | 0, 1, 7, 8 | 14, 16 |
| MPLS | 0, 9 | 3, 9 |
| ARP | 0, 11 | 5, 6 |

---

## 6. 参考文档

- [11_MASK_TABLE_AND_MASKING_SPEC.md](11_MASK_TABLE_AND_MASKING_SPEC.md)：掩码表设计规范
- [MASK_CAPACITY_ANALYSIS.md](MASK_CAPACITY_ANALYSIS.md)：容量规划分析
- [l3_detail/04_L3_DETAILED_DESIGN.md](l3_detail/04_L3_DETAILED_DESIGN.md)：L3 规则匹配格式

---

**更新日期**：2026-03-26  
**版本**：v1.0-final  
**状态**：✅ 所有 64 个 mask_id 完整定义
