# OVS Offload L1->L2->L3 规则匹配统一设计规范 v2.0

**冻结版本**：2026-03-26  
**文档状态**：冻结（基于现有稳定设计整合）  
**适用范围**：包括但不限于 VXLAN、GENEVE、GRE、GTP、ESP、MPLS 等隧道及非隧道包  
**维护者**：MCE PMD 设计团队  

---

## 1. 执行摘要

本规范定义了 OVS Offload 硬件中 L1→L2→L3 的完整规则匹配链路。设计采用三层分离架构：
- **L1 分类**：基于报文类型（pkt_support_id）和入端口将报文映射到 schema_id，确定字段提取方案。
- **L2 Hash 查表**：使用 CRC32C hash 和开放寻址快速定位规则条目，装载因子 0.38，支持 100k 规则。
- **L3 规则匹配**：按 `(packet_key & mask) == match_value` 公式验证规则，执行匹配动作。

其中 `mask_id` 被定义为独立的“匹配字段组合索引”：
- 它不表示报文类型
- 它不改变 key 序列化格式
- 它只决定 packet_key 中哪些字段段参与 L3 比对
- 同一个 `mask_id` 可在不同报文组合间复用，只要对应 key 段语义兼容

本版本冻结的目标口径是：**总内存约 8MB、目标规则容量 100k、L3 采用紧凑/size-class 存储策略**。  
其中 `80B 固定条长` 仅作为当前 `ovs_kb_ab_stress` 软件原型的联调代理格式，不作为最终硬件容量基线。

### 1.1 文档一致性评估结论

本轮评估后，以下口径被明确为 **v2.0 当前生效基线**：

1. **硬件主基线选择 `100k@8MB`，因此 L3 规则存储采用紧凑/size-class 方案**
   - `32/64/96/128B size-class`、`region_id`、多规则区地址计算等表述属于当前硬件容量目标口径
   - `80B 固定条目` 仅是当前 `ovs_kb_ab_stress` 软件原型使用的代理实现，不应反向覆盖硬件规范

2. **`mask_id` 设计以 `11_MASK_TABLE_AND_MASKING_SPEC.md` 的 §0A、§1.1-§1.3 以及 JSON/RC 接口章节为准**
   - 当前主口径是 `mask_id` 作为独立匹配字段组合索引
   - 每项掩码大小 `256B`，按 `32bit` 粒度组织
   - 支持 RC 侧整表镜像、整表写脚本以及 JSON 导出/导入

3. **旧版口径仅作历史参考，不再作为当前约束**
   - 包括但不限于：`mask_id×512`、`26 个核心 mask`、`mask_id=100` 等示例
   - 若与本规范前述冻结参数冲突，以冻结参数为准

---

## 2. 设计总体架构

### 2.1 三级管道概览

```
┌─────────────────────────────────────────────────────────────────┐
│                        Parser 输入                               │
│  报文 + 分类结果 (pkt_support_id, port_id, parse_err, CSR...)     │
└────────────────────────┬────────────────────────────────────────┘
                         │
                    ┌────▼─────┐
                    │  L1 分类   │ 硬件小表（16KB SRAM）
                    │ 固定逻辑+表 │ pkt_type → schema_id
                    └────┬──────┘
                         │ schema_id, hash_seed, l1_hit
                         │
     ┌───────────────────┼───────────────────┐
     │                   │                   │
     │   ✓ L1 命中       │   ✗ L1 未命中     │
     │                   │                   │
     ▼                   ▼                   ▼
  ┌──────────┐      ┌────────────┐      [Fallback to SW]
  │L2 Hash表 │      │ RSS Hash   │
  │查表      │      │ 直接计算   │
  │(CRC)     │      │            │
  └────┬─────┘      └────────────┘
       │ entry_index, region_id
       │
       ▼
   ┌──────────────┐
   │ L3 规则区    │ size-class / 紧凑条目
   │ 规则匹配     │ (packet_key & mask) == match_value
   │ (ACMR)       │
   └────┬─────────┘
        │ matched_rule_ref, action
        │
        ▼
   [动作执行 + 转发]
```

### 2.2 关键流程参数

| 阶段 | 输入 | 输出 | 关键决策 | 时序 |
|------|------|------|--------|------|
| **L1** | pkt_support_id, port_id | schema_id, hash_seed | 查表或 miss | 1-2 周期 |
| **L2** | schema_id, full_key | entry_index, region_id, bucket_state, l3_format_id | 哈希碰撞探针 | ~2-3 周期 |
| **L3** | entry_index, region_id, bucket_state, l3_entry_size, mask_id, match_value | matched_rule_ref | (key & mask)==value | 1 周期 |

### 2.3 总览图

IPv4 + VXLAN 的完整流转总览图已单独整理到：

