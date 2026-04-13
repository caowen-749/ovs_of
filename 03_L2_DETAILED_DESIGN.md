# OVS Offload L2 详细方案设计摘要

**版本**：v2.0  
**日期**：2026-04-11  
**范围**：汇总 `00_INDEX.md`、`01_L1L2L3_MASTER_SPEC.md`、`03_L2_HASH_LOOKUP_SPEC.md`、`05_INTERFACE_AND_HANDOFF.md`、`06_ENDTOEND_WALKTHROUGH.md`、`07_FOOLPROOF_AND_VALIDATION.md`、`08_CAPACITY_AND_PERFORMANCE.md`、`09_MIGRATION_AND_COMPATIBILITY.md`、`10_PARSER_FIELD_EXTRACTION_SPEC.md`、`11_MASK_TABLE_AND_MASKING_SPEC.md`、`MASK_TABLE_HARDWARE_CONFIG.md`、`MASK_CAPACITY_ANALYSIS.md` 中与 L2 相关的设计口径。

---

## 1. 一句话结论

L2 是 OVS Offload 三级链路中的**规则定位层**：它不做最终语义匹配，只负责把 `schema_id + packet_key` 通过 `CRC32C + 开放寻址` 映射到可读的 L3 规则入口，并把 `entry_index / region_id / bucket_state / l3_format` 一起交给后续层处理。

---

## 2. L2 的职责边界

L2 只负责四件事：

1. **哈希定位**：将定长 `packet_key` 通过 `CRC32C` 映射到 L2 槽位。
2. **探针查找**：用线性探针处理冲突，直到命中或失败。
3. **元数据闸门**：确认槽位和 bucket 元数据都处于可读状态后，才允许进入 L3。
4. **L3 引导**：输出 `entry_index / region_id / l3_entry_size / l3_format_id`，供后续地址计算和规则解释使用。

L2 不负责：

- 动态生成 mask
- 推断 L3 条目布局
- 运行时做复杂内存分配
- 改写 packet_key 语义
- 以“hash 命中”替代 bucket 可读性校验

---

## 3. L2 的输入与输出

### 3.1 输入

L2 的输入来自 L1 和 Parser：

- `l1_hit`
- `hash_seed`
- `schema_id`
- `key_build_id`
- `packet_key` / `rss_hash_fields`
- `profile_id`

其中关键约束是：

- `schema_id` 唯一决定 packet_key 的字段顺序和总长度。
- 缺失字段必须补 `0`，不能因为报文变化让 key 变长。
- `hash_seed` 只参与 L2 域隔离，不改变 L3 语义。

### 3.2 输出

L2 向后输出的最小集合是：

- `fp`：16bit 指纹
- `entry_index`：17bit L3 条目索引
- `region_id`：2bit 规则区编号
- `slot_state`：2bit L2 槽状态
- `bucket_state`：2bit bucket 可读状态
- `l3_entry_size`：8bit L3 成员块大小
- `l3_format_id`：8bit L3 成员块格式标识

如果 `l1_hit=0`，则直接走 RSS / CPU fallback，不进入 L2/L3 查表。

---

## 4. L2 的内存与表结构

### 4.1 全局布局

- `MASK_TABLE_BASE = 0x000000`
- `L1_TABLE_BASE = 0x004000`
- `L2_TABLE_BASE = 0x044000`
- `L3_REGION0_BASE = 0x246000`，32B 区
- `L3_REGION1_BASE = 0x360000`，64B 区
- `L3_REGION2_BASE = 0x4B0000`，96B 区
- `L3_REGION3_BASE = 0x600000`，128B 区

### 4.2 L2 槽位

L2 槽位是 8B 固定结构：

```text
[15:0]   fp
[32:16]  entry_index
[34:33]  region_id
[36:35]  state
[63:37]  reserved
```

状态定义：

- `00` = empty
- `01` = tombstone
- `10` = updating
- `11` = valid

