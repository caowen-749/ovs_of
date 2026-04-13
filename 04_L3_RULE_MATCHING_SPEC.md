# OVS Offload L3 规则匹配设计规范

**版本**：v2.0  
**日期**：2026-03-26  
**参考**：01_L1L2L3_MASTER_SPEC.md §5  

> 兼容入口：L3 详细设计的正式版本已迁移到 [l3_detail/04_L3_DETAILED_DESIGN.md](l3_detail/04_L3_DETAILED_DESIGN.md)。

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
