# OVS Offload L1 分类模块设计规范

**版本**：v2.0  
**日期**：2026-03-26  
**参考**：01_L1L2L3_MASTER_SPEC.md §3  

---

## 1. L1 核心职责

**定义**：将报文分类为特定的 **schema_id**，该 schema 唯一确定后续 L2/L3 使用的 key 序列化格式。

**输入**：
- `pkt_support_id` (6bit)：Parser 报文分类号（1-35）
- `port_id` (5bit)：入端口号
- `parse_err` (2bit)：Parser 异常码
- Parser CSR (32×64bit)：各字段原始值

**输出**：
- `schema_id` (16bit)：= 0x1000 | pkt_support_id
- `hash_seed` (16bit)：域隔离种子
- `l1_hit` (1bit)：1=命中，0=miss (SW fallback)

---

## 2. L1 表项与 SRAM 设计

### 表项格式（64bit）

```
[63]     l1_hit         - 1=有效；0=未配置 fallback
[62:48]  rsv            - 预留/ECC (15bit)
[47:32]  hash_seed      - 域隔离，16bit (0x0000-0xFFFF)
[31:16]  schema_id      - 全 key 族索引，0x1000-0x1023
[15:8]   key_build_id   - 键组装微程序（8bit，可选）
[7:4]    rss_mode       - 0=RSS(F)、1=FD(H)、2=双段（4bit）
[3:0]    hash_domain    - 冗余/调试（4bit）
```

### SRAM 容量与地址

- **大小**：基线 16KB
- **表项数**：512-1024 项
- **寻址方式**：`l1_idx = (port_id << 6) | pkt_support_id`（9-10bit 地址线）
- **接口**：双口或寄存器表（支持硬件小 MUX）
- **更新策略**：RC 可热配置（per-port per-pkt_type）

### parse_err 处理

```
if parse_err == 1:      pkt_support_id := 9     # 异常
elif parse_err == 2:    pkt_support_id := 10    # 错包
else:                   pkt_support_id := 原值   # 正常
```

### key_build_id 定义与执行逻辑（片内存优化版）

`key_build_id` 的定位是 **键组装模板编号**，用于在 RISC-V 片内根据固定模板快速完成 packet key 拼装。考虑到 RISC-V 以 **32bit 读写** 为基本粒度，本设计优先将单条拼接操作压缩为 **16bit 操作码**，并允许 **一个 32bit 字块存放两个拼接操作**。

**设计边界**：
- `schema_id`：决定 key 的**语义**，包括字段集合、字段顺序、总长度、端序、对齐规则
- `key_build_id`：决定 key 的**执行模板**，包括选用哪组 16bit 拼接操作
- 若二者冲突，**以 `schema_id` 为准**，并视为配置错误

#### 1. 字段定义

| 字段 | 位宽 | 含义 | 是否参与匹配语义 |
|-----|------|------|----------------|
| `key_build_id` | 6bit | 键组装模板编号 | 否 |

**位宽说明**：
- 采用 `6bit`，支持 64 个模板
- 相比原先 `8bit` 更适合片内 SRAM/TCM 存储
- 对当前 schema 数量和模板复用需求，64 个模板通常足够

**推荐编码**：

| 范围 | 名称 | 含义 |
|-----|------|------|
| `0x00` | `KB_DEFAULT` | 使用默认 schema 模板 |
| `0x01-0x1F` | 固定模板区 | IPv4/IPv6/MPLS/常见隧道 |
| `0x20-0x2F` | 参数化模板区 | 共享模板 + 少量模式差异 |
| `0x30-0x3E` | 双段/扩展模板区 | RSS/FD 双段 key |
| `0x3F` | `KB_INVALID` | 非法配置 |

**推荐默认值**：
- `key_build_id = 0x00`
- 未显式配置时，等价于按 `schema_id` 缺省模板组装

#### 2. 表结构

片内存优化后，建议只保留两类紧凑表：

**表 A：`SCHEMA_META_MIN[schema_id]`**  
定义 key 语义，是冻结契约层：

| 字段 | 位宽 | 含义 |
|-----|------|------|
| `key_len_words` | 5bit | key 总长度（32bit 字数） |
| `default_kb_id` | 6bit | 默认模板编号 |
| `flags` | 5bit | 是否支持双段、是否允许模板覆盖等 |

**实现建议**：
- 单个 schema 元信息压缩为 **16bit**
- 36 个 schema 约占 `36 × 2B = 72B`

**表 B：`KEY_BUILD_TEMPLATE[key_build_id]`**  
定义执行模板，是实现层：

