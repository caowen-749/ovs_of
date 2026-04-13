# OVS Offload RISC-V 汇编编程模型

**版本**：v2.0  
**日期**：2026-03-27  
**参考**：03_L2_HASH_LOOKUP_SPEC.md、l3_detail/04_L3_DETAILED_DESIGN.md、05_INTERFACE_AND_HANDOFF.md、11_MASK_TABLE_AND_MASKING_SPEC.md  

---

## 1. 文档目标

本文档不是新的架构设计，而是把现有 L1/L2/L3 规范收敛成**RISC-V 汇编工程师可直接据此编程**的数据面模型。

目标：

- 固定热路径可见的数据结构
- 固定字段偏移和状态机
- 固定查表执行顺序
- 明确哪些工作必须由 RC 预处理，不能留给汇编热路径
- 给出可直接映射到汇编代码的寄存器/内存访问模板

配套产物：

- [13_RISCV_RV32_ASM_INCLUDE_TEMPLATE.S](/home/caowb/mce-pmd/subfunction_design_doc/ovs_offload_l1l2l3_unified/13_RISCV_RV32_ASM_INCLUDE_TEMPLATE.S)
  提供 `.equ`、位提取模板和 compare loop 宏参考
- [14_RISCV_LOOKUP_HOTPATH_SKELETON.S](/home/caowb/mce-pmd/subfunction_design_doc/ovs_offload_l1l2l3_unified/14_RISCV_LOOKUP_HOTPATH_SKELETON.S)
  提供完整的 `lookup_hotpath.S` 骨架，便于汇编工程师直接填空实现
- [rv32_demo/README.md](/home/caowb/mce-pmd/subfunction_design_doc/ovs_offload_l1l2l3_unified/rv32_demo/README.md)
  提供一套最小可运行的 RV32 bare-metal demo、Makefile 与 QEMU 启动脚本

建议阅读顺序：

1. 先阅读本文档，理解固定热路径结构和状态机
2. 再打开 [13_RISCV_RV32_ASM_INCLUDE_TEMPLATE.S](/home/caowb/mce-pmd/subfunction_design_doc/ovs_offload_l1l2l3_unified/13_RISCV_RV32_ASM_INCLUDE_TEMPLATE.S)，抄取 `.equ` 和宏
3. 最后以 [14_RISCV_LOOKUP_HOTPATH_SKELETON.S](/home/caowb/mce-pmd/subfunction_design_doc/ovs_offload_l1l2l3_unified/14_RISCV_LOOKUP_HOTPATH_SKELETON.S) 为基础填写 CRC32C、probe 限制、action 解释和回退路径
4. 若需要本机直接 bring-up，进入 [rv32_demo/README.md](/home/caowb/mce-pmd/subfunction_design_doc/ovs_offload_l1l2l3_unified/rv32_demo/README.md) 按最小 demo 流程编译和运行

---

## 2. 汇编侧总原则

RISC-V 数据面只负责：

1. 接收 L1 输出
2. 计算 L2 hash / probe
3. 读取 L2 slot
4. 读取 bucket meta
5. 校验状态
6. 计算 L3 地址
7. 读取 rule
8. 读取 mask slot
9. 执行 `(packet_key & mask) == match_value`
10. 输出 action 或 miss

RISC-V 数据面**不负责**：

- 动态 materialize mask
- 推断 L3 成员块格式
- 推断 bucket 是否处于编程中
- 运行时做复杂内存分配
- 根据逻辑 `mask_id` 现算物理掩码位置

这些都必须由 RC 在装载时预处理完成。

---

## 3. 热路径固定结构

### 3.0 推荐内存基址

建议汇编侧把以下基址在启动阶段装入固定寄存器：

| 名称 | 基址 | 说明 |
|-----|------|------|
| `MASK_TABLE_BASE` | `0x000000` | 物理 mask slot 表 |
| `L1_TABLE_BASE` | `0x004000` | L1 一级表 |
| `L2_TABLE_BASE` | `0x044000` | L2 hash 槽位表 |
| `L2_BUCKET_META_BASE` | 由 RC/硬件定义 | bucket meta 表 |
| `L3_REGION0_BASE` | `0x246000` | 32B region |
| `L3_REGION1_BASE` | `0x360000` | 64B region |
| `L3_REGION2_BASE` | `0x4B0000` | 96B region |
| `L3_REGION3_BASE` | `0x600000` | 128B region |

说明：

- `L2_BUCKET_META_BASE` 需要在实现中显式定义，不能靠隐含推导
- `MASK_TABLE_BASE` 对汇编侧应理解为 **mask_slot 表基址**
- 逻辑 `mask_id` 不应直接出现在热路径寻址公式中

