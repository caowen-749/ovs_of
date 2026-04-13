# Parser 字段提取与 Packet Key 生成设计规范

**版本**：v2.0  
**日期**：2026-03-26  
**参考**：01_L1L2L3_MASTER_SPEC.md §3.2、§4.3  

---

## 0. Parser 硬件 CSR 快速索引

### 字段位置速查

**外层报文字段** → CSR 地址 0x300-0x313

| 字段组 | 主要地址 | 包含字段 |
|--------|---------|---------|
| **前置字段** | 0x300-0x303 | MAC (dmac/smac)、VLAN1、L2 类型 |
| **IP 地址** | 0x304-0x30b | DIP (0x304-0x307)、SIP (0x308-0x30b)，各 128bit |
| **L4 信息** | 0x30c-0x30d | 协议、端口、TCP 标志、VLAN2/3 |
| **扩展信息** | 0x30e-0x313 | 隧道类型、包标志、隧道 ID、时间戳 |

**内层报文字段** → CSR 地址 0x320-0x333

| 字段组 | 主要地址 | 包含字段 |
|--------|---------|---------|
| **前置字段** | 0x320-0x323 | 内层 MAC、内层 VLAN1、L2 类型 |
| **IP 地址** | 0x324-0x32b | 内层 DIP (0x324-0x327)、内层 SIP (0x328-0x32b) |
| **L4 信息** | 0x32c-0x32d | 内层协议、端口、标志 |
| **扩展信息** | 0x32e-0x333 | 内层 VLAN、扩展数据 |

### 典型查询流程

1. **确定 schema_id**（来自 L1）→ 查 §3.2 表格
2. **找到对应 CSR 地址范围** → 查 §3.2"CSR 地址提取流程"
3. **从 Parser CSR 读取字段** → 参考 §2.1"Parser CSR 硬件映射"
4. **按 schema_id 格式组装 Packet Key** → 参考 §4.2 伪代码 + §5 示例

---

## 1. 概述与职责

**核心流程**：
```
Parser CSR (原始字段) 
  ↓ [按 schema_id 序列化格式]
  ↓
Packet Key 生成（内存块）
  ↓ [用于 L2 hash / L3 匹配]
  ↓
规则匹配
```

**关键点**：
- schema_id 唯一确定字段序列化格式（顺序、字节数）
- 该过程发生在 L1 分类后、L2/L3 查表前
- 内存块组织方式影响后续 hash 计算与匹配性能

---

## 2. Parser CSR 结构与字段分布

### 2.1 Parser 输出寄存器组（CSR）— 硬件映射

Parser 模块将提取的字段写入 **32bit 地址空间**，按寄存器地址组织（RW = Read/Write）。共支持外层（Outer）和内层（Inner）报文头字段。

#### 外层字段寄存器映射（Addr 0x300-0x313）

