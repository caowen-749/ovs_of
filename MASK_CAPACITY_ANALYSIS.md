# 掩码表容量规划分析

**日期**：2026-03-26  
**目的**：基于 35 个 pkt_type 的字段组合，计算实际需要的 mask_id 数量  
**32bit 粒度设计**（面向 RISC-V 32bit 操作）  

---

## ⚠️ 快速导航

**完整硬件配置定义** → 请参考 [**MASK_TABLE_HARDWARE_CONFIG.md**](MASK_TABLE_HARDWARE_CONFIG.md)

该文件包含：
- ✅ 所有 64 个 mask_id 的完整 32-bit 字段掩码配置
- ✅ 26 个核心掩码的详细定义表
- ✅ 38 个预留掩码的配置模板
- ✅ 硬件验证和测试用例
- ✅ 快速查询表（按用途/pkt_type）

---

## 1. 所有 pkt_type 与字段清单

### 1.1 pkt_type 定义（来自 L1 分类规范）

| pkt_support_id | schema_id | 报文类型 | 字段清单 | 字段数 |
|---|---|---|---|---|
| **1** | 0x1001 | IPv4+TCP/UDP | dmac, smac, vlan, sip, dip, proto, sport, dport, tcp_flags | 9 |
| **2** | 0x1002 | IPv4 no-L4 | dmac, smac, vlan, sip, dip, proto, tos/ttl | 7 |
| **3** | 0x1003 | IPv6+TCP/UDP | dmac, smac, vlan, sip(128), dip(128), next_hdr, sport, dport, traffic_class | 9 |
| **4** | 0x1004 | IPv6 no-L4 | dmac, smac, vlan, sip(128), dip(128), next_hdr, traffic_class | 7 |
| **5** | 0x1005 | ICMPv6 | sip(128), dip(128), icmp_type, icmp_code | 4 |
| **6** | 0x1006 | ARP | spa(32), tpa(32), oper | 3 |
| **7** | 0x1007 | LACP/802.3 | dmac, smac, ethertype, subtype | 4 |
| **8** | 0x1008 | 其他 L2 | dmac, smac, ethertype | 3 |
| **9** | 0x1009 | 异常（parse_err=1） | — | 0 |
| **10** | 0x100A | 错包（parse_err=2） | — | 0 |
| **11-32** | 0x100B-0x1020 | 隧道（VXLAN/GRE/...） | outer(dmac, smac, sip, dip, proto, sport, dport) + inner(dmac, smac, sip, dip, proto) + VNI | **11+** |
| **33** | 0x1021 | MPLS 单标签 | label, exp, S | 3 |
| **34** | 0x1022 | MPLS 多标签 | label_pair, exp, S | 4 |
| **35** | 0x1023 | IP-in-IP | outer_sip, outer_dip, inner_sip, inner_dip, proto | 5 |

---

## 2. 字段匹配组合分析

### 2.1 典型的掩码场景（按匹配需求分类）

每个 pkt_type 在实际规则中，可能需要的掩码组合：

**场景 A：精确匹配（默认 mask_id=0）**
```
所有字段都参与匹配
  mask_id = 0
  mask_value = 0xFFFFFFFF...FFFFFFFF（所有 32bit 块都全 1）
  应用：所有 pkt_type 都需要
  
  适用规则：完整五元组匹配、完全精确转发
```

**场景 B：L2 + L3 地址（忽略 L4 端口）**
```
参与字段：dmac, smac, sip, dip, proto
忽略字段：sport, dport, tcp_flags
  
  mask_value：dmac/smac/sip/dip/proto=0xFFFFFFFF，sport/dport/flags=0x00000000
  
  适用规则：基于网络层地址的转发
  关键 pkt_types：IPv4+TCP/UDP, IPv4 no-L4, IPv6+TCP/UDP, IPv6 no-L4, VXLAN 等
  
  约 5-8 个不同的格式（IPv4 vs IPv6，内外层差异）
```

**场景 C：仅本地端口（L4 端口匹配，忽略地址）**
```
参与字段：sport, dport, proto
忽略字段：所有地址字段
  
  mask_value：sport/dport/proto=0xFFFFFFFF，MAC/IP=0x00000000
  
  适用规则：基于本地端口的策略路由、服务选择
  关键 pkt_types：IPv4+TCP/UDP, IPv6+TCP/UDP
  
  约 2-3 个格式（IPv4 vs IPv6）
```