- [flow_overview/01_IPV4_VXLAN_PIPELINE.md](flow_overview/01_IPV4_VXLAN_PIPELINE.md)

---

## 3. L1 分类模块规范

### 3.1 职责与定位

L1 负责将报文分类为特定的 **schema_id**，该 schema 唯一确定后续 L2/L3 使用的 key 序列化格式和字段列表。L1 不由 RISC-V 代码实现，而是**固定逻辑 + 可配置小表**。

**核心假设**：同一 pkt_support_id + port_id 的组合对应相同的 key 字段组合（长度固定）。

参考文档：`riscv_l1_design_parser_support_pkt.md` §2-4、`riscv_3level_lookup_design.md` §2.1

### 3.2 L1 输入信号

| 信号名 | 位宽 | 来源 | 说明 |
|-------|------|------|------|
| `pkt_support_id` | 6 | Parser | 报文分类号，范围 0-35（其中 0 保留，1-35 有效） |
| `port_id` | 5 | Parser | 入端口号，用于 per-port 分类 |
| `parse_err` | 2 | Parser | 异常代码：0=正常，1=未预期错误，2=校验失败 |
| CSR 字段 | 32×64 | Parser CSR | 各字段值：MAC、IP、L4 端口、VNI 等，共 48×16bit 或 32×32bit |

### 3.3 L1 输出信号与表项结构

**L1 输出** (64bit)：

```
位  [63]    l1_hit         - 1=命中，转 L2；0=未命中，SW fallback
    [62:48] rsv            - 预留/ECC/版本（15bit）
    [47:32] hash_seed      - 域隔离种子（16bit）
    [31:16] schema_id      - 全 key 与 mask 族索引（16bit）
    [15:8]  key_build_id   - 键组装微程序 ID（可选，8bit）
    [7:4]   rss_mode       - 0=RSS(F) / 1=FD(H) / 2=双段（4bit）
    [3:0]   hash_domain    - 冗余/调试（4bit）
```

**L1 SRAM 表结构**：
- 大小：基线 16KB（可扩展）
- 寻址：`l1_idx = (port_id << 6) | pkt_support_id`，9-10 bit 地址线
- 容量：512-1024 项（port×pkt_type 组合）
- 接口：双口 SRAM 或寄存器表（支持硬件小 MUX）

### 3.4 Parser 输入处理与 Parse Error 转换

根据 Parser 错误代码，调整 pkt_support_id：

```c
if (parse_err == 1)      pkt_support_id := 9      // 异常包
else if (parse_err == 2) pkt_support_id := 10     // 错包
else                     pkt_support_id :=原值     // 正常包
```

参考文档：`riscv_l1_design_parser_support_pkt.md` §2.2

### 3.5 schema_id 编码规范

**统一公式**：`schema_id = 0x1000 | pkt_support_id`

**schema_id 映射表**（完整）：

| pkt_support_id | schema_id | 报文类型 | 说明 |
|---|---|---|---|
| 0 | 0x1000 | 保留 | 未使用 |
| 1 | 0x1001 | SC_NT_L4 | 非隧道 IPv4 + L4（TCP/UDP） |
| 2 | 0x1002 | SC_NT_NO_L4 | 非隧道 IPv4 无 L4（分片/AH） |
| 3 | 0x1003 | SC_NT_L4 | 非隧道 IPv6 + L4 |
| 4 | 0x1004 | SC_NT_NO_L4 | 非隧道 IPv6 无 L4 |
| 5 | 0x1005 | SC_NT_ICMPV6 | ICMPv6（邻接发现等） |
| 6 | 0x1006 | SC_L2_CTRL | ARP 包 |
| 7 | 0x1007 | SC_L2_CTRL | LACP/802.3 控制 |
| 8 | 0x1008 | SC_L2_CTRL | 其他 L2 控制 |
| 9 | 0x1009 | SC_EXC | 解析异常 |
| 10 | 0x100A | SC_EXC | 校验失败 |
| 11-32 | 0x100B-0x1020 | SC_TUNNEL | VXLAN/GRE/GENEVE/GTP/ESP 等 |
| 33 | 0x1021 | SC_MPLS | MPLS 单标签 |
| 34 | 0x1022 | SC_MPLS | MPLS 多标签 |
| 35 | 0x1023 | SC_IPIP | IP-in-IP |

**关键约束**：
- ✅ 所有 pkt_support_id (1-35) 映射已定，不可扩展（若需新类型须重新分配编码）
- ✅ schema_id 0x1000 保留给"未分类/保留"，L2/L3 不应处理

参考文档：`riscv_l1_design_parser_support_pkt.md` §5、`match_key_summary.md`

---

## 4. L2 Hash 查表模块规范

### 4.1 职责与定位