| 字段 | 位宽 | 含义 |
|-----|------|------|
| `valid` | 1bit | 模板是否有效 |
| `mode` | 2bit | 0=default，1=RSS，2=FD，3=dual |
| `op_pair_cnt` | 4bit | 32bit 操作字数量（每字含 2 个 op） |
| `key_len_words` | 5bit | 输出 key 字数 |
| `flags` | 4bit | 补 0、是否终止等 |

**实现建议**：
- 模板头可压成 **16bit**
- 模板体由若干个 32bit 字组成
- 每个 32bit 字打包 2 个 16bit 拼接操作

**表 C：`FIELD_DESC_TABLE[src_sel]`**  
定义字段选择，是固定小表：

| 字段 | 位宽 | 含义 |
|-----|------|------|
| `csr_slot_idx` | 6bit | CSR 槽位索引，而非完整地址 |
| `fmt_default` | 3bit | 默认字段格式 |
| `bit_off` | 5bit | 起始 bit 偏移 |
| `flags` | 2bit | 预留/特殊处理 |

**实现建议**：
- 每项 **16bit**
- 32 项仅占 `64B`

**`SCHEMA_META_MIN` 位定义**：

```text
SCHEMA_META_MIN (16bit)

[15:11] key_len_words  - 5bit，key 长度（32bit word 数）
[10:5]  default_kb_id  - 6bit，默认 key_build_id
[4]     dual_seg_en    - 1=允许 RSS/FD 双段
[3]     kb_override_en - 1=允许 L1 显式覆盖 default_kb_id
[2]     inner_en       - 1=该 schema 含 inner 字段
[1]     ext_en         - 1=该 schema 含扩展字段（VNI/MPLS/Tunnel）
[0]     rsv            - 预留
```

**`KEY_BUILD_TEMPLATE` 头部位定义**：

```text
KEY_BUILD_TEMPLATE_HDR (16bit)

[15]    valid          - 1=模板有效
[14:13] mode           - 0=default, 1=RSS, 2=FD, 3=dual
[12:9]  op_pair_cnt    - 32bit 操作字数量（1 字 = 2 个 op）
[8:4]   key_len_words  - 输出 key 长度（32bit word 数）
[3]     auto_zero      - 1=packet_key 初始化清零
[2]     stop_on_zero   - 1=遇 NOP/NOP 对可提前停止
[1]     use_field_tbl  - 1=src_sel 必须查 FIELD_DESC_TABLE
[0]     rsv            - 预留
```

**`FIELD_DESC_TABLE` 标志位定义**：

```text
FIELD_DESC16 (16bit)

[15:10] csr_slot_idx   - 6bit，CSR 槽位索引（相对 0x300 编号）
[9:7]   fmt_default    - 3bit，默认格式
[6:2]   bit_off        - 5bit，字段低位 bit 偏移
[1]     pairable       - 1=可与相邻字段组合
[0]     valid          - 1=有效项
```

#### 2.1 固定字段编号表（`src_sel` 全定义）

`src_sel` 不直接引用完整 CSR 地址，而是引用固定字段表。以下给出 32 项完整定义：

| `src_sel` | 字段名 | CSR 槽位 | 默认格式 | 说明 |
|-----|------|------|------|------|
| `0x00` | `SRC_NOP` | — | — | 空操作 |
| `0x01` | `OUT_DIP0` | 0x304 | `U32` | 外层 DIP[31:0] |
| `0x02` | `OUT_DIP1` | 0x305 | `U32` | 外层 DIP[63:32] |
| `0x03` | `OUT_DIP2` | 0x306 | `U32` | 外层 DIP[95:64] |
| `0x04` | `OUT_DIP3` | 0x307 | `U32` | 外层 DIP[127:96] |
| `0x05` | `OUT_SIP0` | 0x308 | `U32` | 外层 SIP[31:0] |
| `0x06` | `OUT_SIP1` | 0x309 | `U32` | 外层 SIP[63:32] |
| `0x07` | `OUT_SIP2` | 0x30a | `U32` | 外层 SIP[95:64] |
| `0x08` | `OUT_SIP3` | 0x30b | `U32` | 外层 SIP[127:96] |
| `0x09` | `OUT_PROTO` | 0x30c | `U8` | 外层 L3 协议 |
| `0x0A` | `OUT_DPORT` | 0x30c | `U16` | 外层目的端口 |
| `0x0B` | `OUT_SPORT` | 0x30c/0x30d | `U16` | 外层源端口（跨 CSR） |
| `0x0C` | `OUT_PORT_PAIR` | 0x30c/0x30d | `U32` | 外层 `sport|dport` 组合 |
| `0x0D` | `OUT_VLAN1` | 0x303 | `U16` | 外层 VLAN1 |
| `0x0E` | `OUT_ETHERTYPE` | 0x303 | `U16` | 外层 EtherType |
| `0x0F` | `OUT_VNI` | 0x310 | `U24_PAD8` | VNI / tunnel_id[23:0] |
| `0x10` | `OUT_TUN_TYPE` | 0x30f | `U8` | 隧道类型 |
| `0x11` | `OUT_PKT_FLAG` | 0x30e | `U8` | 包标志 |
| `0x12` | `IN_DIP0` | 0x324 | `U32` | 内层 DIP[31:0] |
| `0x13` | `IN_DIP1` | 0x325 | `U32` | 内层 DIP[63:32] |
| `0x14` | `IN_DIP2` | 0x326 | `U32` | 内层 DIP[95:64] |
| `0x15` | `IN_DIP3` | 0x327 | `U32` | 内层 DIP[127:96] |
| `0x16` | `IN_SIP0` | 0x328 | `U32` | 内层 SIP[31:0] |
| `0x17` | `IN_SIP1` | 0x329 | `U32` | 内层 SIP[63:32] |
| `0x18` | `IN_SIP2` | 0x32a | `U32` | 内层 SIP[95:64] |
| `0x19` | `IN_SIP3` | 0x32b | `U32` | 内层 SIP[127:96] |
| `0x1A` | `IN_PROTO` | 0x32c | `U8` | 内层 L3 协议 |
| `0x1B` | `IN_DPORT` | 0x32c | `U16` | 内层目的端口 |
| `0x1C` | `IN_SPORT` | 0x32c/0x32d | `U16` | 内层源端口（跨 CSR） |
| `0x1D` | `IN_PORT_PAIR` | 0x32c/0x32d | `U32` | 内层 `sport|dport` 组合 |
| `0x1E` | `MPLS_LABEL0` | 0x310/0x313 | `U32` | MPLS label/exp/S 编码值 |
| `0x1F` | `SRC_RSVD` | — | — | 预留 |