### 4.3 bucket meta

L2 还需要配套 bucket 元数据，不能只看 slot：

```text
L2_BUCKET_META {
  bucket_state:2
  entry_index:17
  region_id:2
  l3_entry_size:8
  l3_format_id:8
}
```

bucket 状态定义：

- `00` = empty
- `01` = blocked
- `10` = updating
- `11` = valid

约束：

- `slot_state == valid` 只是第一层门槛。
- `bucket_state != valid` 时，L3 **不得读取** 对应成员块。
- `entry_index / region_id / l3_entry_size / l3_format_id` 必须来自同一已提交版本，不能跨版本混搭。

---

## 5. 哈希输入与查表算法

### 5.1 输入序列化

L2 的哈希输入必须定长：

```text
buf = rss_hash_fields || mix_le32
```

其中：

- `rss_hash_fields` 由 `schema_id` 唯一确定
- `mix_le32 = profile_id(16) | hash_seed(16)`，小端拼接

这意味着：

- `schema_id` 决定字段选择和顺序
- `profile_id` 和 `hash_seed` 只影响域隔离
- 不同 schema 的 key 不能混用长度或顺序

### 5.1.1 输入字段的作用

L2 参与计算的输入不是“任意报文字段”，而是被 L1 和 Parser 收敛后的稳定输入集合。

#### L2 输入字段总表

| 字段 | 来源 | 作用 | 组装方式 | 是否影响语义 |
|---|---|---|---|---|
| `l1_hit` | L1 输出 | 决定是否进入 L2 | 直接门闸，`0` 直接 fallback | 否 |
| `schema_id` | L1 输出 | 决定 key 族、字段集合、顺序和长度 | 作为模板选择索引，先选 schema 再拼 key | 是 |
| `key_build_id` | L1 输出 | 决定 schema 内的子块拼装模板 | 选择字段子块、顺序、补零策略和打包方式 | 否 |
| `rss_hash_fields` | Parser CSR + L1 模板 | 承载真正参与 hash 的定长 key 主体 | 按 schema_id + key_build_id 取字段并拼接 | 是 |
| `hash_seed` | L1 输出 | L2 域隔离 | 参与 `mix_le32` 的高 16bit | 否 |
| `profile_id` | RC / 控制面 | 进一步区分 hash 域 | 参与 `mix_le32` 的低 16bit | 否 |
| `mix_le32` | `profile_id + hash_seed` | 作为 hash 尾部混合域 | 小端拼接后追加到 `rss_hash_fields` 尾部 | 否 |

补充说明：

- `schema_id` 和 `key_build_id` 都会影响 `rss_hash_fields` 的生成，但影响层级不同。
- `schema_id` 决定“这一类 key 长什么样”，`key_build_id` 决定“这一类 key 具体怎么拼”。
- 真正进入 `CRC32C` 的是完整的 `rss_hash_fields || mix_le32`，不是单独某个字段。

#### `l1_hit`

- **作用**：决定是否允许进入 L2
- **来源**：L1 输出
- **方式**：`l1_hit=0` 时直接 fallback，不进入 hash 计算和探针查找
- **意义**：防止未分类流量把 L2/L3 的规则空间当成普通查找空间使用

#### `schema_id`

- **作用**：决定 `rss_hash_fields` 的字段集合、字段顺序和总长度
- **来源**：L1 输出
- **方式**：L2 不自己猜字段布局，而是按 `schema_id` 去读取固定的 schema 定义
- **意义**：同一 `schema_id` 下，所有规则必须使用完全相同的 key 长度；不同 schema 不能共用一套变长输入

#### `key_build_id`

- **作用**：决定 `rss_hash_fields` 里每个“子块”怎么拼、从哪些 CSR 取值、哪些字段需要补零或省略
- **来源**：L1 输出
- **方式**：L2 不直接解释原始报文字段，而是把 `key_build_id` 当成“组装模板编号”
- **意义**：`schema_id` 解决“用哪类 key 布局”，`key_build_id` 解决“在这类布局里按哪个模板把子块拼出来”