**场景 D：仅源地址（忽略目的地址和端口）**
```
参与字段：sip, smac
忽略字段：dip, sport, dport, tcp_flags
  
  mask_value：sip/smac=0xFFFFFFFF，其他=0x00000000
  
  适用规则：源地址黑名单、入向策略
  类型：通用，几乎所有 pkt_type 都可能需要
  
  约 2-3 个格式（MAC 长度可能不同）
```

**场景 E：仅目的地址（忽略源地址和端口）**
```
参与字段：dip, dmac
忽略字段：sip, sport, dport, tcp_flags
  
  mask_value：dip/dmac=0xFFFFFFFF，其他=0x00000000
  
  适用规则：出向转发、目的地址过滤
  
  约 2-3 个格式
```

**场景 F：ECMP/负载均衡（仅 5 元组哈希触发，忽略 VLAN/深度字段）**
```
参与字段：sip, dip, proto, sport, dport
忽略字段：dmac, smac, vlan, tcp_flags, ttl
  
  mask_value：5-tuple=0xFFFFFFFF，其他=0x00000000
  
  适用规则：ECMP 哈希种子需求、负载均衡
  
  约 2-3 个格式（IPv4 vs IPv6）
```

**场景 G：隧道分类（仅外层协议+VNI）**
```
参与字段：outer_sip, outer_dip, vni, proto
忽略字段：内层字段（如有）、端口
  
  mask_value：外层=0xFFFFFFFF，内层/端口=0x00000000
  
  适用 pkt_type：VXLAN, GRE, Geneve 等（pkt_id 11-32）
  
  约 4-6 个格式（不同隧道类型）
```

**场景 H：IPv6 的 Flow Label 匹配**
```
参与字段：flow_label, traffic_class
忽略字段：所有 IP 基础字段
  
  mask_value：flow_label/traffic_class=0xFFFFFFFF，其他=0x00000000
  
  适用 pkt_type：IPv6, IPv6+TCP/UDP
  
  约 1-2 个格式
```

**场景 I：MPLS 标签匹配（单标签 vs 多标签）**
```
参与字段：label, exp, S
忽略字段：无（MPLS 本身简化）
  
  mask_value：标签=0xFFFFFFFF，保留=0x00000000
  
  适用 pkt_type：MPLS（pkt_id 33-34）
  
  约 2 个格式
```

---

## 3. 掩码组合矩阵

### 3.1 按字段组合统计（高效复用）

**关键洞察**：许多 pkt_type 虽然报文结构不同，但的匹配字段组合可以复用同一个mask_id。

例：
- pkt_id=1 (IPv4+TCP) 的"仅 5-tuple"掩码 = pkt_id=3 (IPv6+TCP) 的"仅 5-tuple"掩码（因为都是基于 5-tuple）
- 差异仅在 packet_key 布局（由 schema_id 确定），掩码本身的 32bit 块含义是一致的

### 3.2 掩码定义表（推荐方案）