**编码约定**：
- `SRC_NOP` 用于补齐偶数操作数，便于 32bit 双操作打包
- `OUT_SPORT`、`IN_SPORT`、`OUT_PORT_PAIR`、`IN_PORT_PAIR` 允许内部使用组合逻辑，不要求软件逐 bit 描述
- IPv6 地址使用连续的 4 个 `U32` 段表示，避免引入大位宽 op

#### 3. 16bit 拼接操作定义

单条拼接操作压缩为 **16bit**：

```text
KEY_BUILD_OP16

[15:11] src_sel      - 5bit，源字段选择
[10:8]  fmt_sel      - 3bit，字段提取/解释格式
[7:4]   dst_word     - 4bit，目标 key 的第几个 32bit word
[3:2]   dst_sub      - 2bit，写入 word 内的子槽
[1:0]   flags        - 2bit，控制位
```

**字段逻辑含义**：

| 字段 | 含义 |
|-----|------|
| `src_sel` | 不直接保存 CSR 地址，而是引用 `FIELD_DESC_TABLE` |
| `fmt_sel` | 描述如何从源字段取值 |
| `dst_word` | 目标 packet key 的 32bit word 编号 |
| `dst_sub` | 目标 word 内部的写入位置 |
| `flags` | 补 0、RSS-only、FD-only 等控制 |

**推荐 `fmt_sel` 编码**：

| 值 | 含义 |
|-----|------|
| `0` | `U8` |
| `1` | `U16` |
| `2` | `U32` |
| `3` | `HI16` |
| `4` | `LO16` |
| `5` | `U24_PAD8` |
| `6` | `U128_STEP` |
| `7` | 保留 |

**`fmt_sel` 严格语义**：

| 编码 | 输入来源 | 输出宽度 | 语义 |
|-----|------|------|------|
| `U8` | 8bit 字段 | 8bit | 写单字节，未覆盖区域保持不变或按 `flags` 清零 |
| `U16` | 16bit 字段 | 16bit | 写半字 |
| `U32` | 32bit 字段 | 32bit | 写整字 |
| `HI16` | 32bit 字段 | 16bit | 取高 16bit |
| `LO16` | 32bit 字段 | 16bit | 取低 16bit |
| `U24_PAD8` | 24bit 字段 | 32bit | 低 24bit 有效，高 8bit 清零 |
| `U128_STEP` | 连续 128bit 字段 | 32bit | 按 `src_sel` 对应 lane 逐段输出 |
| `保留` | — | — | 非法，禁止装载 |

**推荐 `dst_sub` 编码**：

| 值 | 含义 |
|-----|------|
| `0` | 写整个 32bit word |
| `1` | 写低 16bit |
| `2` | 写高 16bit |
| `3` | 写 byte 槽/特殊拼接 |

**`dst_sub=3` 的细化定义**：

当 `dst_sub=3` 时，由 `flags[1:0]` 进一步解释：

| `flags` | 含义 |
|-----|------|
| `0` | 写 byte0（bits[7:0]） |
| `1` | 写 byte1（bits[15:8]） |
| `2` | 写 byte2（bits[23:16]） |
| `3` | 写 byte3（bits[31:24]） |