L2 负责快速定位规则条目所在的内存位置。采用 **CRC32C hash + 开放寻址** 设计，利用 fingerprint 预筛滤，在 262K 槽位上维持 ~1.6 次平均探针。

### 4.2 L1 级跳转表（一级表）

**定义**：由 L1 分类得到的 schema_id，通过一级表查询得到该 schema 的规则区起始位置。

**结构**：
- **地址宽度**：16 bit
- **项数**：建议 64K 项（但实际使用 35 个 schema，可优化为 48）
- **项宽度**：32 bit
- **总大小**：256 KB
- **寻址方式**：`addr = MASK_TABLE_SIZE + (schema_id << 2)`

**表项格式** (32bit)：

```
[31]      valid          - 1=有效
[30:8]    bucket_head    - 23bit，指向规则入口在二级表中的字节偏移
[7:0]     reserved       - 预留
```

**内存地址计算**：
```
rule_entry_base_addr = mem_base + MASK_TABLE_SIZE + L1_TABLE_SIZE
bucket_addr = rule_entry_base_addr + bucket_head
```

参考文档：`fd_first_level_hash_jump_table_design.md` §2-3、`ovs_offload_8m_memory_layout_spec.md` §1.2

### 4.3 L2 Hash 表（开放寻址）

**定义**：将规则的 full_key 通过 CRC32C hash 映射到固定大小的槽位数组，每个槽位包含指向 L3 规则区的引用。

**表设计参数**：

| 参数 | 值 | 说明 |
|-----|-----|------|
| **槽位总数 N** | 262144 (2^18) | 装载因子 100k/262k ≈ 0.38 |
| **槽位大小** | 8 字节 | fingerprint(16) + entry_index(17) + region_id(2) + state(2) + rsv(27) |
| **总内存占用** | 2.0 MB | 262144 × 8 |
| **Hash 函数** | CRC32C | 多项式 0x1EDC6F41（Castagnoli） |
| **探针方式** | 线性探测 | pos[i] = (idx0 + i) mod N |
| **探针上限 K** | 8～16 | 推荐 16（99%+ 成功率） |

**L2 Slot 结构** (8B = 64bit)：

```
[15:0]   fp             - fingerprint，16bit（value 的高 16 bit of hash）
[32:16]  entry_index    - 17bit，规则在 L3 某区内的条目索引（0-131071）
[34:33]  region_id      - 2bit，规则区编号（0-3：对应 32/64/96/128B 四区）
[36:35]  state          - 2bit，槽状态：00=empty / 01=tombstone / 10=updating / 11=valid
[63:37]  reserved       - 预留（27bit）
```

**Hash 输入序列化与混合**（必须定长）：

```
buf = rss_hash_fields || mix_le32

其中：
  rss_hash_fields (S) 
    - 由 schema_id 唯一确定的字段序列（例如 IPv4: etype, smac, dmac, sip, dip, proto, sport, dport）
    - 固定长度（例如 IPv4: 8×16bit = 128bit = 16B）
    - 缺失字段填 0，不可变长
    - 字节序：小端（LE）

  mix (32bit 小端)
    - [15:0]  profile_id（通常 0，可用于 ECMP/LAG load balance）
    - [31:16] hash_seed（来自 L1 输出，域隔离）

buf 总长：rss_fields_len + 4，末尾 4B 为 mix_le32
```

**Hash 计算公式**：

```
H_slot = CRC32C(buf)

idx0 = H_slot & (N - 1)                    // 初始槽索引
fp = (H_slot >> 16) & 0xFFFF               // 指纹，用于预筛选

probe[i] = (idx0 + i) % N,  i = 0..K-1    // 线性探测序列
```

**查表流程**（RISC-V 数据面）：

1. 按 schema_id 从 L1 配置表读取 `rss_schema[schema_id]`，确定序列化格式 → 详见 [10_PARSER_FIELD_EXTRACTION_SPEC.md](10_PARSER_FIELD_EXTRACTION_SPEC.md)
2. 从 Parser CSR 按格式提取 rss_hash_fields → S（定长化，补 0）
3. 构造 buf = S || mix_le32
4. 计算 H_slot = CRC32C(buf)
5. 初始化 idx0 = H_slot & (2^18 - 1), fp = (H_slot >> 16) & 0xFFFF
6. **Probe 循环** (i=0..K-1)：
   - 读 L2[idx0+i] 的 slot
   - 若 state==empty，报 miss
   - 若 state==valid 且 fp 匹配，继续读取 bucket meta
   - 若 bucket_state!=valid，停止后续 L3 读取，按 miss/retry/fallback 处理
   - 若 bucket_state==valid，拿到 `entry_index/region_id/l3_entry_size/l3_format_id` 后进入 L3 地址计算
   - 否则继续下一个探针
7. 若探针 K 次均未成功，报 miss