### 3.1 L1 输出

```
L1_OUTPUT {
  l1_hit:1
  hash_seed:16
  schema_id:16
  key_build_id:8
  rss_mode:4
}
```

汇编约束：

- `l1_hit == 0` 时直接走 fallback
- 不允许继续 L2/L3 访问

建议寄存器约定：

- `s0`：`L1_OUTPUT` 基址
- `s1`：`packet_key` 基址

### 3.2 L2 Slot

```
L2_SLOT (8B) {
  [15:0]   fp
  [32:16]  entry_index
  [34:33]  region_id
  [36:35]  slot_state
  [63:37]  reserved
}
```

推荐按两个 32bit word 读取：

| word | 位段 | 含义 |
|-----|------|------|
| `slot_w0` | `[15:0]` | `fp` |
| `slot_w0` | `[31:16]` | `entry_index[15:0]` |
| `slot_w1` | `[0]` | `entry_index[16]` |
| `slot_w1` | `[2:1]` | `region_id` |
| `slot_w1` | `[4:3]` | `slot_state` |
| `slot_w1` | `[31:5]` | reserved |

`slot_state`：

- `00` = empty
- `01` = tombstone
- `10` = updating
- `11` = valid

汇编约束：

- `empty` 直接 miss
- `tombstone/updating` 不得进入 L3，继续 probe
- 只有 `valid && fp match` 才允许读 bucket meta

建议常量：

```asm
.equ L2_SLOT_SIZE,        8
.equ L2_SLOT_W0_OFF,      0
.equ L2_SLOT_W1_OFF,      4
.equ L2_STATE_EMPTY,      0
.equ L2_STATE_TOMBSTONE,  1
.equ L2_STATE_UPDATING,   2
.equ L2_STATE_VALID,      3
```

推荐位提取宏模板：

```asm
# 输入:
#   t0 = slot_w0
#   t1 = slot_w1
# 输出:
#   t2 = fp
#   t3 = entry_index
#   t4 = region_id
#   t5 = slot_state

andi  t2, t0, 0xFFFF          # fp
srli  t3, t0, 16              # entry_index[15:0]
andi  t6, t1, 0x1
slli  t6, t6, 16
or    t3, t3, t6              # entry_index[16:0]
srli  t4, t1, 1
andi  t4, t4, 0x3             # region_id
srli  t5, t1, 3
andi  t5, t5, 0x3             # slot_state
```

### 3.3 L2 Bucket Meta

```
L2_BUCKET_META {
  bucket_state:2
  entry_index:17
  region_id:2
  l3_entry_size:8
  l3_format_id:8
}
```

推荐按两个 32bit word 打包：

| word | 位段 | 含义 |
|-----|------|------|
| `meta_w0` | `[1:0]` | `bucket_state` |
| `meta_w0` | `[18:2]` | `entry_index` |
| `meta_w0` | `[20:19]` | `region_id` |
| `meta_w0` | `[31:21]` | reserved |
| `meta_w1` | `[7:0]` | `l3_entry_size` |
| `meta_w1` | `[15:8]` | `l3_format_id` |
| `meta_w1` | `[31:16]` | reserved / version |

`bucket_state`：

- `00` = empty
- `01` = blocked
- `10` = updating
- `11` = valid

汇编约束：

- `bucket_state != valid` 时必须停止 L3 读取
- 不能仅凭 `hash -> pos` 假定当前 L3 桶可读
- `l3_entry_size` 用于地址步长
- `l3_format_id` 用于解释当前规则布局

建议常量：

```asm
.equ L2_BUCKET_META_SIZE,     8
.equ L2_META_W0_OFF,          0
.equ L2_META_W1_OFF,          4
.equ BUCKET_STATE_EMPTY,     0
.equ BUCKET_STATE_BLOCKED,   1
.equ BUCKET_STATE_UPDATING,  2
.equ BUCKET_STATE_VALID,     3
```

推荐位提取宏模板：

```asm
# 输入:
#   t0 = meta_w0
#   t1 = meta_w1
# 输出:
#   t2 = bucket_state
#   t3 = entry_index
#   t4 = region_id
#   t5 = l3_entry_size
#   t6 = l3_format_id

andi  t2, t0, 0x3             # bucket_state
srli  t3, t0, 2
andi  t3, t3, 0x1FFFF         # entry_index
srli  t4, t0, 19
andi  t4, t4, 0x3             # region_id
andi  t5, t1, 0xFF            # l3_entry_size
srli  t6, t1, 8
andi  t6, t6, 0xFF            # l3_format_id
```