#### 3.1 `flags` 全定义

对 `KEY_BUILD_OP16.flags[1:0]`，采用统一定义：

| `flags` | 名称 | 含义 |
|-----|------|------|
| `0` | `OP_NORMAL` | 正常写入 |
| `1` | `OP_ZERO_PAD` | 写入后，其余未覆盖位清零 |
| `2` | `OP_RSS_ONLY` | 仅在 `rss_mode=RSS/dual` 时生效 |
| `3` | `OP_FD_ONLY` | 仅在 `rss_mode=FD/dual` 时生效 |

**补充规则**：
- 当 `dst_sub=3` 时，`flags` 优先解释为 byte 槽选择
- `OP_RSS_ONLY` / `OP_FD_ONLY` 仅可用于 `dst_sub!=3`
- `SRC_NOP` 必须配 `OP_NORMAL`

#### 4. 32bit 双操作打包

为适应 RISC-V `lw/sw`，两个 `KEY_BUILD_OP16` 打包到一个 32bit 字中：

```text
KEY_BUILD_OP_PAIR32

[15:0]   op0   - 第 1 条拼接操作
[31:16]  op1   - 第 2 条拼接操作
```

**优势**：
- 一次 `lw` 读取两个操作
- 存储密度高
- 控制流简单，适合片内循环执行

#### 4.1 常用 `key_build_id` 分配表（全定义）

以下分配面向当前 v2.0 已定义的常见 schema，未列出的 schema 默认回退 `KB_DEFAULT`：

| `key_build_id` | 模板名 | 目标 schema | `key_len_words` | 说明 |
|-----|------|------|------|------|
| `0x00` | `KB_DEFAULT` | 全部 | 由 schema 决定 | 缺省模板 |
| `0x01` | `KB_IPV4_3T` | `0x1002` | 3 | `sip|dip|proto+pad` |
| `0x02` | `KB_IPV4_5T` | `0x1001` | 4 | `sip|dip|proto+pad|sport+dport` |
| `0x03` | `KB_IPV6_3T` | `0x1004` | 9 | `sip[4]|dip[4]|next_hdr+pad` |
| `0x04` | `KB_IPV6_5T` | `0x1003` | 10 | `sip[4]|dip[4]|next_hdr+pad|sport+dport` |
| `0x05` | `KB_ICMPV6` | `0x1005` | 9 | `sip[4]|dip[4]|type/code+pad` |
| `0x06` | `KB_ARP_2T` | `0x1006` | 2 | `spa|tpa` |
| `0x07` | `KB_VXLAN_INNER_5T` | `0x100B` 等 | 7 | `outer_sip|outer_dip|vni|inner_sip|inner_dip|ports` |
| `0x08` | `KB_VXLAN_INNER6_5T` | `0x100F` 等 | 13 | outer IPv4 + inner IPv6 |
| `0x09` | `KB_IPIP_4IP` | `0x1023` | 8 | `outer_sip|outer_dip|inner_sip|inner_dip` |
| `0x0A` | `KB_MPLS_1L` | `0x1021` | 1-2 | 单标签 |
| `0x0B` | `KB_MPLS_2L` | `0x1022` | 2-3 | 多标签 |
| `0x0C-0x1F` | 固定预留 | 预留 | — | 后续协议 |
| `0x20-0x2F` | 参数化模板 | 按 flags | 由 schema 决定 | 共享模板 |
| `0x30-0x3E` | 双段模板 | RSS/FD 双段 | 由 schema 决定 | 双输出视图 |
| `0x3F` | `KB_INVALID` | — | — | 非法 |

#### 4.2 模板示例（可落实现）

**示例 A：`KB_IPV4_5T` (`key_build_id=0x02`)**

目标布局：

```text
word0 = sip
word1 = dip
word2 = proto[7:0] + 24bit pad
word3 = sport[15:0] + dport[15:0]
```

推荐操作序列：

```text
pair0:
  op0 = {src=OUT_SIP0,     fmt=U32, dst_word=0, dst_sub=FULL,   flags=NORMAL}
  op1 = {src=OUT_DIP0,     fmt=U32, dst_word=1, dst_sub=FULL,   flags=NORMAL}

pair1:
  op0 = {src=OUT_PROTO,    fmt=U8,  dst_word=2, dst_sub=BYTE0,  flags=BYTE0}
  op1 = {src=OUT_PORT_PAIR,fmt=U32, dst_word=3, dst_sub=FULL,   flags=NORMAL}
```

**示例 B：`KB_IPV6_5T` (`key_build_id=0x04`)**

目标布局：