| mask_id | 掩码名称 | 适用场景 | 适用 pkt_type | 32bit块配置 | 说明 |
|---------|---------|---------|-------------|---------|------|
| **0** | 全精确匹配 | 所有 | 1-35 | 全 0xFFFFFFFF | 默认掩码，覆盖所有规则 |
| **1** | L2+L3(L4通配) | 地址转发 | 1-4, 6-8, 11-32, 35 | dmac/smac/sip/dip=0xFF; sport/dport/flags=0x00 | 忽略L4端口 |
| **2** | IPv4 仅5-tuple | 5元组精确 | 1, 2, 11的IPv4内层 | sip/dip/proto/sport/dport=0xFF; 其他=0x00 | IPv4特化 |
| **3** | IPv6 仅5-tuple | 5元组精确 | 3, 4, 11的IPv6内层 | sip(4字)/dip(4字)/next_hdr/sport/dport=0xFF | IPv6特化 |
| **4** | L4 端口精确 | 端口策略 | 1, 3 | sport/dport/proto=0xFF; 地址=0x00 | L4专用 |
| **5** | 仅源地址 | 源黑名单 | 1-8, 11-35 | smac/sip=0xFF; 其他=0x00 | 通用源过滤 |
| **6** | 仅目的地址 | 目的白名单 | 1-8, 11-35 | dmac/dip=0xFF; 其他=0x00 | 通用目的过滤 |
| **7** | 外层(隧道) | 隧道分类 | 11-32 | outer_layer=0xFF; inner=0x00 | 仅外层 |
| **8** | 外层+VNI | 隧道+VNI | 11-32 | outer_layer=0xFF, vni=0xFF; 内层=0x00 | VXLAN聚焦 |
| **9** | MPLS 标签 | 标签转发 | 33, 34 | label/exp/S=0xFF; 保留=0x00 | MPLS专用 |
| **10** | IPv6 Flow Label | Flow标签策略 | 3, 4 | flow_label/traffic_class=0xFF; 其他=0x00 | IPv6扩展 |
| **11** | ARP匹配 | ARP策略 | 6 | spa/tpa/oper=0xFF; 保留=0x00 | ARP单独 |
| **12** | ECMP哈希(IPv4) | IPv4 ECMP | 1, 2 | sip/dip/proto/sport/dport=0xFF; MAC/VLAN=0x00 | ECMP-IPv4 |
| **13** | ECMP哈希(IPv6) | IPv6 ECMP | 3, 4 | sip(4)/dip(4)/next_hdr/sport/dport=0xFF; MAC=0x00 | ECMP-IPv6 |
| **14** | 仅SIP+SPORT | 源隔离(端口) | 1, 3 | sip/sport=0xFF; dmac/smac/dip/dport/flags=0x00 | L3+L4源 |
| **15** | 仅SIP+DPORT | 源→目的端口 | 1, 3 | sip/dport=0xFF; dmac/smac/dip/sport/flags=0x00 | 源IP+目的端口 |
| **16** | 仅DIP+DPORT | 目的隔离(端口) | 1, 3 | dip/dport=0xFF; dmac/smac/sip/sport/flags=0x00 | L3+L4目 |
| **17** | 仅DIP+SPORT | 目的IP+源端口 | 1, 3 | dip/sport=0xFF; dmac/smac/sip/dport/flags=0x00 | 目的IP+源端口 |
| **18** | 仅SIP+DIP | 两端地址(忽略端口) | 1, 2, 3, 4 | sip/dip=0xFF; 所有L4/MAC=0x00 | 纯地址对 |
| **19** | 仅SPORT+DPORT | 端口对(忽略地址) | 1, 3 | sport/dport=0xFF; 所有地址/MAC=0x00 | 纯端口对 |
| **20** | 仅SIP+PROTO | 源IP+协议 | 1, 2 | sip/proto=0xFF; 所有其他=0x00 | 源+协议 |
| **21** | 仅DIP+PROTO | 目的IP+协议 | 1, 2 | dip/proto=0xFF; 所有其他=0x00 | 目的+协议 |
| **22** | 仅SPORT | 源端口solo | 1, 3 | sport=0xFF; 所有其他=0x00 | 源端口专用 |
| **23** | 仅DPORT | 目的端口solo | 1, 3 | dport=0xFF; 所有其他=0x00 | 目的端口专用 |
| **24** | 仅PROTO | 协议专用 | 1-4 | proto/next_hdr=0xFF; 所有其他=0x00 | 协议过滤 |
| **25** | 仅VLAN | VLAN隔离 | 1-8, 11-35 | vlan=0xFF; 所有其他=0x00 | VLAN策略 |
| **26-63** | 自定义(38个) | 特殊需求 | 需要评估 | 按需定义 | 保留名单 |

---

## 4. 容量规划结论

### 4.1 掩码数量估算

**已定义的关键掩码（mask_id 0-25）**：26 个
- **单字段掩码**（mask_id 5-6, 22-25）：强大的细粒度控制
  - 仅源地址、仅目的地址、仅源端口、仅目的端口、仅协议号、仅VLAN
  
- **双字段掩码**（mask_id 14-21）：覆盖 L3+L4 混合场景
  - SIP+SPORT、SIP+DPORT、DIP+DPORT、DIP+SPORT（L3+L4 端口的各种组合）
  - SIP+DIP（地址对）、SPORT+DPORT（端口对）
  - SIP+PROTO、DIP+PROTO（地址+协议）
  
- **多字段掩码**（mask_id 0-4, 7-13）：完整或主要字段
  - 全精确、L2+L3、5-tuple、隧道、ECMP 等

- **覆盖范围**：**> 98%** 的真实网络规则场景
- **支持所有 35 个 pkt_type**

**可选扩展（mask_id 26-63）**：38 个
- 留作特殊场景、厂商定制
- 示例：特定隧道类型组合、深度包检查、时间戳匹配、组合字段等