### 3.4 L3 Rule

逻辑字段固定：

```
L3_RULE {
  ctrl_word
  key_len
  match_value[0..N-1]
  action / action_id
}
```

其中 `ctrl_word` 至少包含：

- `next_fd_ptr`
- `end`
- `valid`
- `mask_slot_id`

注意：

- 汇编侧优先使用 `mask_slot_id`
- 不推荐在热路径里使用逻辑 `mask_id` 再做二次转换

推荐最小控制字布局：

```
CTRL_WORD {
  [17:0]   next_fd_ptr
  [18]     end
  [19]     valid
  [25:20]  mask_slot_id
  [31:26]  reserved
}
```

说明：

- 若后续 `mask_slot_id` 位宽需要扩大，应优先扩大控制字字段，不应让汇编热路径增加额外间接层
- `l3_format_id` 决定该规则条后续字段如何解释；汇编侧只允许按预定义格式分支，不允许做动态结构猜测

建议最小 word 偏移：

```asm
.equ L3_RULE_CTRL_OFF,        0
.equ L3_RULE_KEYLEN_OFF,      4
.equ L3_RULE_VALUE_OFF,       8
```

建议位提取宏模板：

```asm
# 输入:
#   t0 = ctrl_word
# 输出:
#   t1 = next_fd_ptr
#   t2 = end
#   t3 = valid
#   t4 = mask_slot_id

li    t6, 0x3FFFF
and   t1, t0, t6              # next_fd_ptr[17:0]
srli  t2, t0, 18
andi  t2, t2, 0x1             # end
srli  t3, t0, 19
andi  t3, t3, 0x1             # valid
srli  t4, t0, 20
andi  t4, t4, 0x3F            # mask_slot_id
```

### 3.4A l3_format_id 约束

`l3_format_id` 不是运行时可变脚本，而应该是**有限个预定义格式编号**。

建议：

- `0`：保留/非法
- `1`：标准 rule 格式 A
- `2`：标准 rule 格式 B
- `3`：标准 rule 格式 C

汇编约束：

- 仅允许对少量固定 `l3_format_id` 做分支
- 不允许按 `l3_format_id` 解释任意变长/任意布局结构

### 3.5 Mask Slot

```
MASK_SLOT {
  mask_word[0..63]
}
```

属性：

- 单 slot 大小：`256B`
- 粒度：`32bit`
- 热路径只按 `mask_slot_id` 读取

建议常量：

```asm
.equ MASK_SLOT_SIZE,      256
.equ MASK_SLOT_WORDS,     64
.equ MASK_SLOT_W0_OFF,    0
```

---

## 4. RC 预处理职责

RC 必须在装载规则时完成：

1. 根据 `schema_id/key_build_id` 固定 key 布局
2. 根据逻辑 `mask_id` 生成物理 `mask_slot`
3. 为规则分配 `mask_slot_id`
4. 写入 L3 规则条中的 `mask_slot_id`
5. 写入 `bucket_meta.entry_index/region_id/l3_entry_size/l3_format_id`
6. 通过 `bucket_state` 控制提交时序

推荐提交顺序：

1. `bucket_state = updating`
2. 写 L3 成员块
3. 写 `mask_slot`
4. 写 bucket meta
5. `bucket_state = valid`

RISC-V 汇编侧不得看到“半写入”的 bucket meta。

### 4.1 推荐状态转换

| 阶段 | bucket_state | 汇编侧行为 |
|-----|--------------|-----------|
| 初始空桶 | `empty` | 直接 miss |
| 预留但禁止读 | `blocked` | miss 或 fallback |
| RC 编程中 | `updating` | 不得读 L3 |
| 已提交 | `valid` | 允许继续热路径 |

### 4.2 原子提交要求

RC 至少要保证以下写入顺序：

1. `bucket_state <- updating`
2. L3 member block 写入完成
3. `mask_slot` 写入完成
4. `entry_index/region_id/l3_entry_size/l3_format_id` 写入完成
5. `bucket_state <- valid`

禁止顺序：

- 先 `valid` 后写 member block
- 先 `valid` 后写 `mask_slot`
- 先提交 `entry_index`，后提交 `l3_entry_size`

### 4.3 RC 提交时序图

```text
RC                               RISC-V
|                                  |
| bucket_state = updating          |
|--------------------------------->|  看到 updating: 不读 L3
| 写 L3 member block               |
| 写 mask_slot                     |
| 写 entry_index/region_id         |
| 写 l3_entry_size/l3_format_id    |
| 内存顺序屏障 / commit barrier     |
| bucket_state = valid             |
|--------------------------------->|  看到 valid: 允许继续热路径
```