```text
word0-3 = sip[127:0]
word4-7 = dip[127:0]
word8   = next_hdr[7:0] + 24bit pad
word9   = sport[15:0] + dport[15:0]
```

推荐操作序列：

```text
pair0:  OUT_SIP0 -> word0, OUT_SIP1 -> word1
pair1:  OUT_SIP2 -> word2, OUT_SIP3 -> word3
pair2:  OUT_DIP0 -> word4, OUT_DIP1 -> word5
pair3:  OUT_DIP2 -> word6, OUT_DIP3 -> word7
pair4:  OUT_PROTO -> word8.byte0, OUT_PORT_PAIR -> word9
```

**示例 C：`KB_VXLAN_INNER_5T` (`key_build_id=0x07`)**

目标布局：

```text
word0 = outer_sip
word1 = outer_dip
word2 = vni(24bit) + 8bit pad
word3 = inner_sip
word4 = inner_dip
word5 = inner_proto + 24bit pad   # 可选
word6 = inner_sport + inner_dport
```

推荐操作序列：

```text
pair0: OUT_SIP0 -> word0, OUT_DIP0 -> word1
pair1: OUT_VNI  -> word2, IN_SIP0  -> word3
pair2: IN_DIP0  -> word4, IN_PROTO -> word5.byte0
pair3: IN_PORT_PAIR -> word6, SRC_NOP -> NOP
```

#### 4.3 按支持 `pkt_type` 全定义的 `key_build_id` 数据组映射

为避免 `key_build_id` 与 `schema_id` 语义脱节，所有已支持 `pkt_type` 的默认模板分组如下。这里的“数据组”指该模板最终输出到 packet key 的 **32bit word 级字段组**。

**定义约束**：
- 同一 `pkt_type/schema_id` 的默认 `key_build_id` 必须唯一
- 同一数据组内字段顺序固定，不允许运行时重排
- 不同 `key_build_id` 可以复用相同数据组骨架，但字段来源必须与 `schema_id` 一致