**L2 bucket meta 最小要求**：

- `bucket_state`：当前 bucket 是否允许被 L3 读取
- `l3_entry_size`：当前 L3 成员块大小
- `l3_format_id`：当前 L3 成员块解释格式

RC 下表约束：

1. 先把 `bucket_state` 置为 `updating/blocked`
2. 完成 L3 成员块写入
3. 提交 `entry_index/region_id/l3_entry_size/l3_format_id`
4. 最后原子切回 `bucket_state=valid`

数据面约束：

- 当 `bucket_state!=valid` 时，不允许继续读 L3
- 不能仅凭 `hash -> pos` 就直接假定当前 L3 桶“必定可读”

参考文档：`riscv_3level_lookup_design.md` §3.1-3.3、`riscv_l1_l2_logic_implementation_design.md` §3

### 4.4 性能指标

| 指标 | 实际 | 说明 |
|-----|------|------|
| **装载因子** | h = 0.38 (100k/262k) | 越小探针次数越少 |
| **平均探针次数** | E[K] ≈ 1/(1-h) ≈ 1.6 | 开放寻址理论下界 |
| **实践分布**（100k 条）| 62% @1 / 23% @2 / 10% @3 / 5% @4-8 | 大多数 ≤2 次 |
| **目标吞吐量** | 2×25G = 50G (≈24.41 Mpps @256B) | 线速转发 |
| **单周期频率** | 125 MHz (2×25G) | 时钟周期 8ns |
| **L2 访问延迟** | ~1.6 × mem_latency | 带 MUX/cache 优化 |

---

## 5. L3 规则匹配模块规范

### 5.1 职责与定位

L3 执行精确的规则匹配，即验证 `(packet_key & mask) == match_value` 是否成立。规则区采用多个定长块（size-class）设计，支持灵活的规则布局。详细设计已下沉到 [l3_detail/04_L3_DETAILED_DESIGN.md](l3_detail/04_L3_DETAILED_DESIGN.md)。

### 5.2 规则条结构（目标硬件口径）

L3 规则条在目标硬件中采用 `size-class` / region 组织，不存在全局统一固定条长。  
每条规则至少包含以下逻辑字段：

| 逻辑字段 | 说明 |
|-----|------|
| 链接与控制 | `next_fd_ptr / end / valid / mask_id / region-local meta` |
| `key_len` | 当前规则有效 key 长度，按 32bit word 计 |
| `match_value` | 与 `packet_key & mask` 比对的值 |
| action/动作引用 | 可为内联动作，也可为 `action_id` 外挂 |

说明：

- 逻辑字段固定，但实际字节布局由 `region(size-class)` 决定
- 小规则优先进入小条长 region，大规则进入更大条长 region
- 当前 `ovs_kb_ab_stress` 的 `80B` 结构仅是软件联调代理，不作为硬件主规范

#### 5.2.1 链接与控制字（8B）

```
[17:0]   next_fd_ptr     - 指向下一规则在规则区内的条数序号（0-131071）
[18]     end             - 1=本条是桶内链末条；0=有后续
[19]     valid           - 1=有效规则；0=已删除/占位符
[25:20]  mask_id         - 掩码索引（0-63）
[31:26]  reserved        - 预留（6bit）
[63:32]  reserved        - 预留（32bit）
```

**地址计算公式**：

```
当 end=0 时，下一规则地址 = region_base[region_id] + next_fd_ptr × region_size[region_id]
当 end=1 时，桶内链结束
```

#### 5.2.2 Match Key 与 Value

- **长度可变**：key_len 字段指定实际使用的字数（1-28）
- **字节对齐**：按 32bit 字对齐，不足 32 的字按 0 补齐
- **布局来源**：由 `schema_id/key_build_id` 唯一决定
- **例子**：
  - IPv4+TCP：sip(4) + dip(4) + proto(1) + sport(2) + dport(2) = 13B → 16B = 4 字
  - IPv6+TCP：sip(16) + dip(16) + proto(1) + sport(2) + dport(2) = 37B → 40B = 10 字

#### 5.2.3 Mask 来源（掩码表）

- **全局掩码表**：位于内存起始区域，按 `mask_id (0-63)` 索引
- **表项结构**：每项 `256B`，按 `32bit` 粒度组织（详见 [11_MASK_TABLE_AND_MASKING_SPEC.md](/home/caowb/mce-pmd/subfunction_design_doc/ovs_offload_l1l2l3_unified/11_MASK_TABLE_AND_MASKING_SPEC.md)）
- **查询方式**：

```
mask_addr = mask_table_base + (mask_id × 256)
mask_fields = *(mask_addr)  // 当前规则指定使用的 mask 数组
```