### 4.4 RC 禁止时序

```text
错误示例 A:
  bucket_state = valid
  然后再写 member block

错误示例 B:
  先写 entry_index
  还没写 l3_entry_size
  bucket_state 就切 valid

错误示例 C:
  member block 已更新
  mask_slot 还没更新
  bucket_state 已切 valid
```

以上三种时序都会导致汇编侧读取到“结构自洽性不成立”的半成品。

---

## 5. 汇编热路径

### 5.1 固定执行顺序

```
1. 读 L1_OUTPUT
2. if !l1_hit -> fallback
3. 组 hash 输入并计算 CRC32C
4. probe L2 slot
5. if slot invalid -> next probe / miss
6. 读 bucket meta
7. if bucket_state != valid -> miss/retry/fallback
8. rule_addr = region_base[region_id] + entry_index * l3_entry_size
9. 读 rule
10. if !rule.valid -> miss
11. 取 mask_slot_id
12. 读 mask slot
13. for each word:
      masked = packet_key[word] & mask_word[word]
      if masked != match_value[word]: goto next_rule_or_miss
14. 命中，输出 action
```

### 5.1A 固定地址公式

```asm
# L2 slot
l2_slot_addr = L2_TABLE_BASE + probe_idx * L2_SLOT_SIZE

# L2 bucket meta
bucket_meta_addr = L2_BUCKET_META_BASE + probe_idx * 8

# L3 rule
rule_addr = region_base[region_id] + entry_index * l3_entry_size

# mask slot
mask_addr = MASK_TABLE_BASE + mask_slot_id * MASK_SLOT_SIZE
```

### 5.1B Region Base 选择

建议把四个 region base 固定放到 `s4-s7`：

- `s4` = `L3_REGION0_BASE`
- `s5` = `L3_REGION1_BASE`
- `s6` = `L3_REGION2_BASE`
- `s7` = `L3_REGION3_BASE`

按 `region_id` 选择时，优先采用小分支或查表，不建议在热路径里做复杂乘除。

RV32 建议模板：

```asm
beqz  region_id, use_r0
li    t0, 1
beq   region_id, t0, use_r1
li    t0, 2
beq   region_id, t0, use_r2
j     use_r3
```

### 5.2 伪汇编

```asm
# a0 = packet_key_base
# a1 = l1_output_base
# s2 = L2_TABLE_BASE
# s3 = L2_BUCKET_META_BASE
# s4-s7 = L3 region base
# s8 = MASK_TABLE_BASE

load_l1:
  lw   t0, 0(a1)              # 读 l1_output 低字
  andi t1, t0, 0x1            # l1_hit
  beqz t1, fallback

calc_hash:
  # 省略：按 schema/key_build 固定格式组 hash 输入
  # 省略：CRC32C

probe_l2:
  # slot_addr = L2_TABLE_BASE + probe_idx * 8
  # 读 slot_w0 / slot_w1
  # 判 slot_state / fp
  # empty -> miss
  # tombstone/updating -> next probe

read_bucket_meta:
  # meta_addr = L2_BUCKET_META_BASE + probe_idx * 8
  # 读 meta_w0 / meta_w1
  # bucket_state != valid -> miss_or_retry
  # 解析 entry_index / region_id / l3_entry_size / l3_format_id

read_rule:
  # rule_addr = region_base + entry_index * l3_entry_size
  # 读 ctrl_word / key_len / match_value
  # if !valid -> miss
  # 取 mask_slot_id

read_mask:
  # mask_addr = mask_table_base + mask_slot_id * 256

compare_loop:
  lw   t2, 0(packet_key_ptr)
  lw   t3, 0(mask_ptr)
  lw   t4, 0(match_value_ptr)
  and  t5, t2, t3
  bne  t5, t4, next_rule_or_miss
  addi packet_key_ptr, packet_key_ptr, 4
  addi mask_ptr, mask_ptr, 4
  addi match_value_ptr, match_value_ptr, 4
  addi word_cnt, word_cnt, -1
  bnez word_cnt, compare_loop

match_hit:
  # 输出 action 或 action_id
```

### 5.2A next_rule_or_miss 模板

```asm
next_rule_or_miss:
  beqz  end_flag, follow_next
  j     miss

follow_next:
  # next_rule_addr = region_base + next_fd_ptr * l3_entry_size
  # 重新读下一条 rule
  j     read_rule
```

