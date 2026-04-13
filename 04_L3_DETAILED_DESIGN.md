# OVS Offload L3 详细方案设计

**版本**：v2.0  
**日期**：2026-03-26  
**参考**：[../01_L1L2L3_MASTER_SPEC.md](../01_L1L2L3_MASTER_SPEC.md) §5  

> 本文件是 L3 设计的独立目录版；根目录下的旧入口保留为兼容索引。

---

## 1. L3 职责

L3 执行精确匹配：`(packet_key & mask) == match_value`，输出匹配规则的动作。

---

## 2. 规则条结构

> 当前主口径：
> - **目标硬件**：为满足 `100k@8MB`，L3 规则区采用紧凑/`size-class` 组织
> - **当前软件原型**：`ovs_kb_ab_stress` 使用固定 `80B` 代理条目，仅用于联调与工具链验证
> - 本文正文仅定义**目标硬件口径**；`80B` 原型条目不作为本规范的结构约束

### 2.1 总体布局

目标硬件的 L3 规则条采用 `size-class` 变长组织，规则被分配到固定条长的 region 中。  
每条规则至少包含以下逻辑字段：

| 逻辑字段 | 说明 |
|-----|------|
| 链接与控制 | `next_fd_ptr / end / valid / mask_id / region-local meta` |
| `key_len` | 当前规则有效 key 长度，按 32bit word 计 |
| `match_value` | 参与 `(packet_key & mask) == match_value` 比对的值 |
| action/动作引用 | 可为内联动作，也可为动作表索引 |

说明：

- 上表描述的是**逻辑字段组成**，不是单一固定字节布局
- 具体字节数由所在 `region(size-class)` 决定
- 小规则优先落入小条长 region，大规则落入更大条长 region
- 当前软件原型中的 `80B` 结构仅是为了模拟这套逻辑字段，并不等同于硬件最终布局

### 2.2 链接与控制字（8B）

```
[17:0]   next_fd_ptr     - 指向下一规则的条数索引（17bit）
[18]     end             - 1=本条是链末；0=有后续  
[19]     valid           - 1=有效规则；0=占位符/已删除
[25:20]  mask_id         - 掩码 ID（6bit，支持 0-63 个掩码）【新增】
[31:26]  reserved        - 预留（6bit）
[63:32]  reserved        - 预留（32bit）
```

**mask_id 用途**：
- 规则可以指定使用哪套掩码（通过 mask_id）
- 多个规则可以共享同一套掩码（相同 mask_id）
- 掩码表查询公式：`mask_addr = mask_table_base + mask_id × 256`
- 默认值：mask_id=0（通用掩码，通常用于精确匹配，mask=0xFFFFFFFF）

**链遍历**：
```
当 end=0 时:
  next_rule_addr = region_base[region_id] + next_fd_ptr × region_size[region_id]
当 end=1 时:
  链结束
```

### 2.3 Key 长度字段（2B）

```
[9:0]    key_len         - 有效 key 长度（0-28 字，对应 0-112B）
[15:10]  reserved
```

例如 IPv4+TCP key = 8 字 = 32B，则 key_len = 8

### 2.4 Match Value 与 Key 长度

- `match_value` 按 32bit 字对齐存储
- 有效范围由 `key_len` 决定，不足部分补 0
- 段序列化与字段布局由对应 `schema_id/key_build_id` 决定
- 具体最多可内联多少 word，取决于该规则所在 `region` 的容量预算

**例子**：
```
schema_id = 0x1001 (IPv4+TCP)
  key：[sip(4) | dip(4) | proto(1) | sport(2) | dport(2)] = 13B
  对齐：16B = 4 字
```

### 2.5 Action 字段

硬件容量口径下，action 可采用两种实现方式：

- 小动作内联在规则条中
- 大动作通过 `action_id` 外挂到独立动作表

推荐优先考虑“动作引用/外表”方案，以降低大条长规则对容量的压力。

---

## 3. 规则区分布（4 个 Size-Class）

| Region | 条长 | 容量 | 总占用 | 用途 |
|--------|------|------|--------|------|
| Region 0 | 32B | ~36k | 1.1MB | 小规则 |
| Region 1 | 64B | ~20k | 1.3MB | 标准规则（IPv4+TCP） |
| Region 2 | 96B | ~13k | 1.3MB | 大规则（IPv6+TCP） |
| Region 3 | 128B | ~10k | 1.3MB | 超大规则 |
| **合计** | — | ~79k | ~5.0MB | 仅示意四区静态容量分布，不代表最终 100k 闭环能力 |

### 3.1 资源块数量与口径说明

当前 L3 规则区采用静态 size-class 分区。对资源块数量的理解需要分成两层：

1. **文档保守容量口径**
   - 用于设计讨论和容量预估
   - 直接对应上表中的 `~36k / ~20k / ~13k / ~10k`
   - 优点是便于快速看出各区的预期容纳能力

2. **按当前地址窗口硬算的物理块数**
   - 用于理解当前内存映射里实际切出的区间大小
   - 更适合判断“理论上最多能切出多少个条目”