| pkt_support_id | schema_id | pkt_type | 默认 `key_build_id` | 数据组定义（32bit word 视角） | 说明 |
|-----|------|------|------|------|------|
| `1` | `0x1001` | IPv4+TCP/UDP | `0x02` `KB_IPV4_5T` | `G0=sip`, `G1=dip`, `G2=proto+pad`, `G3=sport+dport` | 标准 IPv4 五元组 |
| `2` | `0x1002` | IPv4 no-L4 | `0x01` `KB_IPV4_3T` | `G0=sip`, `G1=dip`, `G2=proto+pad` | 无 L4 端口 |
| `3` | `0x1003` | IPv6+TCP/UDP | `0x04` `KB_IPV6_5T` | `G0-3=sip[127:0]`, `G4-7=dip[127:0]`, `G8=next_hdr+pad`, `G9=sport+dport` | 标准 IPv6 五元组 |
| `4` | `0x1004` | IPv6 no-L4 | `0x03` `KB_IPV6_3T` | `G0-3=sip[127:0]`, `G4-7=dip[127:0]`, `G8=next_hdr+pad` | 无 L4 端口 |
| `5` | `0x1005` | ICMPv6 | `0x05` `KB_ICMPV6` | `G0-3=sip[127:0]`, `G4-7=dip[127:0]`, `G8=type|code|pad` | `type/code` 共用尾组 |
| `6` | `0x1006` | ARP | `0x06` `KB_ARP_2T` | `G0=spa`, `G1=tpa` | ARP 二元组 |
| `7` | `0x1007` | LACP/802.3 | `0x00` `KB_DEFAULT` | `G0=l2_type|subtype|pad` | 当前建议走最小控制组 |
| `8` | `0x1008` | 其他 L2 | `0x00` `KB_DEFAULT` | `G0=l2_type|pkt_flag|pad` | 控制类默认模板 |
| `9` | `0x1009` | 解析异常 | `0x00` `KB_DEFAULT` | `G0=exception_code|pkt_flag|pad` | 异常包默认最小组 |
| `10` | `0x100A` | 校验失败 | `0x00` `KB_DEFAULT` | `G0=error_code|pkt_flag|pad` | 错包默认最小组 |
| `11` | `0x100B` | VXLAN (outer IPv4 + inner IPv4) | `0x07` `KB_VXLAN_INNER_5T` | `G0=outer_sip`, `G1=outer_dip`, `G2=vni+pad`, `G3=inner_sip`, `G4=inner_dip`, `G5=inner_proto+pad`, `G6=inner_sport+dport` | 最常用隧道组 |
| `12` | `0x100C` | GRE (outer IPv4 + inner IPv4) | `0x07` `KB_VXLAN_INNER_5T` | `G0=outer_sip`, `G1=outer_dip`, `G2=tunnel_key+pad`, `G3=inner_sip`, `G4=inner_dip`, `G5=inner_proto+pad`, `G6=inner_sport+dport` | 复用 inner 5T 骨架 |
| `13` | `0x100D` | GENEVE (outer IPv4 + inner IPv4) | `0x07` `KB_VXLAN_INNER_5T` | `G0=outer_sip`, `G1=outer_dip`, `G2=vni+pad`, `G3=inner_sip`, `G4=inner_dip`, `G5=inner_proto+pad`, `G6=inner_sport+dport` | 复用 VNI 型骨架 |
| `14` | `0x100E` | GTP (outer IPv4 + inner IPv4) | `0x07` `KB_VXLAN_INNER_5T` | `G0=outer_sip`, `G1=outer_dip`, `G2=teid_or_tunnel_id`, `G3=inner_sip`, `G4=inner_dip`, `G5=inner_proto+pad`, `G6=inner_sport+dport` | 第 3 组语义换为 TEID |
| `15` | `0x100F` | VXLAN+IPv6 (outer IPv4 + inner IPv6) | `0x08` `KB_VXLAN_INNER6_5T` | `G0=outer_sip`, `G1=outer_dip`, `G2=vni+pad`, `G3-6=inner_sip[127:0]`, `G7-10=inner_dip[127:0]`, `G11=inner_proto+pad`, `G12=inner_sport+dport` | inner IPv6 |
| `16` | `0x1010` | GRE+IPv6 | `0x08` `KB_VXLAN_INNER6_5T` | `G0=outer_sip`, `G1=outer_dip`, `G2=tunnel_key+pad`, `G3-6=inner_sip[127:0]`, `G7-10=inner_dip[127:0]`, `G11=inner_proto+pad`, `G12=inner_sport+dport` | 复用 inner IPv6 骨架 |
| `17` | `0x1011` | GENEVE+IPv6 | `0x08` `KB_VXLAN_INNER6_5T` | `G0=outer_sip`, `G1=outer_dip`, `G2=vni+pad`, `G3-6=inner_sip[127:0]`, `G7-10=inner_dip[127:0]`, `G11=inner_proto+pad`, `G12=inner_sport+dport` | 复用 inner IPv6 骨架 |
| `18` | `0x1012` | GTP+IPv6 | `0x08` `KB_VXLAN_INNER6_5T` | `G0=outer_sip`, `G1=outer_dip`, `G2=teid_or_tunnel_id`, `G3-6=inner_sip[127:0]`, `G7-10=inner_dip[127:0]`, `G11=inner_proto+pad`, `G12=inner_sport+dport` | inner IPv6 + TEID |
| `19-24` | `0x1013-0x1018` | 其他 outer IPv4 tunnel 类 | `0x07` / `0x08` | 按 inner IPv4/IPv6 选择对应骨架 | 统一按“outer 2 组 + tunnel 1 组 + inner 语义组” |
| `25-32` | `0x1019-0x1020` | ESP/保留 tunnel 扩展 | `0x20-0x2F` 参数化模板 | `G0=outer_sip`, `G1=outer_dip`, `G2=spi_or_tunnel_id`, `G3+=inner or payload key` | 建议走参数化模板 |
| `33` | `0x1021` | MPLS 单标签 | `0x0A` `KB_MPLS_1L` | `G0=label0|exp|s|ttl` | 单组或双组实现 |
| `34` | `0x1022` | MPLS 多标签 | `0x0B` `KB_MPLS_2L` | `G0=label0|exp|s|ttl`, `G1=label1|exp|s|ttl` | 多标签前两组 |
| `35` | `0x1023` | IP-in-IP | `0x09` `KB_IPIP_4IP` | `G0=outer_sip`, `G1=outer_dip`, `G2=inner_sip`, `G3=inner_dip` | 四地址组 |

**统一分组规律**：
- **非隧道 IPv4**：`L3 地址组 + 协议组 + 端口组`
- **非隧道 IPv6**：`IPv6 SIP 4 组 + IPv6 DIP 4 组 + 协议组 + 端口组`
- **隧道类**：`outer 地址 2 组 + tunnel 标识 1 组 + inner 语义组`
- **控制类/异常类**：压缩为 1 组最小控制 key
- **MPLS 类**：每标签 1 组

#### 4.4 参数化模板规则

对 `0x20-0x2F` 参数化模板区，定义统一规则如下：

| 参数化模板 | 适用场景 | 组骨架 |
|-----|------|------|
| `KB_PARAM_OUTER2_INNER3` | outer IPv4 + inner IPv4 no-L4 | `outer2 + tunnel1 + inner3` |
| `KB_PARAM_OUTER2_INNER5` | outer IPv4 + inner IPv4 5-tuple | `outer2 + tunnel1 + inner5` |
| `KB_PARAM_OUTER2_INNER9` | outer IPv4 + inner IPv6 no-L4 | `outer2 + tunnel1 + inner9` |
| `KB_PARAM_OUTER2_INNER10` | outer IPv4 + inner IPv6 5-tuple | `outer2 + tunnel1 + inner10` |
| `KB_PARAM_CTRL1` | 控制/异常最小 key | `ctrl1` |