- **语义**：`mask_id` 是独立的匹配字段组合索引，不等同于 `pkt_support_id`
- **应用公式**：`full_key = packet_key & mask_fields`，然后 `full_key == rule.match_value` 对比

参考文档：[11_MASK_TABLE_AND_MASKING_SPEC.md](/home/caowb/mce-pmd/subfunction_design_doc/ovs_offload_l1l2l3_unified/11_MASK_TABLE_AND_MASKING_SPEC.md)、`ovs_offload_8m_memory_layout_spec.md` §1.3-1.4

### 5.3 规则区分布（四个 Size-Class）

**设计目标**：支持多种规则尺寸，避免内存浪费。

| Region | 条长 | 条数容量 | 总占用 | 说明 |
|--------|------|---------|-------|------|
| **Region 0** | 32B | ~36k | ~1.1MB | 小规则（L2 only 或 L3 短 key；无 action） |
| **Region 1** | 64B | ~20k | ~1.3MB | 中规则（标准 IPv4+L4） |
| **Region 2** | 96B | ~13k | ~1.3MB | 大规则（IPv6+L4） |
| **Region 3** | 128B | ~10k | ~1.3MB | 超大规则（多动作链或追加数据） |
| **合计** | — | ~79k | ~5.0MB | 仅示意四区静态容量，不代表最终 100k 闭环能力 |

**内存映射**（L1+L2+L3 总配置）：

```
mem_base (0)
  ├─ [0 - 16KB)         掩码表（MASK_TABLE）
  │                     64 × 256B，按 mask_id 索引
  │
  ├─ [16KB - 272KB)     L1 一级表（L1_TABLE）
  │                     64K × 4B = 256KB
  │
  ├─ [272KB - 2.27MB)   L2 Hash 表（L2_HASH_TABLE）
  │                     262144 × 8B = 2.0MB
  │
  ├─ [2.27MB - 3.35MB)  Region 0（32B）
  │                     ~1.1MB / 32 ≈ 36k 条
  │
  ├─ [3.35MB - 4.65MB)  Region 1（64B）
  │                     ~1.3MB / 64 ≈ 20k 条
  │
  ├─ [4.65MB - 5.95MB)  Region 2（96B）
  │                     ~1.3MB / 96 ≈ 13k 条
  │
  └─ [5.95MB - 8MB)     Region 3（128B）
                        ~2.05MB / 128 ≈ 16k 条
                        额外预留 ~1.1MB 用于对齐
```

**地址计算公式**：

```
rule_addr = region_base_offset[region_id] + entry_index × entry_size[region_id]

其中：
  region_base_offset[0] = 2.27MB (0x246000)
  region_base_offset[1] = 3.35MB (0x360000)
  region_base_offset[2] = 4.65MB (0x4B0000)
  region_base_offset[3] = 5.95MB (0x600000)

  entry_size[region_id] = [32, 64, 96, 128] 字节
```

参考文档：`ovs_offload_8m_memory_layout_spec.md` §3-6

### 5.4 规则匹配算法

**输入**：packet_key (P_key)、规则 value (R_value)、掩码 (R_mask)、优先级

**匹配条件**：

```
( P_key & R_mask ) == R_value  ?  true : false
```

**命中后动作**：
- 执行规则的 action 字段（转发、VLAN 修改、tunnel encap 等）
- **优先级**：同桶内首个匹配规则生效（FIFO 优先级）

**Miss 处理**：
- 探针完成后无匹配 → 报 miss
- miss 时使用备用动作（例如 drop、flood、RSS）

参考文档：`sriov_vcore_rule_table_design.md` §4、`riscv_3level_lookup_design.md` §3.4

---

## 6. 8M 内存布局与地址空间

### 6.1 内存总体分区表

| 区块 | 起始地址（字节） | 大小 | 终止地址 | 用途 |
|-----|------------|------|---------|------|
| **掩码表** | 0x000000 | 16 KB | 0x004000 | mask_id → mask，每项 256B |
| **L1 一级表** | 0x004000 | 256 KB | 0x044000 | schema_id → bucket_head |
| **L2 Hash 表** | 0x044000 | 2.0 MB | 0x244000 | hash 槽，8B/槽 |
| **对齐预留** | 0x244000 | 8 KB | 0x246000 | region 对齐 |
| **L3 Region0** | 0x246000 | 1.1 MB | 0x360000 | 32B 规则区 |
| **L3 Region1** | 0x360000 | 1.3 MB | 0x4B0000 | 64B 规则区 |
| **L3 Region2** | 0x4B0000 | 1.3 MB | 0x600000 | 96B 规则区 |
| **L3 Region3** | 0x600000 | 2.05 MB | 0x800000 | 128B 规则区 |
| **预留** | — | — | — | 对齐与冗余 |

**总占用**：~8.0 MB（包括预留）