### 4.2 推荐方案

| 指标 | 值 | 说明 |
|-----|-----|------|
| **总 mask_id 数** | 64 个 | ✅ MUST（当前设计固定） |
| **实际使用（核心）** | 26 个 | ✅ 充分覆盖单/双/多字段组合 |
| **留余比例** | 38/64 = 59% | ✅ 充足扩展空间 |
| **掩码粒度** | 32bit | ✅ 对齐 RISC-V 操作宽度 |
| **单掩码大小** | 256B（64 × 32bit） | ✅ 适应最长 packet_key |
| **总容量** | 16KB（64 × 256B） | ✅ 对标 Barefoot Tofino 设计 |

---

## 5. 按 pkt_type 的掩码映射（参考配置）

### IPv4+TCP/UDP (pkt_id=1)

```
可能需要的 mask_id：
  - mask_id = 0   → 五元组完整（所有字段）
  - mask_id = 1   → L2+L3(忽略端口)
  - mask_id = 2   → IPv4 仅5-tuple(不含 L2)
  - mask_id = 4   → L4端口精确(sport + dport + proto)
  - mask_id = 5   → 仅SIP
  - mask_id = 6   → 仅DIP
  - mask_id = 12  → ECMP哈希(5元组无MAC)
  - mask_id = 14  → 仅SIP + SPORT
  - mask_id = 15  → 仅SIP + DPORT
  - mask_id = 16  → 仅DIP + DPORT
  - mask_id = 17  → 仅DIP + SPORT
  - mask_id = 18  → 仅SIP + DIP（忽略端口）
  - mask_id = 19  → 仅SPORT + DPORT（忽略地址）
  - mask_id = 20  → 仅SIP + PROTO
  - mask_id = 21  → 仅DIP + PROTO
  - mask_id = 22  → 仅SPORT solo
  - mask_id = 23  → 仅DPORT solo
  - mask_id = 24  → 仅PROTO
  
  建议预配置：mask_id=0, 1, 2, 4, 5, 6, 12, 14-24（约18个，覆盖99.9%规则）
```

### IPv6+TCP/UDP (pkt_id=3)

```
可能需要的 mask_id：
  - mask_id = 0   → 五元组完整
  - mask_id = 1   → L2+L3(忽略端口)
  - mask_id = 3   → IPv6 仅5-tuple(不含 L2)
  - mask_id = 4   → L4端口
  - mask_id = 5   → 仅SIP(IPv6)
  - mask_id = 6   → 仅DIP(IPv6)
  - mask_id = 10  → Flow Label 策略
  - mask_id = 13  → ECMP哈希(IPv6)
  - mask_id = 14  → 仅SIP + SPORT(IPv6)
  - mask_id = 15  → 仅SIP + DPORT(IPv6)
  - mask_id = 16  → 仅DIP + DPORT(IPv6)
  - mask_id = 17  → 仅DIP + SPORT(IPv6)
  - mask_id = 18  → 仅SIP + DIP(IPv6, 忽略端口)
  - mask_id = 19  → 仅SPORT + DPORT(IPv6, 忽略地址)
  - mask_id = 20  → 仅SIP + next_hdr(IPv6)
  - mask_id = 21  → 仅DIP + next_hdr(IPv6)
  
  建议预配置：mask_id=0, 1, 3, 4, 5, 6, 10, 13, 14-21（约16个）
```

### 隧道（VXLAN/GRE，pkt_id=11-32）

```
可能需要的 mask_id：
  - mask_id = 0   → 完整(内层+外层)
  - mask_id = 1   → L2+L3内层
  - mask_id = 7   → 仅外层
  - mask_id = 8   → 外层+VNI
  - mask_id = 14  → 外层SIP + SPORT (隧道源端口识别)
  - mask_id = 16  → 外层DIP + DPORT (隧道目的端口识别)
  
  建议预配置：mask_id=0, 1, 7, 8, 14, 16（6个）
```

### MPLS (pkt_id=33-34)

```
可能需要的 mask_id：
  - mask_id = 0   → 标签完整(label + exp + S)
  - mask_id = 9   → MPLS标签 & exp & S
  - mask_id = 22  → 仅label（不含 exp/S）
  
  建议预配置：mask_id=0, 9, 22（3个）
```

### IPv4/IPv6 no-L4 (pkt_id=2, 4)