这里说的“子块”可以理解为一个 key 中按模板定义的最小逻辑单元，例如：

- 外层 `sip` / `dip`
- 内层 `sip` / `dip`
- `proto` / `next_hdr`
- `sport` / `dport`
- `VNI` / `tunnel_id`
- `MAC` / `VLAN` / 控制字

`key_build_id` 的具体作用不是改语义，而是把这些子块按固定模板放进 `rss_hash_fields`：

1. 选择子块来源
   - 从哪个 CSR 地址读
   - 是外层还是内层
   - 是 MAC 子块、IP 子块还是隧道子块

2. 选择子块顺序
   - 例如先 `sip` 后 `dip`
   - 或先外层后内层
   - 或先控制字后地址

3. 选择子块宽度
   - 4B、8B、16B 的字段如何拼接
   - 多字段打包到同一个 32bit word 时如何拆分

4. 选择子块补零策略
   - 缺失字段如何补 `0`
   - 不适用的字段是否整段置零
   - 例如 no-L4 场景下 `sport/dport` 位置如何填充

5. 选择子块是否参与 hash
   - 某些模板只用于局部分类，不需要把所有可见字段都放进 hash
   - 某些模板用于 5-tuple 或隧道识别，则必须把对应子块完整纳入

在这个阶段，`key_build_id` 的作用是**模板驱动的拼装控制**，不是新的匹配语义：

- 它不决定 L3 怎么比对
- 它不决定 mask 怎么取
- 它不改变 `schema_id` 的稳定布局承诺
- 它只决定同一 `schema_id` 下，`rss_hash_fields` 由哪些子块按什么顺序、什么宽度拼起来

可把三者分工简化成：

- `schema_id`：选哪一种 key 族
- `key_build_id`：这类 key 族怎么组装
- `hash_seed`：这次组装出来的 key 去哪个 hash 域

如果实现层面需要更具体，可以把 `key_build_id` 理解为一个小型 `FIELD_DESC_TABLE` 索引：

```text
key_build_id -> 子块描述表
子块描述表 -> [
  {csr_addr, bit_range, byte_len, dst_word, dst_offset, zero_fill},
  ...
]
```

L2 计算输入时，控制面或 RC 先依据 `key_build_id` 选择模板，再由 Parser CSR 逐项取出对应子块，拼成定长 `rss_hash_fields`，最后再附加 `mix_le32` 进入 CRC32C。

#### VXLAN 例子

以 `schema_id = 0x100B` 的 VXLAN 为例，`key_build_id` 的重点通常是两类子块：

| 项 | 典型内容 | 作用 |
|---|---|---|
| 隧道子块 | `VNI / tunnel_id` | 用于区分租户或隧道实例 |
| 内层子块 | `inner_sip / inner_dip / inner_proto / inner_sport / inner_dport` | 用于隧道内实际流量匹配 |

同一个 VXLAN schema 下，可以根据业务目标选择不同的 `key_build_id`：

- `key_build_id = VXLAN_VNI_ONLY`：只把 `VNI` 放进 `rss_hash_fields`
  - 作用：按租户做粗粒度分流
  - 例子：`VNI`

- `key_build_id = VXLAN_VNI_PLUS_INNER_5T`：`VNI` + 内层五元组
  - 作用：在租户隔离基础上再按内层业务流精确区分
  - 例子：`VNI + inner_sip + inner_dip + inner_proto + inner_sport + inner_dport`

这说明：

- `schema_id = 0x100B` 先告诉系统“这是 VXLAN 族 key”
- `key_build_id` 再告诉系统“VXLAN 族里这次是只看 VNI，还是看 VNI + 内层五元组”
- 真正进入 CRC32C 的是按模板拼好的定长结果，而不是原始报文里所有字段的简单串联