按当前地址窗口，资源块数量可粗算如下：

| Region | 条长 | 地址窗口 | 窗口大小 | 理论块数 |
|--------|------|----------|----------|----------|
| Region 0 | 32B | `0x246000 - 0x360000` | 1,138,688B | 35,584 |
| Region 1 | 64B | `0x360000 - 0x4B0000` | 1,376,256B | 21,504 |
| Region 2 | 96B | `0x4B0000 - 0x600000` | 1,376,256B | 14,336 |
| Region 3 | 128B | `0x600000 - 0x800000` | 2,097,152B | 16,384 |

说明：

- 上面的“理论块数”是按地址窗口直接除以条长得到的上限，不包含额外管理开销
- 文档表格中的 `~36k / ~20k / ~13k / ~10k` 是更保守的容量预估，便于控制 100k 目标下的余量和布局风险
- 其中 Region 3 的地址窗口相对更大，但当前容量表仍按保守口径写成 `~10k`，这是为了给动作外挂、保留区和后续扩展留余量

### 3.1.1 统一块大小策略示例

下面这张表用于回答“如果把可用 L3 空间按同一种块大小切分，能支持多少条规则”：

| 策略 | 估算平均块长 | 估算规则数 | 说明 |
|---|---:|---:|---|
| **极限小块** | `32B` | `187.9k` | 理论上限，适合几乎全是短规则、动作极度外移的场景 |
| **乐观** | `51.68B` | `116.3k` | IPv4 占比高、少量 IPv6，且规则内容压得比较紧 |
| **基线** | `57.6B` | `104.4k` | IPv4 85% / IPv6 15% 的较合理估算 |
| **偏保守** | `64B` | `93.9k` | IPv4 规则里有较多中等长度条目，100k 边缘 |
| **原型口径** | `73B` | `82.4k` | action 压缩但未完全外移，仍偏原型思路 |
| **固定 80B** | `80B` | `75.2k` | 当前软件原型口径，对照用，不是最终目标 |
| **大块混合** | `96B` | `62.6k` | IPv6 或复杂隧道规则占比明显上升 |
| **超大块** | `128B` | `47.0k` | 最不利场景，适合少量复杂规则 |

说明：

- 上表中的“估算规则数”是按当前 L3 可用字节约 `6,012,928B` 直接除算得到的
- 这类估算适用于“统一块大小”或“动态池化”的策略比较
- 它**不等同于**当前静态四区分配的保守容量表
- 如果采用静态四区分配，则仍以 `32B ~36k / 64B ~20k / 96B ~13k / 128B ~10k` 为准

### 3.2 地址计算

```
rule_addr = region_base[region_id] + entry_index × region_size[region_id]

region_base = [0x246000, 0x360000, 0x4b0000, 0x600000]
region_size = [32, 64, 96, 128]

例：region_id=1, entry_index=1000
  rule_addr = 0x360000 + 1000 × 64 = mem_base + 3.55MB
```

说明：

- `entry_index` 与 `region_id` 共同决定 L3 规则地址
- 不存在“全局统一固定 80B 步长”的硬件地址计算
- 若软件原型内部使用固定 `80B` 代理条目，仅限原型内部，不应外推到 RC/硬件地址公式

---

## 4. 匹配公式与算法

### 4.1 精确匹配

```
匹配条件: (packet_key & mask) == match_value

mask：全局掩码表（mask_id → mask）
```

### 4.2 掩码表查询

```
规则中的 mask_id (6bit) 决定使用哪套掩码：

mask_addr = mask_table_base + mask_id × 256
mask_value = MEM[mask_addr]  // 按 mask_id 索引的掩码表

掩码表组织（当前主口径）：
  mask_id=0-63
  单项大小 256B
  粒度 32bit
  真正的物理 mask word 由 `mask_id + key_build_id` materialize 得到
```

### 4.3 匹配流程

```
1. 读 rule[0:79]
2. IF rule.valid == 0: RETURN NOMATCH
3. 从 rule 控制字提取 mask_id（[25:20]）
4. 查掩码表：mask_addr = mask_table_base + mask_id × 256
5. 读掩码：mask_value = MEM[mask_addr]
6. IF (packet_key & mask_value) == rule.match_value:
     RETURN MATCH, rule.action
   ELSE:
     IF rule.end == 1: RETURN MISS
     ELSE: 继续下一条规则
```

### 4.4 优先级语义

**当前设计**：同一桶内，**首个匹配规则生效** （FIFO）。

---

## 5. 关键约束

🔴 **MUST**：规则条不可跨 region
- 一旦分配到 Region X，必须按 X 的条长处理

🔴 **MUST**：next_fd_ptr 指向同一 region 内的相对条数
- 没有跨 region 链

🔴 **MUST**：mask 表按 `mask_id` 全局索引
- `mask_id` 独立于 `pkt_support_id`
- 同一 `mask_id` 可被多个报文组合复用，只要 `key_build_id` 语义兼容

🟡 **SHOULD**：end=1 标志必须明确，避免无限循环

---

**本规范与 01_MASTER_SPEC.md §5 对应**