### 6.2 地址计算公式

#### L1 一级表地址
```
l1_addr = mem_base + 0x4000 + (schema_id << 2)
          = mem_base + 16384 + schema_id × 4    [字节]
```

#### L2 Hash 表地址
```
l2_addr = mem_base + 0x44000 + ((idx0 + i) mod 262144) × 8
        = mem_base + 278528 + probe_idx × 8    [字节]
```

#### L3 规则地址
```
rule_addr = mem_base + region_base[region_id] + entry_index × region_size[region_id]
          = mem_base + [0x241DC0, 0x35DC0, 0x4B0000, 0x600000][region_id]
                     + entry_index × [32, 64, 96, 128]    [字节]
```

参考文档：`ovs_offload_8m_memory_layout_spec.md` §1-6

---

## 7. 关键参数冻结表

| 参数 | 值 | 位宽/范围 | 来源 | 备注 |
|-----|-----|----------|------|------|
| **pkt_support_id 范围** | 1-35 | 6 bit | Parser | 0 保留，1 有效 |
| **schema_id 范围** | 0x1000-0x1023 | 16 bit | L1 计算 | = 0x1000 \| pkt_support_id |
| **profile_id** | 0 (可扩) | 16 bit | 配置 | 用于 ECMP load balance |
| **hash_seed** | 0x0000-0xFFFF | 16 bit | L1 输出 | 域隔离，共 65536 个域 |
| **port_id** | 0-31 | 5 bit | Parser | 入端口号 |
| **l1_idx** | 0-1023 | 10 bit | 计算 | port_id << 6 \| pkt_support_id |
| **CRC32C 多项式** | 0x1EDC6F41 | — | 标准 | Castagnoli，不可更改 |
| **L1 SRAM 大小** | 16 KB | — | 设计 | 512-1024 表项 |
| **L1 表项宽度** | 64 bit | — | — | schema_id(16) + hash_seed(16) + ... |
| **L2 槽位数 N** | 262144 | 18 bit | 设计 | 2^18 |
| **L2 槽位宽度** | 8 字节 | — | — | fp(16) + entry_index(17) + region_id(2) + state(2) |
| **L2 装载因子** | 0.38 | — | 性能目标 | = 100k / 262k |
| **L2 平均探针数** | ~1.6 次 | — | 理论 | 1/(1-h) |
| **L2 探针上限 K** | 16 | — | 设计 | 99%+ 成功率 |
| **next_fd_ptr 位宽** | 17 bit | — | 设计 | 支持 131k 条规则 |
| **L3 条目策略** | 32/64/96/128B | — | **冻结** | `size-class` / 紧凑条目 |
| **规则 key 长** | 0-28 字 | 5 bit | 配置 | key_len 字段 |
| **规则 value 长** | 0-28 字 | — | 配置 | = key 长 |
| **规则 4 个区** | 32/64/96/128 | — | 设计 | size-class 方案 |
| **目标规则总数** | 100k | — | 设计目标 | 需依赖紧凑条目分布与动作外挂共同达成 |
| **8M 总内存** | — | — | 约束 | SRAM+规则表总占用 |

**版本与冻结时间**：
- v1.0（初始设计）：2025-Q4
- v2.0（统一冻结）：2026-03-26 ✅ **本文档**

---

## 8. 接口与信息交递

### 8.1 L1 → L2 接口

**信号**（来自 L1 SRAM 表项）：

```
L1_OUTPUT {
  l1_hit:1        - 1=命中；0=miss（转 RSS fallback）
  hash_seed:16    - 域隔离种子
  schema_id:16    - full_key 族索引 (0x1000-0x1023)
  key_build_id:8  - 键组装微程序（可选）
  rss_mode:4      - 0=RSS(F) / 1=FD(H)
  [其它预留]
}
```

**L2 期望的操作**：
1. 若 l1_hit=0，跳转到 RSS fallback，不进行 L2/L3 查表
2. 若 l1_hit=1，继续 L2 查表，使用 hash_seed 参与 mix 计算

**时序**：L1 输出延迟 ≤2 周期（表访问 + mux）

参考文档：`riscv_l1_design_parser_support_pkt.md` §4.2、`riscv_l1_l2_logic_implementation_design.md` §3.2

### 8.2 L2 → L3 接口

**信号**（来自 L2 Hash 表 slot）：

```
L2_OUTPUT {
  fp:16            - 指纹（已在 L2 比对）
  entry_index:17   - L3 条目索引 (0-131071)
  region_id:2      - 规则区编号 (0-3)
  state:2          - 槽状态 (valid=11b)
}
```

**L3 地址计算**：

```
rule_addr = region_base[region_id] + entry_index × region_size[region_id]

例如 region_id=1 (64B), entry_index=1000:
  rule_addr = 0x35DC0 + 1000 × 64
            = mem_base + 0x35DC0 + 64000
            = mem_base + 226752
```