#### `rss_hash_fields`

- **作用**：作为真正参与 `CRC32C` 的主体数据
- **来源**：Parser CSR 按 `schema_id` 规则提取并拼接
- **方式**：字段必须定长、按固定顺序、按固定端序写入；缺失字段补 `0`
- **意义**：它是规则语义本身的承载体，决定 hash 是否能把“同一类流量”稳定映射到同一桶

#### `hash_seed`

- **作用**：做 L2 域隔离
- **来源**：L1 输出
- **方式**：与 `profile_id` 组成 `mix_le32` 的高 16bit
- **意义**：同一套规则在不同 hash 域里可以落到不同槽位，但不会改变 L3 语义匹配结果

#### `profile_id`

- **作用**：提供可选的额外 hash 域区分
- **来源**：RC / 控制面配置
- **方式**：与 `hash_seed` 拼成 32bit 小端混合尾部
- **意义**：常规场景通常为 0；需要 ECMP / LAG / 多 profile 隔离时再启用

### 5.1.2 计算方式

L2 的输入组装顺序固定为：

1. 根据 `schema_id` 选定字段模板
2. 根据 `key_build_id` 选定子块拼装模板
3. 从 Parser CSR 读取对应字段子块
4. 按模板顺序写入 `rss_hash_fields`
5. 将 `profile_id` 和 `hash_seed` 拼成 `mix_le32`
6. 追加 `mix_le32` 到尾部
7. 对完整缓冲区做 `CRC32C`

示意图：

```text
Parser CSR --> schema_id --> key_build_id --> rss_hash_fields
                                   \-> key_len 固定
hash_seed + profile_id -----------------> mix_le32

rss_hash_fields || mix_le32 --> CRC32C --> idx0 / fp
```

### 5.1.3 为什么必须定长

- 定长可以让 RC、硬件、RISC-V 三方使用同一 hash 口径。
- 定长可以避免“字段缺失导致 hash 结果漂移”。
- 定长可以让 probe 结果可复现，便于验证和迁移。
- 定长可以让 L2 的性能估算成立，否则平均探针和缓存行为都会失真。

### 5.1.4 VXLAN 的 CRC32C 均匀性仿真

为了验证 `CRC32C` 在 VXLAN 场景下的散列均匀性，这里以 `VNI + 内层五元组` 的随机 100k 样本做仿真评估。

#### 仿真假设

- 场景：VXLAN
- 模板：`key_build_id = VXLAN_VNI_PLUS_INNER_5T`
- 输入字段：
  - `VNI`：24bit 随机
  - `inner_sip`：32bit 随机
  - `inner_dip`：32bit 随机
  - `inner_proto`：6 / 17 随机
  - `inner_sport`：16bit 随机
  - `inner_dport`：16bit 随机
- 固定混合域：
  - `profile_id = 0`
  - `hash_seed = 0x1234`
- 线性槽位数：
  - `N = 262144`
  - `idx = CRC32C(buf) & 0x3FFFF`

#### 采用的序列化方式

本次仿真使用的定长输入为：

```text
buf = VNI(3B LE) || inner_sip(4B LE) || inner_dip(4B LE) ||
      inner_proto(1B) || inner_sport(2B LE) || inner_dport(2B LE) ||
      mix_le32(4B LE)
```

其中 `mix_le32 = profile_id(16) | hash_seed(16)`。

#### 仿真结果

共运行 5 组独立随机种子，每组 100k 样本。结果如下：

| 指标 | 理论值 | 仿真均值 | 说明 |
|---|---:|---:|---|
| 样本数 | 100000 | 100000 | 固定输入规模 |
| 槽位数 | 262144 | 262144 | `2^18` |
| 装载因子 | 0.3815 | 0.3815 | `100000 / 262144` |
| 预计非空槽数 | 83137 | 83140.6 | 与理论值基本一致 |
| 预计冲突数 | 16863 | 16859.4 | 约 16.9% 的样本落入已占用槽位 |
| 单槽最大占用 | 约 5-6 | 5.6 | 5 组里最高观测到 7 |