**参数解释来源**：
- tunnel 第 3 组的具体字段由 `SCHEMA_META_MIN.ext_en` 与 `FIELD_DESC_TABLE` 决定
- inner 是 IPv4 还是 IPv6，由 `SCHEMA_META_MIN.inner_en` 与 schema 本身决定
- 是否带端口组，由 `key_len_words` 与模板头共同约束

#### 5. 伪代码

```python
def build_packet_key_optimized(l1_out, parser_csr):
    if l1_out.l1_hit == 0:
        return FALLBACK

    schema = SCHEMA_META_MIN[l1_out.schema_id]
    kb_id = l1_out.key_build_id or schema.default_kb_id
    tmpl = KEY_BUILD_TEMPLATE[kb_id]

    if tmpl.valid == 0:
        raise KeyBuildConfigError("invalid key_build_id")

    if tmpl.key_len_words != schema.key_len_words:
        raise KeyBuildConfigError("key length mismatch")

    packet_key = [0] * schema.key_len_words   # 32bit word 数组

    for i in range(tmpl.op_pair_cnt):
        pair32 = read_u32(tmpl.op_pair_base + i * 4)
        op0 = pair32 & 0xFFFF
        op1 = (pair32 >> 16) & 0xFFFF

        exec_key_op16(op0, packet_key, parser_csr, l1_out.rss_mode)
        exec_key_op16(op1, packet_key, parser_csr, l1_out.rss_mode)

    return packet_key
```

```python
def exec_key_op16(op16, packet_key, parser_csr, rss_mode):
    src_sel  = (op16 >> 11) & 0x1F
    fmt_sel  = (op16 >> 8)  & 0x07
    dst_word = (op16 >> 4)  & 0x0F
    dst_sub  = (op16 >> 2)  & 0x03
    flags    = op16 & 0x03

    if src_sel == SRC_NOP:
        return

    field_desc = FIELD_DESC_TABLE[src_sel]
    raw_value = read_field(parser_csr, field_desc, fmt_sel)

    if dst_sub == 0:
        packet_key[dst_word] = raw_value & 0xFFFFFFFF
    elif dst_sub == 1:
        packet_key[dst_word] = (packet_key[dst_word] & 0xFFFF0000) | (raw_value & 0xFFFF)
    elif dst_sub == 2:
        packet_key[dst_word] = (packet_key[dst_word] & 0x0000FFFF) | ((raw_value & 0xFFFF) << 16)
    else:
        byte_shift = flags * 8
        byte_mask = 0xFF << byte_shift
        packet_key[dst_word] = (packet_key[dst_word] & ~byte_mask) | ((raw_value & 0xFF) << byte_shift)
```

**执行语义**：
1. 查 `schema_id`，获得目标 `key_len_words`
2. 由 `key_build_id` 取模板头与模板体
3. 每次读取一个 32bit 操作字
4. 拆成两个 16bit 操作执行
5. 结果直接写入 32bit 对齐的 packet key word 数组
6. 未写入位置默认保留为 0

#### 6. 约束

🔴 **MUST 1**：`schema_id` 唯一决定 key 语义  
- `key_build_id` 不得改变字段集合、字段顺序、总长度、端序、对齐规则

🔴 **MUST 2**：单条拼接操作必须可在 16bit 内完整表达  
- 若某类字段提取需要额外语义，应放入 `FIELD_DESC_TABLE` 或 `fmt_sel`
- 不应回退到 24bit/40bit 非对齐格式

🔴 **MUST 3**：模板体必须按 32bit 对齐存储  
- 每个 32bit 字恰好包含两个 16bit op
- 不允许非对齐读取模板体

🔴 **MUST 4**：模板输出长度必须与 schema 一致  
- `tmpl.key_len_words == schema.key_len_words`

🔴 **MUST 5**：未显式写入的 key 区域必须保持 0  
- 满足“缺失字段补 0”规则

🟡 **SHOULD 1**：优先复用 `src_sel` 固定字段表  
- 不在 op 中重复编码完整 CSR 地址和位范围

🟡 **SHOULD 2**：常见组合字段可预定义为逻辑字段  
- 例如 `sport_dport_pair`
- 以减少 op 数量

#### 7. 异常处理