**L3 读操作**：
1. 读 rule[0:79]（80 字节）
2. 校对 valid 标志
3. 提取 key_len，读 match_key + match_value
4. 从掩码表读取对应 pkt_id 的 mask → 详见 [11_MASK_TABLE_AND_MASKING_SPEC.md](11_MASK_TABLE_AND_MASKING_SPEC.md) §3
5. 执行匹配公式：(packet_key & mask) == match_value

参考文档：`riscv_3level_lookup_design.md` §3.4、`sriov_vcore_rule_table_design.md` §4

### 8.3 L3 → 动作执行接口

**信号**：

```
L3_RESULT {
  matched:1           - 1=匹配成功；0=fail（无后续规则则 miss）
  rule_ref:32         - 匹配规则的全局 ID（用于计数、log）
  action:14 byte      - 转发/修改/drop/tunnel 动作（详见 action spec）
}
```

**动作执行**（RISC-V/ACE）：
- 若 matched=1，应用 action 到数据帧
- 若 matched=0 且有后续规则，跟随 next_fd_ptr 继续匹配
- 若 matched=0 且无后续，进入 miss 处理（drop/RSS/flood）

---

## 9. 关键约束与不变量

这些约束**必须**遵循，违反将导致硬件行为未定义或性能严重下降。

### 9.1 MUST 约束（海森堡约束）

🔴 **MUST 1**：schema_id 唯一决定 key 序列化格式，**不允许变长**
- 同一 schema_id 对应的所有规则 key 必须等长
- 若需新的 key 格式，必须分配新 schema_id（新 pkt_support_id）
- 违反后果：L2 hash 计算不一致，大量 miss

🔴 **MUST 2**：hash_seed 仅用于 L2 hash 域隔离，**不影响 L3 语义匹配**
- hash_seed 参与 L2 hash 输入计算
- 同规则在不同 hash_seed 域下，L3 匹配结果必须相同
- 违反后果：同规则在不同 domain 下行为不一致

🔴 **MUST 3**：若目标是 `100k@8MB`，L3 规则区必须采用紧凑/size-class 方案，`80B 固定条目` 仅限软件原型使用
- 规则一旦放入 Region X，该条必须按 Region X 的条长处理
- 违反后果：地址计算错误，内存泄露/corruption

🔴 **MUST 4**：Probe 序列（线性探测）**RC/RISC-V 必须一致**
- RC 规则装载与 RISC-V 数据面查表必须使用同一 probe 顺序
- 若需改变算法（如二次探测），两侧必须同时更新
- 违反后果：RC 装入的规则 RISC-V 查不到

🔴 **MUST 5**：CRC32C 多项式与端序 **RC/硬件必须一致**
- 多项式固定：0x1EDC6F41（Castagnoli）
- 端序：小端（LE）
- 不同的 CRC 实现算出的 hash 值完全不同，导致 miss

### 9.2 SHOULD 约束（强烈建议）

🟡 **SHOULD 1**：优先复用标准 `mask_id` 目录，避免为单一报文私有化掩码语义
- 原因：保持 `mask_id` 作为独立匹配字段组合索引，便于跨报文复用与 RC/硬件联调
- 例外：若现有组合无法表达目标匹配语义，可新增 `mask_id`，但需同时补描述表与校验

🟡 **SHOULD 2**：next_fd_ptr 逻辑上应该保证 "链的尾部必定有 end=1 的规则"
- 否则可能出现链无限循环（硬件 watchdog 超时）

🟡 **SHOULD 3**：规则 key 长度每次改变时，应该重新校对掩码表的有效性
- 若 key_len 增加，新增字段可能与掩码表预设不符

### 9.3 性能约束

| 约束 | 指标 | 优先级 | 后果 |
|-----|------|--------|------|
| **装载因子** | h ≤ 0.4 | HIGH | 超过时 probe 深度剧增 |
| **Probe 上限** | K ≤ 16 | HIGH | 超过时吞吐下降，可能超时 |
| **规则总数** | ≤100k | HIGH | 超过时 8M 内存溢出 |
| **L1 访问延迟** | ≤2 周期 | MEDIUM | 影响管道整体延迟 |
| **L2/L3 命中率** | ≥99% | MEDIUM | 影响 CPU fallback 压力 |

---

## 10. 扩展点与演进规划

### 10.1 新增 pkt_support_id / schema_id 的设计流程

**场景**：需要支持新的报文类型（如 MPLS 多标签、VxLAN 后 VLAN 等）

**步骤**：