#### 槽位占用分布

| 每槽命中数 k | 理论期望槽数 | 仿真均值槽数 |
|---|---:|---:|
| 0 | 179007 | 179003.4 |
| 1 | 68286 | 68287.8 |
| 2 | 13024 | 13026.2 |
| 3 | 1656 | 1658.2 |
| 4 | 158 | 157.6 |
| 5 | 12 | 10.2 |
| 6+ | 1 | 0.6 |

#### 结论

- 仿真分布与 Poisson 期望吻合，说明 `CRC32C` 对该 VXLAN 输入模板没有明显偏斜。
- 在 `100k / 262144` 的负载下，绝大多数槽位仍为空或仅命中 1 次。
- `max_occ` 最高只到 7，说明单纯从 hash 均匀性看，`CRC32C + 线性槽位` 能满足当前 100k 目标的分布要求。
- 这类结果支持把 `VNI + 内层五元组` 作为 VXLAN 场景下的稳定 hash 输入模板。

#### 说明

- 这里评估的是**hash 均匀性**，不是 L3 规则链长度或动作分发性能。
- 如果换成 IPv6 内层五元组，评估方法不变，只需替换序列化布局即可。
- 如果 `hash_seed` / `profile_id` 改变，槽位落点会变化，但分布形态应保持一致。

### 5.1.5 L3 链长统计

在这份仿真里，`L3 链长` 按“同一 L2 槽位下累计落入的规则数”来近似统计，也就是把同桶规则视为一条链。

本次使用的链长阈值为 `4`，用于衡量“大 L3 链”占比。

#### 链长统计结果

| 指标 | 数值 | 说明 |
|---|---:|---|
| 平均链长（非空槽） | `1.2045` | 落到非空槽后的平均链深 |
| 链长标准差（非空槽） | `0.4666` | 非空槽链长离散程度 |
| P95 链长（非空槽） | `2` | 95% 的非空槽链长不超过 2 |
| P99 链长（非空槽） | `3` | 99% 的非空槽链长不超过 3 |
| 最大链长 | `5` | 本次仿真中观测到的最大同槽规则数 |
| 大链阈值 | `4` | 统计 `chain >= 4` 的大链 |
| 大链槽位数 | `183` | 占全部 262144 槽位的 `0.0698%` |
| 大链样本数 | `744` | 占全部 100000 样本的 `0.744%` |

#### 结论

- 大多数槽位只承载 1 条规则，少量槽位达到 2-3 条，`>=4` 的大链非常少。
- 这说明在 `VNI + 内层五元组` 的真实 DTS VXLAN 模板下，`CRC32C` 的散列均匀性足以把大部分规则分散到低深度桶中。
- 从链长角度看，当前 `100k / 262144` 的负载下，L2 不会出现大面积的长链堆积。
- 如果后续实际抓包数据的 VNI 或内层五元组更集中，链长可能上升；此时应优先检查输入域是否过窄，而不是先怀疑 CRC32C。

#### 建议脚本

当前已有仿真脚本：

- [vxlan_crc32c_distribution_sim.py](/home/caowb/mce-pmd/subfunction_design_doc/ovs_offload_l1l2l3_unified/l2_detail/vxlan_crc32c_distribution_sim.py)

脚本支持两类真实输入：

- DTS VXLAN 计划文件：从 `cvl_switch_filter_test_plan.rst` 提取真实 `VNI` / `inner 5-tuple` 模板
- VXLAN `pcap`：从现场抓包直接抽取实际流量字段

推荐用法：