### 5.2B bucket_state 失败策略

建议优先级：

1. `blocked` -> 直接 miss / fallback
2. `updating` -> miss 或有限次 retry
3. `empty` -> 直接 miss

若实现 retry，必须有上限计数，禁止无界自旋。

### 5.3 建议寄存器分工

| 寄存器 | 建议用途 |
|-----|------|
| `s0` | `L1_OUTPUT` 基址 |
| `s1` | `packet_key` 基址 |
| `s2` | `L2_TABLE_BASE` |
| `s3` | `L2_BUCKET_META_BASE` |
| `s4-s7` | `L3_REGION0..3_BASE` |
| `s8` | `MASK_TABLE_BASE` |
| `t0-t2` | slot/meta 解析临时值 |
| `t3-t6` | compare loop 临时值 |
| `a0-a1` | 输入/输出返回值 |

说明：

- `s` 寄存器用于长期保存基址，减少热路径重复装载
- `t` 寄存器用于 probe 和 compare 的瞬时计算
- 若核上寄存器压力更紧，可把 `region_base` 改成小表 + `t` 寄存器查表

### 5.5 CRC32C 子程序边界

建议把 CRC32C 单独做成子程序或宏：

- 输入：`packet_key` 固定格式缓冲区地址、长度
- 输出：`H_slot`
- 约束：RC 与汇编数据面必须使用完全一致的多项式、端序、补 0 策略

不建议在主匹配循环里内联展开超长 CRC 逻辑，除非核上已经验证过时延收益。

### 5.4 建议 compare loop 终止条件

建议严格按 `key_len_words` 控制比较次数：

- `word_cnt = key_len_words`
- 每轮比较一个 `32bit word`
- 一旦 `bne` 失败立即跳 `next_rule_or_miss`
- 不允许扫描到 `key_len_words` 之外的 padding word

---

## 6. 汇编禁止事项

以下逻辑不得放进汇编热路径：

1. 逻辑 `mask_id -> 物理 mask` 的动态转换
2. bucket 成员格式的推断
3. L3 成员块大小的推断
4. 编程状态下的“试探性读取”
5. 运行时链路上的内存申请/释放
6. 非定长结构解释
7. 根据“可能的默认条长”猜测 L3 成员大小
8. 在 `bucket_state != valid` 时读 rule 或 mask

---

## 7. 最小内存原则

为了适应 RISC-V 紧内存环境，推荐以下原则：

1. 规则条中存 `mask_slot_id`，不存运行时二次映射所需冗余信息
2. mask table 只存**实际使用到的物理 slot**
3. 逻辑 `mask_id` 留在 RC 语义层，不进入热路径核心存储
4. bucket meta 只保留汇编必须知道的最小字段
5. 所有结构优先定长、按 32bit 对齐

### 7.1 热路径最小缓存建议

若 RISC-V 本地 SRAM 紧张，优先保留：

1. `packet_key` 工作缓冲
2. L2 probe 临时寄存器
3. 当前 rule 的短窗口缓存
4. 当前 mask slot 的流式读取窗口

不建议在核内长期缓存：

- 全量 mask 语义表
- `key_build_id x mask_id` 二维展开表
- 非当前 probe 相关的 L3 成员块

### 7.2 推荐最小驻留数据

若必须继续压缩内存，优先保留：

- `region_base[4]`
- `MASK_TABLE_BASE`
- `L2_TABLE_BASE`
- `L2_BUCKET_META_BASE`
- 小型 CRC32C 常量表或宏

其余调试、统计、扩展语义表应尽量留给 RC 或较慢路径。

---

## 8. 给汇编工程师的结论

如果某个信息是**运行时必须知道**的，就必须在结构里显式给出；  
如果某个信息可以在 RC 装载时算好，就不应该留给汇编热路径。

因此，汇编工程师最终应面对的是：

- 固定格式的 `L2_SLOT`
- 固定格式的 `L2_BUCKET_META`
- 固定格式的 `L3_RULE`
- 固定格式的 `MASK_SLOT`

而不是一套需要运行时自行推断语义的抽象模型。

### 8.1 最终落地口号

可以直接给汇编工程师一句话：

**“汇编热路径只认 slot、meta、rule、mask_slot 四种定长对象；其他语义都由 RC 预处理。”**

### 8.2 给实现负责人的一句校验标准

如果某个热路径字段需要汇编工程师在代码里“猜”，说明这个字段设计还不合格。

---

**本规范面向 RISC-V 汇编工程师使用，是 01/03/04/05/11 的汇编收敛视图。**