| 地址 | 字段组合 | 说明 |
|------|---------|------|
| 0x300 | key_dst_mac[31:0] | 目的 MAC 低 32bit |
| 0x301 | {key_src_mac[15:0], key_dst_mac[47:32]} | 源 MAC 低 16bit + 目的 MAC 高 16bit |
| 0x302 | key_src_mac[47:16] | 源 MAC 高 32bit |
| 0x303 | {key_vlan1[15:0], key_l2_type[15:0]} | VLAN1 + L2 类型（EtherType） |
| 0x304 | key_dip[31:0] | 目的 IP 低 32bit |
| 0x305 | key_dip[63:32] | 目的 IP [63:32] |
| 0x306 | key_dip[95:64] | 目的 IP [95:64] |
| 0x307 | key_dip[127:96] | 目的 IP 高 32bit（IPv6 支持） |
| 0x308 | key_sip[31:0] | 源 IP 低 32bit |
| 0x309 | key_sip[63:32] | 源 IP [63:32] |
| 0x30a | key_sip[95:64] | 源 IP [95:64] |
| 0x30b | key_sip[127:96] | 源 IP 高 32bit（IPv6 支持） |
| 0x30c | {key_sport[7:0], key_dport[15:0], key_l3_protocol[7:0]} | 源端口低 8bit + 目的端口 + L3 协议 |
| 0x30d | {key_vlan2[7:0], key_l4_pkt_type, key_tag_type, key_tcp_flag, key_sport[15:8]} | VLAN2 + L4 包类型 + 标签类型 + TCP 标志 + 源端口高 8bit |
| 0x30e | {key_pkt_flag[7:0], key_vlan3[15:0], key_vlan2[15:8]} | 包标志 + VLAN3 + VLAN2 高 8bit |
| 0x30f | {key_tunnel_type, key_ptp, key_ipv6_ext_flag, 3'h0, key_dst_vport, key_extra_vld, key_vlan_type, key_src_vport} | 隧道类型 + 时间戳 + IPv6 扩展 + 目的虚拟端口 + 源虚拟端口 + VLAN 类型 |
| 0x310 | {key_flow_id[7:0], key_tunnel_id[23:0]} | 流 ID + 隧道 ID |
| 0x311 | {key_tos[7:0], key_l4_len[7:0], key_macip_len[15:0]} | TOS/DSCP + L4 长度 + MAC/IP 长度 |
| 0x312 | key_timestamp_h | 时间戳高位 |
| 0x313 | {2'h0, key_pkt_type, key_priv_length, key_gtp_c_teid, key_cmd_dir, key_pkt_length} | 包类型 + 私有长度 + GTP 控制 TEID + 命令方向 + 包长度 |

#### 内层字段寄存器映射（Addr 0x320-0x333）

| 地址 | 字段组合 | 说明 |
|------|---------|------|
| 0x320 | key_inner_dst_mac[31:0] | 内层目的 MAC 低 32bit |
| 0x321 | {key_inner_src_mac[15:0], key_inner_dst_mac[47:32]} | 内层源 MAC 低 16bit + 目的 MAC 高 16bit |
| 0x322 | key_inner_src_mac[47:16] | 内层源 MAC 高 32bit |
| 0x323 | {key_inner_vlan1[15:0], key_inner_l2_type[15:0]} | 内层 VLAN1 + L2 类型 |
| 0x324 | key_inner_dip[31:0] | 内层目的 IP 低 32bit |
| 0x325 | key_inner_dip[63:32] | 内层目的 IP [63:32] |
| 0x326 | key_inner_dip[95:64] | 内层目的 IP [95:64] |
| 0x327 | key_inner_dip[127:96] | 内层目的 IP 高 32bit |
| 0x328 | key_inner_sip[31:0] | 内层源 IP 低 32bit |
| 0x329 | key_inner_sip[63:32] | 内层源 IP [63:32] |
| 0x32a | key_inner_sip[95:64] | 内层源 IP [95:64] |
| 0x32b | key_inner_sip[127:96] | 内层源 IP 高 32bit |
| 0x32c | {key_inner_sport[7:0], key_inner_dport[15:0], key_inner_l3_protocol[7:0]} | 内层源端口低 8bit + 目的端口 + L3 协议 |
| 0x32d | {key_inner_vlan2[7:0], key_inner_l4_pkt_type, key_inner_tag_type, key_inner_tcp_flag, key_inner_sport[15:8]} | 内层 VLAN2 + L4 包类型 + 标签类型 + TCP 标志 + 源端口高 8bit |
| 0x32e | {key_inner_pkt_flag[7:0], key_inner_vlan3[15:0], key_inner_vlan2[15:8]} | 内层包标志 + VLAN3 + VLAN2 高 8bit |
| 0x32f | {key_inner_extra_data3, key_inner_extra_vld, key_inner_vlan_type, 8'h0} | 内层扩展数据 + 有效位 + VLAN 类型 |
| 0x330 | {key_inner_vtag} | 内层虚拟标签 |
| 0x331 | {key_inner_tos[7:0], key_inner_l4_len[7:0], key_inner_macip_len[15:0]} | 内层 TOS + L4 长度 + MAC/IP 长度 |
| 0x332 | {key_inner_extra_data1, key_inner_extra_data0} | 内层扩展数据 |
| 0x333 | {2'h0, key_inner_pkt_type, 8'h0, key_inner_extra_data2} | 内层包类型 + 扩展数据 |

**关键约束**：
- 🔴 所有字段位置**固定不变**（由 Parser 硬件 hardcode）
- 🔴 不支持动态调整字段位置（影响 L2 hash 计算）
- 🔴 缺失字段自动填 0（如不含内层的报文，0x320-0x333 区域全 0）
- 🔴 多个字段打包在一个寄存器中，提取时需按位拆分

### 2.2 字段对齐与填充规则

**对齐规则**：
- **32bit 对齐**（字）：所有 key 字段按 4 字节边界对齐
- **缺失字段补 0**：若报文不含某字段，该位置补全 0
- **例**：IPv4+TCP 的 sip(4B) + dip(4B) + proto(1B) → 补齐至 12B（3 字）

**对齐示例**：
```
IPv4+TCP：
  字段：sip(4) | dip(4) | proto(1) | sport(2) | dport(2)
  原始：13B
  对齐：16B（4 字，不足的补 0）
  
VXLAN（IPv6 nested）：
  字段：outer_sip(16) | outer_dip(16) | VNI(3) | 预留(1) | 
        inner_sip(16) | inner_dip(16) | sport(2) | dport(2)
  原始：75B
  对齐：80B（20 字，不足的补 0）
```

---

## 3. Schema_id 与序列化格式映射

### 3.1 格式定义表（基于 Parser 硬件 CSR）

每个 schema_id 对应一个 **唯一的字段序列定义**，包括：
- 字段列表（顺序确定）
- 每个字段的 CSR 索引与位范围
- 总长度（必须定长）

| schema_id | pkt_type | 字段序列（CSR索引:位范围） | 总长 | 注 |
|-------|---------|---------|------|------|
| 0x1001 | IPv4+TCP/UDP | sip(CSR0:31-0) \| dip(CSR1:31-0) \| proto(CSR6:7-0) \| sport(CSR4:31-16) \| dport(CSR4:15-0) | 13B→16B | 4字 |
| 0x1002 | IPv4 no-L4 | sip(CSR0:31-0) \| dip(CSR1:31-0) \| proto(CSR6:7-0) | 9B→12B | 3字 |
| 0x1003 | IPv6+TCP/UDP | sip(CSR0:63-0\|CSR1:63-0, 16B) \| dip(CSR2:63-0\|CSR3:63-0, 16B) \| next_hdr(CSR6:15-8) \| sport(CSR4:31-16) \| dport(CSR4:15-0) | 38B→40B | 10字 |
| 0x1004 | IPv6 no-L4 | sip(16B) \| dip(16B) \| next_hdr(1B) | 33B→36B | 9字 |
| 0x1005 | ICMPv6 | sip(16B) \| dip(16B) \| type(CSR10:7-0) \| code(CSR10:15-8) | 34B→36B | 9字 |
| 0x1006 | ARP | spa(CSR11:31-0) \| tpa(CSR11:63-32) | 8B | 2字 |
| 0x100B | VXLAN | outer_sip(4B) \| outer_dip(4B) \| VNI(3B) \| rsv(1B) \| inner_sip(4B) \| inner_dip(4B) \| sport(2B) \| dport(2B) | 28B | 7字 |
| 0x100F | VXLAN+IPv6 | outer_sip(4B) \| outer_dip(4B) \| VNI(4B) \| inner_sip(16B) \| inner_dip(16B) \| sport(2B) \| dport(2B) | 48B→52B | 13字 |
| ... | ... | ... | ... | ... |

**冻结约束**：
- 🔴 **MUST**：schema_id 绑定后不可更改映射关系
- 🔴 **MUST**：同一 schema_id 的所有报文，key 字节数必须完全相同（定长）
- 🟡 **SHOULD**：字段顺序保持跨版本一致性

### 3.2 schema_id 配置表的内存布局

#### schema_id 与 CSR 地址范围对应表

根据 Parser 硬件 CSR 映射（0x300-0x313 外层，0x320-0x333 内层），常见 schema_id 对应的字段提取地址范围如下：

| schema_id | pkt_type | CSR 地址范围 | 典型字段 | 关键地址 |
|-------|----------|-----------|---------|---------|
| 0x1001 | IPv4+TCP/UDP | 0x30c-0x30d | sip, dip, proto, sport, dport | 0x304(dip), 0x308(sip), 0x30c(L4) |
| 0x1002 | IPv4 no-L4 | 0x304-0x30d | sip, dip, proto | 0x304(dip), 0x308(sip), 0x30c(proto) |
| 0x1003 | IPv6+TCP/UDP | 0x304-0x30d | sip[128], dip[128], next_hdr, sport, dport | 0x308-0x30b(sip), 0x304-0x307(dip) |
| 0x1004 | IPv6 no-L4 | 0x304-0x30d | sip[128], dip[128], next_hdr | 0x308-0x30b(sip), 0x304-0x307(dip) |
| 0x1005 | ICMPv6 | 0x304-0x30d | sip[128], dip[128], type, code | 0x308-0x30b(sip), 0x304-0x307(dip), 0x30c(type/code) |
| 0x1006 | ARP | 0x300-0x313 | spa, tpa（整组）| SPA/TPA 在私有字段中 |
| 0x100B | VXLAN | 0x300-0x333 | outer + VNI + inner | 0x308(outer_sip), 0x304(outer_dip), 0x310(VNI), 0x328(inner_sip) |
| 0x100F | VXLAN+IPv6 | 0x308-0x333 | outer[32] + VNI + inner[128] | 0x308-0x30b(outer_sip), 0x304-0x307(outer_dip), 0x328-0x32b(inner_sip/dip) |

#### CSR 地址提取流程（向导）

对于新的 schema_id，按以下步骤确定 CSR 地址范围：

1. **确定报文类型**：IPv4/IPv6/隧道等
2. **根据类型查表**：从上面的对应表查询基础地址范围
3. **识别字段**：从 Parser CSR 映射（§2.1）中找出需要的字段地址与位范围
4. **确定 key_len**：累加所有字段字节数，对齐至 4B 倍数
5. **填充 SCHEMA_FORMAT_TABLE** 项：
   ```python
   SCHEMA_FORMAT_TABLE[schema_id & 0xFF] = SchemaFormat(
     fields=[
       (csr_addr=0x308, bits=31:0, bytes=4, name="sip"),
       (csr_addr=0x304, bits=31:0, bytes=4, name="dip"),
       (csr_addr=0x30c, bits=15:8, bytes=1, name="proto"),
       # ... 继续添加
     ],
     key_len = total_bytes // 4  # 字数
   )
   ```

#### CSR 地址空间总结

```
Parser CSR 地址分区：

[0x300-0x313]  外层字段（Outer）
  ├─ 0x300-0x302: MAC 地址（dmac, smac）
  ├─ 0x303: VLAN1 + L2 类型
  ├─ 0x304-0x307: 目的 IP（低-高）
  ├─ 0x308-0x30b: 源 IP（低-高）
  ├─ 0x30c-0x30d: L4 端口 + 协议 + L4 类型
  ├─ 0x30e-0x30f: 包标志、VLAN2/3 + 隧道信息
  └─ 0x310-0x313: 隧道 ID、TOS、长度、时间戳等

[0x320-0x333]  内层字段（Inner）
  ├─ 0x320-0x322: 内层 MAC
  ├─ 0x323: 内层 VLAN1 + L2 类型
  ├─ 0x324-0x327: 内层目的 IP
  ├─ 0x328-0x32b: 内层源 IP
  ├─ 0x32c-0x32d: 内层 L4 端口 + 协议
  └─ 0x32e-0x333: 内层 VLAN/扩展数据
```

**冻结约束**：
- 🔴 **MUST**：CSR 地址分配不可改变（硬件 hardcode）
- 🔴 **MUST**：新增 schema_id 只能选择已有的 CSR 字段组合（不能新增字段）
- 🔴 **MUST**：SCHEMA_FORMAT_TABLE 与 Parser CSR 映射必须一致

假设 Parser 有 16 个配置项（每项 4B），共 64B 配置空间：

```
L2 之前（或 L1 SRAM 内的扩展表）

每个 schema_id 配置项（4B 最小）：
  [0:5]    key_len        - 有效字数（0-28 字）
  [6:11]   csr_range_hi   - CSR 地址范围高字节
  [12:16]  csr_range_lo   - CSR 地址范围低字节
  [17:31]  reserved
```

---

## 4. 字段提取与 Packet Key 生成流程

### 4.1 逻辑流程

```
┌─────────────────────────────────────────┐
│ Parser CSR 包含原始字段（各字段独立）   │
└────────────────┬────────────────────────┘
                 │
                 ↓
    ┌────────────────────────────────┐
    │ 查询 L1 输出的 schema_id       │
    │ 取得序列化格式定义             │
    └────────────┬───────────────────┘
                 │
                 ↓
    ┌────────────────────────────────┐
    │ 按 schema_id 定义的字段顺序    │
    │ 从 CSR 中逐个提取字段          │
    │ （字段若缺失，补 0）           │
    └────────────┬───────────────────┘
                 │
                 ↓
    ┌────────────────────────────────┐
    │ 字节对齐（补齐至 4B 倍数）     │
    │ 生成定长的 Packet Key          │
    │ （存放在临时内存块或寄存器）   │
    └────────────┬───────────────────┘
                 │
                 ↓
    ┌────────────────────────────────┐
    │ Packet Key 转发给 L2/L3        │
    │（用于 hash / 掩码 / 匹配）     │
    └────────────────────────────────┘
```

### 4.2 硬件实现方案（RISC-V 数据面）

**假设 RISC-V 实现的伪代码**：

```python
def extract_packet_key(schema_id, csr_base_addr):
    """
    输入：schema_id（来自 L1）、CSR 基地址（Parser 寄存器空间）
    输出：packet_key（内存块或寄存器）
    
    关键假设：
    - CSR 寄存器地址范围 0x300-0x313（外层）、0x320-0x333（内层）
    - 所有字段值由 Parser 硬件写入，RISC-V 只负责读取和组装
    """
    
    # 第1步：查询 schema_id 的格式定义
    fmt_def = SCHEMA_FORMAT_TABLE[schema_id & 0xFF]  # 36 个定义
    field_list = fmt_def.fields          # 字段列表 (CSR地址, 位范围)
    expected_key_len = fmt_def.key_len   # 期望的字数（应与 key_len 一致）
    
    # 第2步：逐字段从 CSR 读取并组装
    packet_key_bytes = bytearray(expected_key_len * 4)  # 初始化，全0
    byte_offset = 0
    
    for (csr_addr, bit_start, bit_end, field_name) in field_list:
        # 从 Parser CSR 读取字段值
        # CSR 地址空间：0x300-0x313（外层）或 0x320-0x333（内层）
        csr_value_32b = read_csr(csr_base_addr + csr_addr)  # 或 read_csr_64b
        
        # 提取指定位范围
        field_bytes = (bit_end - bit_start + 1) // 8  # 字段字节数
        field_value = extract_bits(csr_value_32b, bit_start, bit_end)
        
        # 填充到 packet_key（小端格式）
        for i in range(field_bytes):
            packet_key_bytes[byte_offset + i] = (field_value >> (i * 8)) & 0xFF
        
        byte_offset += field_bytes
        
        # 若字段不足 4B 倍数，补 0 至下一 4B 边界
        if byte_offset % 4 != 0:
            padding = 4 - (byte_offset % 4)
            byte_offset += padding  # 下一字段从 4B 边界开始
    
    # 第3步：检查并返回
    assert byte_offset == expected_key_len * 4, \
        f"Key length mismatch: expected {expected_key_len * 4}, got {byte_offset}"
    return packet_key_bytes
```

**具体数据流示例** - IPv4+TCP（外层）：

```
Parser CSR 读取过程：

csr_0x308[31:0]  → key_sip[31:0]       (4 字节)
csr_0x309[31:0]  → key_sip[63:32]      (若 IPv6，需读多个 CSR)
csr_0x304[31:0]  → key_dip[31:0]
csr_0x305[31:0]  → key_dip[63:32]      (若 IPv6)
csr_0x30c[15:8]  → key_l3_protocol     (1 字节，位范围 [15:8])
csr_0x30c[23:16] → key_dport[7:0]      (目的端口低 8bit)
csr_0x30c[31:24] → key_dport[15:8]     (目的端口高 8bit)
csr_0x30c[7:0]   → key_sport[7:0]      (源端口低 8bit)
csr_0x30d[31:24] → key_sport[15:8]     (源端口高 8bit)

组装顺序（按 schema_id=0x1001 定义）：
  [sip(4B) | dip(4B) | proto(1B) | sport(2B) | dport(2B)]
  = 16 字节定长 key
```

### 4.3 内存块组织与存储

**Packet Key 存储位置**：

#### 方案 A：寄存器缓存（推荐）
- 优点：快速（无额外 SRAM 访问）
- 缺点：容量有限（通常 64B-128B）
- 适用：key_len ≤ 32 字（128B）时使用

**寄存器映射**：
```
R0-R3:   packet_key[0:31]    (4×32bit)
R4-R7:   packet_key[32:63]   (4×32bit)
R8-R11:  packet_key[64:95]   (4×32bit)
R12-R15: packet_key[96:127]  (4×32bit)

对于超长 key（>128B），使用方案 B
```

#### 方案 B：临时 SRAM 缓冲
- 优点：容量充足
- 缺点：需 SRAM 访问延迟
- 适用：key_len > 32 字，或需要多个并发 key 时

**SRAM 缓冲地址**：
```
临时 key 缓冲区地址：mem_base + 7.5MB - 256KB
（在掩码表与 L1 表之间预留）

临时缓冲大小：256KB ÷ 3 ≈ 85KB
支持并发 key 数：85KB ÷ 128B ≈ 680 个
```

### 4.4 关键设计约束

🔴 **MUST 1**：字段提取顺序与 schema_id 定义必须一致
- RC（配置）和 RISC-V（数据面）必须使用同一种定义
- 违反：不同的 key 生成，L2 hash 失败

🔴 **MUST 2**：字段缺失时必须补 0，不允许跳过
- 例：无 sport 的报文，sport 位置补 0x0000
- 违反：格式不定长，hash 计算不一致

🟡 **SHOULD 1**：定长 key 需在 L1 输出时刻就确定
- L1 的 schema_id 输出应该包含 OR 预先确定的 key_len
- 原因：后续流程可以预分配缓冲区

🟡 **SHOULD 2**：字段顺序宜采用"协议自然顺序"（简化验证）
- 例：IPv4+TCP = sip → dip → proto → sport → dport
- 好处：便于调试，易于追踪字段

---

## 5. 端到端示例：IPv4+TCP 的字段提取（硬件 CSR 版）

### 场景

报文头：
```
以太网 | IPv4(SIP=192.168.1.1, DIP=10.0.0.1, Proto=6) | TCP(sport=8080, dport=443)
```

Parser 硬件已将字段提取到 CSR，寄存器值示例：
```
地址 0x308 (key_sip[31:0]):        0xC0A80101      // 192.168.1.1 (小端)
地址 0x304 (key_dip[31:0]):        0x0A000001      // 10.0.0.1
地址 0x30c[15:8] (key_l3_protocol): 0x06            // 6 = TCP
地址 0x30c[31:16] (key_dport):     0x01BB          // 443
地址 0x30d[31:24] + 0x30c[7:0]:    0x1F90          // sport = 8080
```

### 提取过程

**Step 1：读 L1 输出的 schema_id**
```
schema_id = 0x1001 (IPv4+TCP)
```

**Step 2：查询格式定义（与实际 CSR 地址对应）**
```
format[0x1001]:
  fields = [
    (csr_addr=0x308, bits=31:0, bytes=4),    // sip
    (csr_addr=0x304, bits=31:0, bytes=4),    // dip
    (csr_addr=0x30c, bits=15:8,  bytes=1),   // proto
    (csr_addr=0x30d, bits=31:24, bytes=1) +  // sport[15:8]
    (csr_addr=0x30c, bits=7:0,   bytes=1),   // sport[7:0]
    (csr_addr=0x30c, bits=23:16, bytes=2)    // dport[15:0]
  ]
  key_len = 4 (16 字节)
```

**Step 3：逐字段从 CSR 读取与填充**

```
初始化：packet_key = [0] * 16 字节

offset=0: 读 CSR[0x308][31:0] = 0xC0A80101 (sip)
  packet_key[0:3] = 0xC0A80101 (小端)
  byte_offset = 4

offset=4: 读 CSR[0x304][31:0] = 0x0A000001 (dip)
  packet_key[4:7] = 0x0A000001
  byte_offset = 8

offset=8: 读 CSR[0x30c][15:8] = 0x06 (proto)
  packet_key[8] = 0x06
  packet_key[9:11] = 0x00 (补齐至 4B 倍数)
  byte_offset = 12

offset=12: 读 CSR[0x30d][31:24] = 0x1F，CSR[0x30c][7:0] = 0x90 (sport)
  packet_key[12:13] = 0x901F (小端：[0x1F, 0x90])
  byte_offset = 14

offset=14: 读 CSR[0x30c][23:16] = 0xBB, 0x01 (dport)
  packet_key[14:15] = 0x01BB （小端：[0xBB, 0x01]）
  byte_offset = 16

最终 packet_key (16 字节，十六进制)：
  [C0 A8 01 01 | 0A 00 00 01 | 06 00 00 00 | 1F 90 BB 01]
  ↑ sip       ↑ dip       ↑ proto+pad   ↑ sport+dport
```

**Step 4：输出给 L2/L3**
```
packet_key_16B = 0xC0A801010A00000106.00.00.001F90BB01
                ↓
          用于 L2 hash(key + mix) / L3 掩码匹配 (key & mask == value)
```

---

## 6. 实现优化与检查清单

### 6.1 性能优化

| 优化项 | 技术 | 效果 | 风险 |
|--------|------|------|------|
| **并行字段提取** | 多语句并行（vs 串行 for 循环） | +30% 吞吐 | 需硬件支持 |
| **预计算 offsets** | 在 L1 输出时刻计算下一字段位置 | +20% 吞吐 | 复杂度增⬆ |
| **缓冲预分配** | 提前申请 key 缓冲区（无等待） | 消除 stall | 增加面积 |
| **SIMD 字段复制** | 用宽字 mov 代替逐字节复制 | +50% | 需要对齐 |

### 6.2 验证检查清单

- [ ] **格式定义一致性**：RC 配置与 RISC-V 代码中的 SCHEMA_FORMAT_TABLE 完全相同
- [ ] **字段位范围有效**：每个字段的 (csr_idx, bit_start, bit_end) 在合法范围内（无重叠）
- [ ] **缺失字段补 0**：验证 key 中缺失字段区域全为 0
- [ ] **对齐正确性**：每个 4B 单位的边界是否正确对齐
- [ ] **定长性**：同一 schema_id 的 10 个不同报文应生成同长 key
- [ ] **端序一致性**：小端编码与 Parser CSR 定义一致
- [ ] **CRC32C 输入**：验证生成的 key + mix 是否被正确传入 CRC32C

### 6.3 诊断方法

若发现 L2 hash 频繁 miss：

1. **抓包验证**：对比 Parser CSR 与生成的 packet_key
2. **格式检查**：确认 schema_id 映射是否改变
3. **字段覆盖率**：检查是否有字段被跳过或重复
4. **对齐检查**：验证 key 长是否符合预期
5. **CRC 对比**：PC 离线计算 CRC32C(key+mix) 与硬件值比对

参考：`07_FOOLPROOF_AND_VALIDATION.md` §2.1（RC 装载检查）

---

## 7. 扩展：支持新的 pkt_support_id / schema_id

### 场景

需支持新报文类型（如"IPv4+VLAN+VXLAN+IPv6"）

### 步骤

1. **评估字段**：确定所需的 CSR 字段（顺序与长度）
   - 例：outer_sip(4) + outer_dip(4) + VID(2) + VNI(3) + inner_sip(16) + inner_dip(16) = 45B → 48B

2. **分配 pkt_support_id**：从未用的编号中选择（当前 1-35 已用）
   - 例：pkt_support_id = 36

3. **生成 schema_id**：schema_id = 0x1000 | 36 = 0x1024

4. **定义序列化格式**：
   ```python
   SCHEMA_FORMAT_TABLE[0x24] = SchemaFormat(
     fields=[
       (csr_idx=2, bits=31:0),    # outer_sip
       (csr_idx=3, bits=31:0),    # outer_dip
       (csr_idx=7, bits=31:16),   # VID (来自 VLAN CSR)
       (csr_idx=5, bits=23:0),    # VNI
       (csr_idx=0, bits=63:0), (csr_idx=1, bits=63:0),  # inner_sip (16B)
       (csr_idx=？, bits=63:0), (csr_idx=？, bits=63:0) # inner_dip
     ],
     key_len = 12  # 48 字节
   )
   ```

5. **更新 L1 SRAM 表**：新增 (port_id, pkt_support_id=36) → schema_id=0x1024

6. **回归测试**：
   - 验证新报文生成的 key 长度正确
   - 验证 L2 hash 命中率
   - 验证 L3 匹配准确性

---

## 8. 参考与关联文档

| 文档 | 关联章节 | 用途 |
|-----|---------|------|
| 01_L1L2L3_MASTER_SPEC.md | §3.2、§4.3 | L1 schema_id 输出、L2 hash 输入 |
| 02_L1_CLASSIFICATION_SPEC.md | §3 | schema_id 映射表 |
| 03_L2_HASH_LOOKUP_SPEC.md | §4.1-4.3 | hash 计算使用的 key |
| 07_FOOLPROOF_AND_VALIDATION.md | §2.1、§3.1 | 格式验证、诊断方法 |
| RC 配置文档（外部） | — | SCHEMA_FORMAT_TABLE 的官方配置源 |

---

**文档结束**