```bash
python3 /home/caowb/mce-pmd/subfunction_design_doc/ovs_offload_l1l2l3_unified/l2_detail/vxlan_crc32c_distribution_sim.py \
  --samples 100000 \
  --seed 20260411 \
  --large-chain-threshold 4 \
  --text-out /tmp/vxlan_l2_report.txt \
  --json-out /tmp/vxlan_l2_report.json
```

### 5.2 哈希公式

```text
H_slot = CRC32C(buf)
idx0   = H_slot & 0x3FFFF
fp     = (H_slot >> 16) & 0xFFFF
probe[i] = (idx0 + i) % 262144
```

固定约束：

- CRC32C 多项式固定为 `0x1EDC6F41`
- 端序固定为 LE
- probe 序列固定为线性探测

### 5.3 查表流程

1. 计算 `idx0` 和 `fp`
2. 从 `L2_TABLE_BASE` 开始按 probe 序列访问槽位
3. `empty` 直接 miss
4. `tombstone / updating` 继续 probe
5. 仅当 `valid && fp match` 时，读取 bucket meta
6. `bucket_state != valid` 时，返回 miss / retry / fallback
7. 只有所有条件都满足，才返回：
   - `entry_index`
   - `region_id`
   - `l3_entry_size`
   - `l3_format_id`

---

## 6. L2 到 L3 的交递关系

### 6.1 地址计算

L2 的输出不直接等于规则地址，L3 地址需要结合 region 大小计算：

```text
rule_addr = region_base[region_id] + entry_index × region_size[region_id]
```

region size 是 size-class 体系的一部分，当前口径对应四个区：

- 32B
- 64B
- 96B
- 128B

### 6.2 读取顺序

L3 读取前，必须按顺序完成：

1. 校验 `slot_state == valid`
2. 校验 `bucket_state == valid`
3. 使用 `region_id + l3_entry_size + l3_format_id` 解释成员块
4. 读取规则条
5. 校验 `valid`
6. 提取 `key_len` 和 `match_value`
7. 读取 `mask_id` 对应掩码
8. 执行 `(packet_key & mask) == match_value`

### 6.3 L2 与 L3 的分工

- L2 决定“去哪里找”
- L3 决定“找到后怎么解释”
- L2 只传递地址定位和解释元数据，不承担最终匹配语义

---

## 7. 容量与性能口径

### 7.1 容量

- L2 槽位数：`262144 = 2^18`
- 槽位大小：`8B`
- L2 总占用：`2.0 MB`
- 设计装载因子：`0.38`
- 对应 100k 规则时，平均探针约 `1.6`

### 7.2 性能

参考文档给出的性能目标和估算：

- L2 CRC32C 计算：约 `3-4` 周期
- L2 probe 平均：约 `2.6` 周期
- 探针命中分布：`62%@1`、`23%@2`、`10%@3`、`5%@4-8`
- 整体吞吐目标：`24.41 Mpps @256B`
- 目标长尾：`99.9% < 500ns`

### 7.3 设计含义

- `100k` 是整套 L1/L2/L3 联合容量目标，不是单独 L2 的容量宣言。
- L2 能支撑 100k，不代表 L3 在固定条长下天然能装下 100k。
- 如果仍按 `80B` 固定条长，8MB 下会卡在约 `70k-75k`。
- 因此最终硬件口径必须依赖 `size-class + 紧凑条目 / action 外挂`。

### 7.4 当前涉及的内存占用

下面按当前统一方案口径，把 L1 / L2 / L3 以及相关辅助表的内存占用拆开说明。