| 异常场景 | 检测条件 | 处理方式 |
|-----|------|------|
| `key_build_id` 非法 | `key_build_id=0x3F` 或 `valid=0` | 报配置错误，禁止进入 L2 |
| 模板长度不一致 | `tmpl.key_len_words != schema.key_len_words` | 报配置错误 |
| `src_sel` 非法 | 超出 `FIELD_DESC_TABLE` 范围 | 报配置错误 |
| `dst_word` 越界 | `dst_word >= key_len_words` | 报配置错误 |
| 非法 `fmt_sel` | 格式未定义 | 报配置错误 |
| 非法 `dst_sub` 组合 | 与 `fmt_sel` 不兼容 | 报配置错误 |

**推荐处理优先级**：
1. RC 装载时校验模板头、字段表、所有 16bit op
2. 运行时仅做轻量边界检查
3. 一旦失败立即 miss/fallback，不允许继续查表

#### 7.1 片内存占用估算

按 16 套常用模板估算：

| 项目 | 单项大小 | 数量 | 总大小 |
|-----|------|------|------|
| `SCHEMA_META_MIN` | 2B | 36 | 72B |
| `FIELD_DESC_TABLE` | 2B | 32 | 64B |
| 模板头 | 2B | 16 | 32B |
| 模板体 | 平均 4 个 pair32 = 16B | 16 | 256B |
| **合计** | — | — | **424B** |

即使按 32 套模板估算，总体也通常可控制在 **1KB 内**，适合放入 RISC-V 片内 SRAM/TCM。

#### 8. 与 `schema_id` / `rss_mode` 的关系图

```text
Parser 输出
  -> L1 分类
       -> schema_id      : 定义 key 语义
       -> key_build_id   : 选择模板
       -> rss_mode       : 选择用途
  -> Key Builder
       -> 读取 32bit 模板字
       -> 拆成两个 16bit op
       -> 填充 32bit 对齐 packet key
  -> L2 Hash / L3 Match
```

**关系总结**：
- `schema_id` 回答：“应该生成什么 key？”
- `key_build_id` 回答：“这组 key 用哪套 16bit 操作模板生成？”
- `rss_mode` 回答：“这组 key 用于 RSS、FD，还是双段输出？”

---

## 3. schema_id 映射表（完整）

| pkt_support_id | schema_id | 报文类型 | Key 示例 |
|---|---|---|---|
| 0 | 0x1000 | 保留 | — |
| 1 | 0x1001 | IPv4+TCP/UDP | sip, dip, proto, sport, dport |
| 2 | 0x1002 | IPv4 no-L4 | sip, dip, proto |
| 3 | 0x1003 | IPv6+TCP/UDP | sip, dip, next_hdr, sport, dport |
| 4 | 0x1004 | IPv6 no-L4 | sip, dip, next_hdr |
| 5 | 0x1005 | ICMPv6 | sip, dip, type, code |
| 6 | 0x1006 | ARP | spa, tpa |
| 7 | 0x1007 | LACP/802.3 | — |
| 8 | 0x1008 | 其他 L2 | — |
| 9 | 0x1009 | 异常（parse_err=1） | — |
| 10 | 0x100A | 错包（parse_err=2） | — |
| 11-32 | 0x100B-0x1020 | 隧道（VXLAN/GRE/...） | outer + inner + VNI |
| 33 | 0x1021 | MPLS 单标签 | label, exp, S |
| 34 | 0x1022 | MPLS 多标签 | label_pair, exp, S |
| 35 | 0x1023 | IP-in-IP | outer_sip, outer_dip, inner_sip, inner_dip |

**关键约束**：所有 pkt_support_id (1-35) 映射已定义，不可新增（需重新分配编码）

---

## 4. 性能与指标

| 指标 | 值 | 说明 |
|-----|-----|------|
| **表访问延迟** | 1-2 周期 | SRAM 单口/双口 |
| **缓存命中率** | >95% | 16KB SRAM 适应 port 数 ≤32 |
| **功耗** | ~5-10 mW | SRAM 动态功耗 |
| **面积** | ~0.2 mm^2 | 0.18μm 工艺 (参考) |

---

## 5. L1 实现方案

### 方案对比

| 方案 | 实现 | 优点 | 缺点 | 推荐度 |
|-----|------|------|------|--------|
| **A：硬连线** | 纯组合逻辑 | 无延迟、无功耗 | 不灵活，无法热更新 | ❌ |
| **B：小 SRAM**（推荐） | 16KB SRAM 表 | 灵活热更新，RC 可配 | 1-2 周期延迟 | ✅✅✅ |
| **C：寄存器表** | 寄存器组 | 极快延迟 | 容量限制，成本高 | 🟡 |

**推荐采用方案 B**（16KB SRAM）：
- 支持多端口（32+）× 多报文类型（36）的灵活组合
- RC 可热更新配置，无需重启硬件
- 功耗和延迟均衡

---

**本规范与 01_MASTER_SPEC.md §3 对应**