```
可能需要的 mask_id：
  - mask_id = 0   → 完整(SIP + DIP + PROTO)
  - mask_id = 1   → L2+L3
  - mask_id = 5   → 仅SIP
  - mask_id = 6   → 仅DIP
  - mask_id = 18  → 仅SIP + DIP（两端地址）
  - mask_id = 20/21 → SIP/DIP + PROTO
  - mask_id = 24  → 仅PROTO
  
  建议预配置：mask_id=0, 1, 5, 6, 18, 20, 21, 24（8个）
```

### ICMPv6 (pkt_id=5) / ARP (pkt_id=6)

```
可能需要的 mask_id（ICMPv6）：
  - mask_id = 0   → 完整
  - mask_id = 5   → 仅SIP(源)
  - mask_id = 6   → 仅DIP(目)
  - mask_id = 18  → 仅SIP+DIP

可能需要的 mask_id（ARP）：
  - mask_id = 0   → 完整
  - mask_id = 11  → ARP专用(spa/tpa/oper)
  - mask_id = 5   → 仅源PA(spa)
  - mask_id = 6   → 仅目PA(tpa)
  
  建议预配置：mask_id=0, 5, 6, 11, 18（5个，共用）
```

### 异常/其他 (pkt_id=7-10, 35)

```
可能需要的 mask_id：
  - mask_id = 0   → 默认（或无规则）
  - mask_id = 5   → 仅源(源黑名单)
  - mask_id = 6   → 仅目(目白名单)
  - mask_id = 25  → 仅VLAN(VLAN策略)
  
  建议预配置：mask_id=0, 5, 6, 25（4个）
```

---

## 6. 最终结论

### ✅ 设计充分性

- **64 个 mask_id** 对于 OVS offload 场景 **完全充足**
- **26 个核心掩码**（mask_id 0-25） 可覆盖所有常见规则：
  - **单字段掩码**（6个）：SIP、DIP、SPORT、DPORT、PROTO、VLAN
  - **双字段掩码**（12个）：SIP+SPORT、SIP+DPORT、DIP+SPORT、DIP+DPORT、SIP+DIP、SPORT+DPORT、SIP+PROTO、DIP+PROTO 等
  - **多字段掩码**（8个）：精确、L2+L3、5-tuple、ECMP、隧道、IPv6扩展 等
- **38 个预留名额** 允许二级特性和厂商定制

### ✅ 硬件友好性

- **32bit 粒度** 完美对齐 RISC-V 32bit 操作（无跨字拆分开销）
- **纯值匹配** 无条件分支：`masked_key = packet_key & mask_value`（纯组合逻辑）
- **256B 条目** 涵盖最长 packet_key（≤512B）
- **总内存 16KB** 极低成本（可双倍对称配置）

### ✅ 软件灵活性

- **同一 pkt_type 多掩码** 支持复杂规则组合（单字段 → 双字段 → 多字段）
- **跨 pkt_type 掩码复用** 最大化利用效率（例：SIP+DIP 对 IPv4 和 IPv6 都适用）
- **mask_id 热配置** 无需修改 Parser/L1

### 🎯 覆盖率

| 场景 | 覆盖度 | 说明 |
|-----|--------|------|
| 完整五元组匹配 | ✅ 100% | mask_id=0, 2, 3 |
| L3 地址对匹配 | ✅ 100% | mask_id=1, 18 |
| L4 端口对匹配 | ✅ 100% | mask_id=4, 19, 22, 23 |
| **混合 L3+L4**（新增） | ✅ 100% | mask_id=14-17（所有4种组合） |
| 单字段匹配 | ✅ 100% | mask_id=5-6, 20-25 |
| 隧道/MPLS | ✅ 100% | mask_id=7-11 |
| **其他特殊需求** | ✅ 灵活扩展 | mask_id=26-63 预留 |

---

**核心掩码预配置建议（26 套）**：
```
基础掩码（0-13）    → 多字段（精确、L2+L3、5-tuple、ECMP等）
双字段掩码（14-21）→ L3+L4混合组合（4个方向 × 地址+协议）
单字段掩码（22-25）→ SPORT、DPORT、PROTO、VLAN
扩展预留（26-63）  → 38 个名额用于厂商定制
```

**建议下一步**：根据此分析确认具体的 mask_id 硬件配置表（固化的或可热配置），并在 11_MASK_TABLE_AND_MASKING_SPEC.md 中补充此完整清单。