| 模块 | 当前占用 | 说明 |
|---|---:|---|
| `L1` | `16KB` | 固定小表，用于 `pkt_support_id + port_id -> schema_id/hash_seed/key_build_id` |
| `L2` | `2.0MB` | `262144` 个槽位，每槽 `8B`，用于 CRC32C 哈希定位和探针 |
| `L3` | 约 `6MB`（当前软件原型口径） | 在 `8MB` 总约束下，扣除基础设施后，当前原型可用于规则条的主要空间 |
| `MASK_TABLE` | `16KB` | `64 × 256B`，独立掩码目录 |
| `L1 + L2 + MASK_TABLE` | 约 `2.03MB` | 查表/分类基础设施的固定开销 |
| `L3 + 其他控制/碎片` | 约 `6MB` 左右 | 取决于条目长度、动作外挂比例、对齐和碎片率 |

补充说明：

- `8MB` 是当前统一方案的总约束，不是单独 L1/L2/L3 的总和。
- `L1` 和 `L2` 的占用是稳定基础开销，不随规则数大幅变化。
- `L3` 是主要可变空间，是否能装下 100k 规则，关键看 `size-class`、动作外挂和压缩策略。
- 如果仍采用 `80B` 固定条长，L3 有效容量会显著下降，无法稳定支撑 100k。
- 上面的 `6MB` 是扣除基础设施后的近似可用空间，不等于最终硬件方案的绝对值。

---

## 8. 迁移与兼容性影响

L2 相比旧设计的关键变化：

- Hash 函数从 `CRC32B / 其他 CRC` 收敛为 `CRC32C`
- 槽位数收敛为 `262K`
- probe 方式固定为线性
- `schema_id` 绑定后，key 语义和长度固定
- `entry_index / region_id / l3_entry_size / l3_format_id` 必须同版本提交

升级建议：

1. 先离线迁移旧规则
2. 重新计算 CRC32C
3. 重新装载到新 L2/L3 布局
4. 用验证样本确认 probe 和 bucket meta 一致

---

## 9. 与 mask / Parser 的关系

### 9.1 与 Parser 的关系

Parser 负责把原始字段写入 CSR，并在 `schema_id` 指定的格式下生成定长 `packet_key`。

L2 只消费这个定长 key，不负责字段提取本身。

### 9.2 与 mask 的关系

mask 表是独立的 16KB 区域，`mask_id` 由 L3 规则条决定，L2 不需要动态 materialize mask。

L2 的职责是把规则定位到正确的 L3 成员块；真正的 mask 读取和应用仍在 L3 阶段完成。

### 9.3 与 L1 的关系

L1 输出 `schema_id + hash_seed`，决定：

- 用哪套 key 布局
- 哈希域如何隔离
- 是否继续进入 L2

---

## 10. 关键不变量

1. `l1_hit=0` 时不得进入 L2/L3。
2. `schema_id` 唯一决定 key 序列化格式。
3. L2 输入必须定长。
4. CRC32C 多项式和端序必须与 RC / 硬件一致。
5. probe 序列必须是线性的，RC 和硬件不能分叉。
6. `slot_state != valid` 时不能读 bucket。
7. `bucket_state != valid` 时不能读 L3。
8. `entry_index / region_id / l3_entry_size / l3_format_id` 必须同版本提交。
9. L2 只负责定位，不负责最终匹配语义。

---

## 11. 验证要点

建议验证时重点检查：

- 同一 `buf` 的 CRC32C 是否一致
- RC 与硬件 probe 序列是否一致
- `empty / tombstone / updating / valid` 状态切换是否正确
- `bucket_state != valid` 时是否真的阻止了 L3 读取
- `entry_index` 是否落在对应 region 范围内
- `key_len` 是否在同一 `schema_id` 下保持固定
- `miss` 率和 probe 深度是否满足 `h <= 0.38` 的目标

---

## 12. 结论

L2 的设计已经收敛成一套清晰的工程模型：

- 输入固定
- 哈希固定
- probe 固定
- slot / bucket meta 固定
- L3 交递固定

真正需要保持一致的不是某一条规则，而是**RC、硬件、RISC-V、验证四方对同一套定位语义的共同理解**。只要这条链路不变，L2 就能稳定承接 100k@8MB 的目标口径。