1. **评估需求**：确定新报文类型的 key 字段组成和数量
2. **分配 schema_id**：利用 pkt_support_id 空间（当前 35 已用，36+ 可用）
3. **定义序列化格式**：明确字段顺序与字节数（必须定长）
4. **更新 L1 SRAM**：在对应的 (port_id, pkt_support_id) 表项插入新 schema_id
5. **复用或扩展 mask_id**：优先复用现有标准组合；若不足，再新增 `mask_id` 并补充 materialize/校验
6. **回归测试**：验证新旧规则共存时的 hash 一致性与性能

### 10.2 profile_id 与域隔离扩展

**当前**：profile_id = 0（单个域）

**扩展方案**：
- profile_id 可扩展至 0-65535（16bit）
- 每个 profile 拥有独立的 L2 hash 参数（hash_seed 的不同组合）
- 用途：ECMP/LAG 负载均衡、多租户隔离等

**影响**：
- L2 hash 输入 mix 构造需调整
- RC 规则装载时需指定 profile_id
- 数据面查表时需按 profile 计算 hash

### 10.3 字段扩展与新协议支持

**目标**：支持 IPv6、VLAN、MPLS 正交组合

**技术方案**：

**方案 A**（当前）：枚举所有组合
- 优点：简单，无额外硬件
- 缺点：pkt_support_id 空间有限（已占 35），难以支持所有组合
- 示例：需区分 "IPv4+VLAN+VXLAN"、"IPv6+VLAN+VXLAN" → 两个独立 pkt_support_id

**方案 B**（未来演进）：嵌套式分类
- L1 第一步分类：基础协议 (IP/non-IP)
- L1 第二步分类：额外选项（VLAN/MPLS/私有头）
- 优点：扩展性好，支持任意组合
- 缺点：需增加 L1 复杂度，可能增加延迟

**建议**：当前采用 **方案 A**，监控 pkt_support_id 使用率，若达到 90%+，考虑 **方案 B** 升级

### 10.4 向 200k 规则扩展的技术探讨

**当前主口径**：8M 内存，目标规则容量 100k，依赖 `size-class + 动作外挂/压缩` 达成

**扩展需求**：若需 200k 规则

**方案 1**：增加内存至 16M
- 简单扩倍
- 成本：SRAM 单元数增倍，功耗、面积

**方案 2**：进一步压缩平均条长
- 通过提高小 size-class 占比、压缩动作字段、扩大动作外挂比例降低平均条长
- 核心目标不是“固定条长从 80B 降到 66B”，而是让实际平均条长继续下降

**方案 3**：分层规则表
- 热规则放在小型 SRAM（快速）
- 冷规则放在大容量 DRAM/Narrow-port memory
- 需增加控制逻辑判决热/冷，影响性能均一性

**建议**：短期内继续推进 **方案 2**（提高紧凑条目占比 + 动作外挂），若需 200k+，再考虑 **方案 1**（16M 内存升级）

参考文档：`ovs_offload_8m_memory_layout_spec.md` §6（容量计算）

---

## 11. 参考文档与溯源

本文档综合了以下 ovs_offload 目录中的核心设计文档：

| 源文档 | 章节对应 | 引用内容 |
|-------|--------|--------|
| `10_PARSER_FIELD_EXTRACTION_SPEC.md` | §4-5 | Parser CSR 字段提取、Packet Key 生成流程 |
| `11_MASK_TABLE_AND_MASKING_SPEC.md` | §0A, §1.1-§1.3 | `mask_id` 语义、掩码表布局、RC/JSON 接口 |
| `riscv_l1_design_parser_support_pkt.md` | §3-4 | L1 表项结构、pkt_support_id 范围、schema_id 映射 |
| `riscv_3level_lookup_design.md` | §4-5,8 | L2 hash 设计、装载因子、性能指标 |
| `fd_first_level_hash_jump_table_design.md` | §4.2 | 一级表结构、bucket_head 定义 |
| `ovs_offload_8m_memory_layout_spec.md` | §6-7 | 8M 分区、地址计算、四区规则分布 |
| `sriov_vcore_rule_table_design.md` | 历史参考 | 早期规则条原型与联调背景 |
| `riscv_l1_l2_logic_implementation_design.md` | §8.1-8.2 | L1→L2 接口、键组装 |
| `match_key_summary.md` | §3 | key 字数约束、32 字上限 |
| `riscv_vxlan_ovs_pipeline_matchkey_spec.md` | §2 | VXLAN 隧道 key 规范 |

---

## 12. 文档变更记录

| 版本 | 日期 | 变更 | 作者 |
|-----|------|------|------|
| v1.0 | 2025-Q4 | 初始设计文档（分散） | PMD Team |
| v2.0 | 2026-03-26 | 统一 L1/L2/L3 规范，冻结当前主口径（`100k@8MB`、`size-class`、独立 `mask_id`） | PMD Team |

---

**文档结束**
