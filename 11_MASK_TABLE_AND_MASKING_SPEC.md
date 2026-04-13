# 掩码表与掩码应用设计规范

**版本**：v2.0  
**日期**：2026-03-26  
**参考**：01_L1L2L3_MASTER_SPEC.md §5.2.3、§6.1；l3_detail/04_L3_DETAILED_DESIGN.md §2.2、§4.2  

---

## 0A. 文档状态说明与当前生效口径

本文件在长期演进过程中合并过多轮设计讨论，后半部分仍保留了部分旧版示例与历史推导。为避免阅读歧义，当前实现与联调应统一采用以下口径：

- `mask_id` 有效范围：`0-63`
- 单项掩码大小：`256B`
- 粒度：`32bit`
- 当前活动 `mask_id` 目录：基于“组合族 + 字段位图”的 `58` 个活动项
- RC/软件接口：支持 `program/export`、整表镜像、整表写脚本，以及 JSON 导出/导入
- 这些 RC/JSON/helper 接口与 `mask_id` 设计本身正交，不要求 L3 规则条必须是固定 `80B`
- 当前 `ovs_kb_ab_stress` 使用 `80B` 规则代理格式，但这不应覆盖 `100k@8MB` 的硬件容量口径

若文档后续章节仍出现以下表述，应视为**历史示例**，不作为当前实现基线：

- `26 个核心 mask`
- `mask_addr = mem_base + mask_id × 512`
- `mask_id=100`
- 以旧版单协议掩码命名直接代表当前统一目录

## 0. 快速索引：掩码来源与应用（32bit 粒度，面向 RISC-V）

```
L3 规则条读入（目标硬件：size-class；当前软件原型：80B 代理）
  ↓
提取 rule.mask_id（rule[25:20]，6bit，0-63）
  ↓ [规则指定使用哪套掩码 - 灵活选择]
  ↓
掩码表查询：mask_addr = mem_base + mask_id × 256
  ↓ [32bit 粒度，步长 256B，对齐 RISC-V 操作宽度]
  ↓
读掩码数据 (256B，64 个 32bit 字段)
  ↓
应用掩码（按 32bit 为单位）：
  full_key[i] = packet_key[i] & mask_word[i]
  ↓ [每次一个 32bit AND 运算，无须拆分]
  ↓
比对：full_key == rule.match_value
  ↓
规则匹配判决
```

**关键特性**（32bit 粒度设计）：
- **mask_id 范围**：0-63（64 套独立掩码，6bit 字段）
- **掩码粒度**：**32bit（4B）** ✅ 对齐 RISC-V 32bit 操作宽度
- **每套掩码大小**：256B（64 个 32bit 字段，覆盖最长 256B 的 packet_key）
- **硬件效率**：RISC-V 每次一个 32bit AND，无需拆分，性能最优
- **灵活性**：同一 pkt_type 的不同规则可使用不同 mask_id，无需多个 pkt_support_id
- **字段组合**：支持任意字段的 0xFFFFFFFF（精确）/ 0x00000000（通配）混合组合
  - 示例：rule_a 使用全精确组合
  - 示例：rule_b 使用 `sip+sport` 双字段组合
  - 示例：rule_c 使用 `sip+dip` 地址对组合

**与旧设计的差异**：
| 特性 | 旧设计 | 现设计（32bit✅） |
|-----|--------|------------|
| 掩码索引 | pkt_support_id (36 个) | mask_id (64 个) |
| 掩码粒度 | 32bit（4B） | **32bit（4B）**✓✓✓ |
| 单条掩码大小 | 96B | **256B** |
| RISC-V 对齐 | 需拆分操作 | **原生 32bit 操作**✓ |
| 同 pkt_type 多掩码 | ❌ 需多 pkt_id | ✓ **支持多 mask_id** |
| 活动掩码套数 | ~14 个 | **58 个** |
| 当前支持报文覆盖率 | ~90% | **当前测试模型已覆盖全部已支持报文的匹配字段组合** |


---

## 1. 概述与职责（32-bit 粒度设计）

**核心流程**：
```
Packet Key（L1/L2 提取，可变长 up to 256B）
  ↓
规则条中的 mask_id（rule[25:20]，6bit，0-63）
  ↓ [按 mask_id 查掩码表]
  ↓
Mask Table → mask_fields（256B，64 个 32-bit 单位）
  ↓
逐 32-bit 字段应用掩码
  Packet Key & Mask = Full Key（去掩码）
  ↓
与规则 Match Value 逐字段比对 (full_key == rule.match_value)
  ↓
规则匹配判决
```

**本设计的价值**：
1. **32-bit 对齐 RISC-V 操作**：32-bit（4B）为基本单位，与 RISC-V 原生操作宽度完美对齐
   - 无需拆分操作，单次 32-bit AND 完成字段掩码应用
   - 性能最优，无额外开销
   - 每条规则的 packet_key 可达 256B（64 个 32-bit 字段）

2. **高度灵活组合**：64 个 mask_id 可定义不同策略，同一 pkt_type 的规则灵活应用
   - pkt_type=IPv4+TCP → 可用 mask_id=0（全精确）、mask_id=2（只 5-tuple）、mask_id=5（只 SIP）、mask_id=14（只 SIP+SPORT）
   - 无需创建多个 pkt_support_id，简化 Parser 和 L1 分类逻辑
   - 支持单字段、双字段、多字段的任意组合

3. **内存高效**：16KB 掩码表（64 × 256B）支持 64 套完全独立的配置
   - vs 旧设计的 3.5KB（36 个 pkt_id × 96B）
   - 换来泛用性和灵活性的大幅提升
   - 单个掩码表大小固定，易于硬件实现

4. **硬件友好**：
   - 32-bit 掩码操作与 RISC-V 总线对齐
   - 单条指令 AND 完成字段控制，无拆分开销
   - 逐字段不匹配时立即返回，支持流水线并行处理

---

## 1.1 mask_id 的设计本意与边界

`mask_id` 的本意不是描述“报文类型”，而是描述“匹配字段组合”。

在统一设计中，三者职责必须解耦：

- `schema_id`：定义 packet_key 的字段布局、顺序与 `key_len`
- `key_build_id`：定义如何从 Parser/CSR 字段组装 packet_key
- `mask_id`：定义 packet_key 中哪些 32bit 字段或 bit 段参与 L3 比对

因此，`mask_id` 可以被理解为：

- 一套预先编码好的“匹配组合模板”的索引
- 一条规则在 L3 阶段选用的掩码策略编号
- 一个独立于 `pkt_support_id/schema_id` 的匹配语义维度

**关键结论**：

- 同一 `schema_id` 可复用多个不同 `mask_id`，表达不同粒度的匹配策略
- 同一 `mask_id` 也可被多个不同报文组合复用，只要这些报文在各自 schema 下，被掩码的 key 段位置具有一致的逻辑含义
- `mask_id` 不得改变 packet_key 的布局，也不得改变 `key_len`

---

## 1.2 mask_id 复用原则与扩展策略

### 1.2.1 复用原则

`mask_id` 预先编码的是“字段匹配组合模板”，而不是“某一种报文专属掩码”。

因此，新增报文类型时应优先判断：

1. 新报文是否能通过新的 `schema_id/key_build_id` 映射到既有的 packet_key 布局
2. 该布局下是否已有可复用的 `mask_id` 组合模板
3. 只有在现有组合无法表达目标匹配语义时，才新增新的 `mask_id`

**复用判断依据**：

- 不是报文名字是否相同
- 而是 packet_key 的对应 32bit word 位置是否承载相同语义

示例：

- 多种 tunnel 报文如果都把 `outer_sip/outer_dip/tunnel_id` 映射到相同 word 位置，可复用同一个 `mask_id`
- IPv4 与 IPv6 即使都想表达“只匹配源/目的地址”，若 key 布局不同，也不一定直接复用同一个 `mask_id`

### 1.2.2 扩展策略

`mask_id` 设计应服务于“可重构匹配报文扩展”：

- 新增协议时，优先补 `schema_id` 与 `key_build_id`
- 若现有 `mask_id` 已覆盖所需字段组合，则直接复用
- 若现有 `mask_id` 不足，再新增新的组合模板

这样可以避免：

- 为每种报文重复定义掩码
- 用新增 `pkt_support_id` 的方式去表达本应属于 L3 的匹配策略
- 随协议扩展导致 `mask_id` 语义碎片化

**推荐原则**：

- `mask_id` 面向“字段组合语义”设计
- `schema_id/key_build_id` 面向“报文布局标准化”设计
- 扩展新报文时优先对齐布局、复用组合，后新增编号

---

## 1.3 标准 mask_id 组合目录（v1）

下表给出推荐的标准组合目录。目录关注“匹配字段组合语义”，而不是报文名字本身。

| mask_id | 组合名 | 组合语义 | 典型适用 |
|-----|-----|-----|-----|
| 0 | `exact_all` | 全字段精确匹配 | 所有 schema 的默认精确匹配 |
| 1 | `ctrl_word_only` | 仅匹配控制字/异常字 | L2 ctrl、异常包、默认控制类 |
| 2 | `outer_l3_addr_pair` | 仅匹配外层地址对 | IPv4 2T、ARP、部分 tunnel outer 2T、参数化 4-word 模板 |
| 3 | `outer_l3_addr_proto` | 匹配外层地址对 + L3 协议 | IPv4 3T |
| 4 | `outer_5tuple` | 匹配外层 IPv4 5-tuple | IPv4 5T |
| 5 | `ipv6_addr_pair` | 匹配 IPv6 源/目的地址 | IPv6 2T、ICMPv6 地址对 |
| 6 | `ipv6_addr_proto` | 匹配 IPv6 地址对 + Next Header | IPv6 3T |
| 7 | `ipv6_5tuple` | 匹配 IPv6 5-tuple | IPv6 5T |
| 8 | `tunnel_outer_triple` | 匹配 tunnel outer 关键三元组：`outer_sip/outer_dip/tunnel_id` | VXLAN/GRE/GENEVE/GTP/ESP 等外层隧道识别 |
| 9 | `tunnel_inner_v4_5tuple` | 匹配 inner IPv4 5-tuple | 隧道内层 IPv4 流识别 |
| 10 | `tunnel_inner_v6_5tuple` | 匹配 inner IPv6 5-tuple | 隧道内层 IPv6 流识别 |
| 11 | `ipip_4ip_pair` | 匹配 outer/inner IPv4 地址组 | IP-in-IP |
| 12 | `mpls_1label` | 匹配单层 MPLS label 字 | MPLS 单标签 |
| 13 | `mpls_2label` | 匹配双层 MPLS label 字组 | MPLS 多标签 |
| 14 | `icmpv6_type_code` | 仅匹配 ICMPv6 `type/code` | ND、RA/RS、诊断报文 |
| 15 | `tunnel_id_only` | 仅匹配 tunnel ID / VNI 段 | 基于 VNI/TEID/隧道标识的快速分流 |

### 1.3.1 目录使用规则

- 新报文接入时，应先判断是否能复用上述已有组合
- 若一个新 schema 仅在 key 布局上变化，但匹配语义与已有组合一致，应直接复用相同 `mask_id`
- 只有在“现有组合无法表达目标字段组合”时，才允许新增新的 `mask_id`

### 1.3.1A 以五元组组合覆盖角度看当前目录的欠缺

若按外层五元组语义 `{SIP, DIP, PROTO, SPORT, DPORT}` 来看，一个报文理论上存在：

- `1` 字段组合：5 种
- `2` 字段组合：10 种
- `3` 字段组合：10 种
- `4` 字段组合：5 种
- `5` 字段组合：1 种

即总计 `31` 种非空组合。

从这个维度审视，当前 `0-15` 标准目录更接近“v1 核心组合集”，并不是“五元组组合全覆盖目录”。以当前原型中的外层 IPv4 五元组为例，已覆盖的核心组合主要是：

- `SIP + DIP`：`mask_id=2`
- `SIP + DIP + PROTO`：`mask_id=3`
- `SIP + DIP + PROTO + SPORT + DPORT`：`mask_id=4`
- `exact_all`：在 `KB_IPV4_5T` 上与全 5-tuple 语义基本重合

这意味着下面几类组合在当前 v1 目录中仍然缺位：

1. **单字段组合缺位**
   - `仅 SIP`
   - `仅 DIP`
   - `仅 PROTO`
   - `仅 SPORT`
   - `仅 DPORT`

2. **双字段组合覆盖不足**
   - 当前只有 `SIP + DIP`
   - 缺少 `SIP + PROTO`、`DIP + PROTO`
   - 缺少 `SPORT + DPORT`
   - 缺少地址与端口交叉组合：`SIP + SPORT`、`SIP + DPORT`、`DIP + SPORT`、`DIP + DPORT`
   - 缺少 `PROTO + SPORT`、`PROTO + DPORT`

3. **三字段与四字段组合基本未体系化**
   - 当前只标准化了 `SIP + DIP + PROTO`
   - 其他三字段组合尚未进入正式目录
   - 四字段组合目前也没有标准编号

4. **IPv4 与 IPv6 的“相同语义组合”尚未形成对齐策略**
   - 例如 `仅 SIP`、`SIP + DIP`、`SIP + DIP + PROTO` 这些语义
   - 在 IPv4 和 IPv6 下字段语义相同，但 word 布局不同
   - 当前文档已承认“相同语义不一定可直接复用同一 `mask_id`”，但尚未给出一套完整的“语义组合族 -> schema 实例化”规划

### 1.3.1B 为什么当前原型还不能说“已经完整支持五元组任意组合”

这里需要把“理论能力”和“当前标准目录实现”分开看：

1. **理论能力其实是够的**
   - 当前掩码表是 `32-bit word + bitmask` 模式
   - 并不只支持整 word 开/关
   - 例如 `icmpv6_type_code` 与 `tunnel_id_only` 已经在用部分 bit 掩码
   - 所以从机制上说，`仅 SPORT`、`仅 DPORT`、`SPORT + DPORT` 这类组合是可以表达的

2. **但当前标准目录还没有把这些组合系统化编号**
   - 当前原型里的 `KB_MASK_OUTER_5T` 使用的是整 word 掩码
   - `outer_port_pair` 还是按一个 32-bit word 打包
   - 这意味着“可表达”不等于“已有标准 mask_id”

3. **当前压测模型也还没有按语义子集去做系统覆盖**
   - 目前主要验证的是：
     - 2-field 核心组合
     - 3-field 核心组合
     - 全 5-tuple 核心组合
   - 还没有把 31 种语义子集做成目录化覆盖矩阵

### 1.3.1C 因此建议补出的设计项

若后续要把“五元组任意组合匹配”真正收敛成正式能力，建议至少补下面 3 项：

1. **补“语义组合族”定义，而不是只补零散 mask_id**
   - 先定义五元组字段集合的语义族：
     - 单字段族
     - 双字段族
     - 三字段族
     - 四字段族
     - 全字段族
   - 再决定哪些是“标准必备组合”，哪些是“扩展可编程组合”

2. **补“语义组合 -> schema 物理 mask”映射规则**
   - 同样都是 `SIP + DIP`
   - IPv4 和 IPv6 往往不应直接共用同一个物理 `mask_id`
   - 更合理的做法是：
     - 文档层定义“语义组合名”
     - 软件/RC 层将其映射到当前 schema 可用的物理 `mask_id`

3. **补“mask_id 空间预算”**
   - 64 个 `mask_id` 是全局共享资源
   - 若 IPv4 / IPv6 / tunnel inner / tunnel outer 都按 31 种非空子集完整铺开，槽位会非常紧张
   - 因此必须明确：
     - 哪些组合进入固定标准目录
     - 哪些组合进入扩展区
     - 哪些组合采用运行时分配/项目定制方式

### 1.3.1D 当前问题的解决方案：`mask_id = 组合族 + 字段位图`

基于上述 3 个结论，当前推荐的落地方案不再把 `mask_id` 设计成“少量手工命名组合”，而是设计成：

- 一个 `exact_all`
- 加上按“字段组合族”编码的位图型 `mask_id`

即：

- `exact_all`
- `1-field family`：覆盖 1 个字段的所有非空子集，共 `1` 个
- `2-field family`：覆盖 2 个字段的所有非空子集，共 `3` 个
- `3-field family`：覆盖 3 个字段的所有非空子集，共 `7` 个
- `4-field family`：覆盖 4 个字段的所有非空子集，共 `15` 个
- `5-field family`：覆盖 5 个字段的所有非空子集，共 `31` 个

总计：

- `1 + 1 + 3 + 7 + 15 + 31 = 58`

这意味着在 `0-63` 的硬件空间内，可以用 `58` 个活动 `mask_id` 覆盖当前原型已支持报文的所有“单域字段组合匹配项”。

### 1.3.1E 为什么这种设计能解决覆盖问题

核心点不再是“给每种报文单独发明一组 mask_id”，而是：

1. **按字段个数抽象匹配组合族**
   - IPv4 5-tuple、IPv6 5-tuple、tunnel inner 5-tuple 都归到 `5-field family`
   - IPv4 3T、IPv6 3T、ICMPv6 地址对+type/code、tunnel outer triple 都归到 `3-field family`
   - IPIP 4IP、参数化 4-word 模板归到 `4-field family`
   - ARP、MPLS 双标签归到 `2-field family`
   - 默认控制字、单 MPLS 标签归到 `1-field family`

2. **同一个 `mask_id` 只表达“位图语义”，不直接绑定物理 word 位置**
   - 例如 `5-field family` 中的 `bitmap=0x13`
   - 只表示“该组合选择了这 5 个逻辑字段中的若干个”
   - 真正的物理 mask word 由 `schema_id/key_build_id` 决定

3. **通过 schema/key_build 做掩码实体化（materialize）**
   - 同一个逻辑 `mask_id`
   - 在 `KB_IPV4_5T` 上 materialize 成外层 IPv4 对应的 word/bit mask
   - 在 `KB_IPV6_5T` 上 materialize 成 IPv6 地址展开后的 word mask
   - 在 `KB_TUNNEL_INNER_5T` 上 materialize 成 inner IPv4 5-tuple 的 word/bit mask

这样一来，`mask_id` 真正变成了“组合语义编码”，而不是“某个报文专用的固定掩码编号”。

### 1.3.1F 当前原型中的覆盖结果

当前 `tools/ovs_kb_ab_stress` 已按该方案实现：

- `1-field family`：默认控制字、单 MPLS label
- `2-field family`：ARP、MPLS 双标签
- `3-field family`：IPv4 3T、IPv6 3T、ICMPv6、tunnel outer triple
- `4-field family`：IPIP 4IP、参数化 4-word 模板
- `5-field family`：IPv4 5-tuple、IPv6 5-tuple、tunnel inner IPv4/IPv6 5-tuple
- `exact_all`：用于需要全 key 精确匹配的模板，如 tunnel 全键精确匹配

因此，从“当前已支持报文”视角看：

- 每种报文都已有对应的字段组合族
- 每个组合族内的非空子集都已有 `mask_id`
- 报文的匹配字段项已经可以由位图型 `mask_id` 完整覆盖

### 1.3.1G 当前模型的验证要求也应同步升级

既然 `mask_id` 已改成“组合族 + 位图”，验证口径也应同步升级：

1. **目录覆盖**
   - `58` 个活动 `mask_id` 必须全部可解析
   - 每个活动 `mask_id` 必须至少被一个当前支持报文引用

2. **实体化校验**
   - `mask_id + key_build_id` 必须能 materialize 成合法掩码
   - materialize 后必须在当前 `key_len` 范围内至少覆盖一个有效 bit

3. **矩阵校验**
   - 对每个 `pkt_profile -> mask_id` 组合做 hit/miss 校验
   - 对想做“全目录覆盖”的运行，`rules-per-type` 应不小于当前 pkt_profile 的 `mask_count`

### 1.3.1H 推荐的软件/硬件统一落地形式：数组结构体描述表

为了便于后续把同一套逻辑同步到 RC 下发和 RISC-V 侧 32bit 执行，推荐不要把 `mask_id` 解释逻辑写成分散的 `switch-case`，而应统一收敛成“数组结构体描述表”。

建议至少分成两张表：

1. **`mask_id` 描述表**
   - 每项描述一个活动 `mask_id`
   - 字段建议包括：
     - `mask_id`
     - `field_count`
     - `field_bitmap`
     - `name`

2. **`key_build/layout` 绑定表**
   - 每项描述某个 `key_build_id` 在某个 `field_count` 下的字段布局
   - 字段建议包括：
     - `key_build_id`
     - `field_count`
     - `layout_desc`

其中 `layout_desc` 继续细分为：

- `field_count`
- `fields[]`
- 每个字段包含：
  - `field_name`
  - `part_count`
  - `parts[]`
- 每个 `part` 包含：
  - `word_idx`
  - `bit_mask`

这样做的好处是：

- RC 软件可直接遍历描述表，把 `layout_desc.parts[]` materialize 成寄存器要写的 32bit mask word
- RISC-V 核可只读取“已经写好的 32bit mask word 数组”，执行 `(packet_key & mask) == match_value`
- 软件调试、文档、寄存器配置三者能共享同一份结构定义
- 新增报文时优先加表项，而不是扩散执行逻辑

当前 `ovs_kb_ab_stress` 原型已按这个方向调整：

- `mask_id` 使用活动目录描述表
- `key_build_id + field_count` 使用绑定表
- 每个字段的 `word_idx/bit_mask` 使用数组结构体显式表达

进一步建议软件侧统一导出一个“寄存器视图”结构，例如：

```c
struct kb_mask_reg_view {
    uint8_t valid;
    uint8_t key_len_words;
    uint16_t reserved0;
    uint32_t reg_words[16];
};
```

推荐语义：

- `valid`：该导出结果是否有效
- `key_len_words`：当前模板下有效的 32bit word 数
- `reg_words[]`：可直接写入 mask table/寄存器窗口的 32bit 掩码字

这样后续链路可以统一成：

1. RC 侧根据 `mask_id + key_build_id` 调用 materialize/export
2. 得到 `reg_words[]`
3. 逐 32bit 写入硬件 mask table
4. RISC-V 核按相同的 32bit word 顺序读取并执行比较

当前原型已补出这层导出接口与打印视图，便于后续直接对接寄存器编程。

若希望 RC 侧进一步“零拼接”下发，推荐再导出一个写序列视图，例如：

```c
struct kb_mask_reg_write {
    uint32_t addr;
    uint32_t value;
};

struct kb_mask_reg_program {
    uint8_t valid;
    uint8_t write_count;
    uint16_t reserved0;
    struct kb_mask_reg_write writes[16];
};
```

推荐语义：

- `addr = mask_table_base + mask_id * 256 + word_idx * 4`
- `value = reg_words[word_idx]`

这样 RC 侧不需要自己再计算偏移，只需：

1. 调用 export program
2. 遍历 `writes[]`
3. 按 `addr/value` 逐条写入寄存器或 mask table 窗口

RISC-V 侧仍然保持不变：

- 只读取已经落到 mask table 中的 32bit word
- 按 `(packet_key & mask_word) == match_value_word` 执行

当前原型也已补出这层“写序列视图”，便于后续直接映射到 RC 下发代码。

若控制面希望再往前一步，直接拿到“参考下发 helper”，建议将这部分单独抽象为 `mask_programmer` 类模块，并提供类似下面的接口：

```c
int program_mask_table_words(uint32_t *mask_table_words,
                             size_t mask_table_word_cap,
                             uint32_t mask_table_base,
                             uint8_t mask_id,
                             uint8_t key_build_id,
                             uint8_t key_len_words);

int program_mask_table_image(uint32_t *mask_table_words,
                             size_t mask_table_word_cap,
                             uint32_t mask_table_base,
                             uint8_t key_build_id,
                             uint8_t key_len_words,
                             uint8_t active_masks);

int export_mask_table_image_program(uint32_t mask_table_base,
                                    uint8_t key_build_id,
                                    uint8_t key_len_words,
                                    uint8_t active_masks,
                                    struct mask_table_program *out);

int mask_table_program_to_json(const struct mask_table_program *prog,
                               char *buf,
                               size_t buf_len);

int mask_table_program_from_json(const char *json,
                                 struct mask_table_program *out);
```

推荐语义：

1. 内部先调用 `export_mask_reg_program(...)`
2. 得到 `writes[]`
3. 把每个 `addr` 转换成 `mask_table_words[]` 偏移
4. 把 `value` 逐项写入

`program_mask_table_image(...)` 的推荐语义：

1. 先清零整张软件镜像
2. 遍历 `0..active_masks-1`
3. 对当前 `key_build_id` 可复用的每个 `mask_id` 调用 `program_mask_table_words(...)`
4. 得到与硬件 mask table 布局一致的整表初始化镜像

`export_mask_table_image_program(...)` 的推荐语义：

1. 遍历 `0..active_masks-1`
2. 对每个可复用 `mask_id` 调用 `export_mask_reg_program(...)`
3. 将所有单 `mask_id` 的 `writes[]` 依次拼接为一份整表初始化脚本
4. RC 可直接遍历该脚本完成整张表下发，无需再次做地址推导

JSON 推荐格式：

```json
{
  "valid": 1,
  "format_version": 1,
  "key_build_id": 2,
  "key_len_words": 5,
  "mask_table_base": "0x00000000",
  "active_masks": 58,
  "write_count": 4,
  "writes": [
    { "addr": "0x00000000", "value": "0xffffffff" },
    { "addr": "0x00000004", "value": "0xffffffff" }
  ]
}
```

推荐用途：

1. `mask_table_program_to_json(...)` 用于调试导出、RC 初始化脚本落盘、bring-up 对比
2. `mask_table_program_from_json(...)` 用于从配置文件或缓存中回读初始化脚本
3. JSON 必须带上 `format_version`、`key_build_id`、`key_len_words`、`mask_table_base`，用于导入时做模板一致性校验，而不是只回放 `addr/value`
4. JSON 中 `mask_table_base`、`addr`、`value` 使用固定宽度十六进制字符串，便于与寄存器文档和 MMIO dump 直接对照
5. 导入路径必须拒绝重复地址，尤其不能接受“同一地址多次写不同值”的脚本
6. 当前压测原型可通过 `ovs_kb_ab_stress --dump-mask-json KB_ID` 直接导出某个 `key_build_id` 的整表 JSON
7. 当前压测原型可通过 `ovs_kb_ab_stress --load-mask-json FILE` 从 JSON 文件回读初始化脚本，并基于 JSON 元数据重建期望表后做强一致性校验

推荐校验流程：

1. 解析 JSON 元数据与 `writes[]`
2. 校验 `format_version` 是否受支持
3. 校验 `key_build_id -> key_len_words` 是否与当前描述表一致
4. 按 `mask_table_base/key_build_id/key_len_words/active_masks` 重新生成期望整表脚本
5. 校验导入 JSON 与重建脚本逐项一致
6. 仅在上述检查全部通过后，才允许把 `writes[]` 回放到软件镜像或 RC 初始化路径

CLI 使用约束：

1. `--dump-mask-json` 与 `--load-mask-json` 属于独立工具模式，应与压测参数分离使用
2. `--help` 应返回成功退出码，便于自动化脚本探测能力

这样 RC 侧可以按两种方式复用同一套逻辑：

- 若直接操作寄存器/MMIO：遍历 `writes[]` 按地址写
- 若先在软件缓存区/共享内存中拼好 mask table：直接调用 `mask_programmer` 中的 `program_mask_table_words(...)`
- 若需要 RC 初始化整张表：直接调用 `mask_programmer` 中的 `program_mask_table_image(...)`
- 若需要 RC 直接拿初始化脚本：调用 `mask_programmer` 中的 `export_mask_table_image_program(...)`
- 若需要脚本落盘或跨进程传递：调用 `mask_programmer` 中的 `mask_table_program_to_json(...)` / `mask_table_program_from_json(...)`
- 软件分层建议：
  - `mask_helper` 负责 `mask_id` 语义、组合解码、模板兼容性检查、materialize
  - `mask_programmer` 负责 `reg_view`、`reg_program`、`program_mask_table_words(...)`、`program_mask_table_image(...)`、`export_mask_table_image_program(...)`、JSON 编解码

这会让“文档 -> RC -> 硬件寄存器 -> RISC-V 执行”的链路完全对齐到同一份描述表和同一套导出逻辑。

### 1.3.2 当前原型实现说明

当前 `tools/ovs_kb_ab_stress` 压测原型已将上述 `0-15` 号组合编码为软件侧标准目录，并在 `pkt_profile -> mask_ids[]` 中按报文类型选择可复用组合，用于验证：

- 同一 `mask_id` 在不同报文组合中的复用语义是否稳定
- 不同 `mask_id` 是否真正表达了不同字段匹配粒度
- 扩展新报文时，是否可以优先通过复用既有组合完成适配

### 1.3.3 标准组合到 key word 的正式映射

下表给出标准组合与代表性 key 模板中的 word 位置映射。这里的 word 位置以当前统一 key 模板定义为准，软件原型与文档应保持一致。

| mask_id | 组合名 | 代表性模板 | 有效 word 位置 | 字段语义 |
|-----|-----|-----|-----|-----|
| 0 | `exact_all` | 全部模板 | `0..key_len-1` | 当前 schema 的全部有效字段 |
| 1 | `ctrl_word_only` | `KB_DEFAULT` | `0` | `ctrl_word` |
| 2 | `outer_l3_addr_pair` | `KB_IPV4_3T/5T` | `0,1` | `outer_sip`, `outer_dip` |
| 3 | `outer_l3_addr_proto` | `KB_IPV4_3T` | `0,1,2` | `outer_sip`, `outer_dip`, `outer_proto` |
| 4 | `outer_5tuple` | `KB_IPV4_5T` | `0,1,2,3` | `outer_sip`, `outer_dip`, `outer_proto`, `outer_port_pair` |
| 5 | `ipv6_addr_pair` | `KB_IPV6_3T/5T` | `0..7` | `outer_sip[0..3]`, `outer_dip[0..3]` |
| 6 | `ipv6_addr_proto` | `KB_IPV6_3T` | `0..8` | `outer_sip[0..3]`, `outer_dip[0..3]`, `outer_proto` |
| 7 | `ipv6_5tuple` | `KB_IPV6_5T` | `0..9` | IPv6 地址对 + `outer_proto` + `outer_port_pair` |
| 8 | `tunnel_outer_triple` | `KB_TUNNEL_INNER_5T/6_5T` | `0,1,2` | `outer_sip`, `outer_dip`, `tunnel_id` |
| 9 | `tunnel_inner_v4_5tuple` | `KB_TUNNEL_INNER_5T` | `3,4,5,6` | `inner_sip`, `inner_dip`, `inner_proto`, `inner_port_pair` |
| 10 | `tunnel_inner_v6_5tuple` | `KB_TUNNEL_INNER6_5T` | `3..12` | `inner_sip[0..3]`, `inner_dip[0..3]`, `inner_proto`, `inner_port_pair` |
| 11 | `ipip_4ip_pair` | `KB_IPIP_4IP` | `0,1,2,3` | `outer_sip`, `outer_dip`, `inner_sip`, `inner_dip` |
| 12 | `mpls_1label` | `KB_MPLS_1L` | `0` | `mpls_label0` |
| 13 | `mpls_2label` | `KB_MPLS_2L` | `0,1` | `mpls_label0`, `mpls_label1` |
| 14 | `icmpv6_type_code` | `KB_ICMPV6` | `8` | `icmpv6_type_code` |
| 15 | `tunnel_id_only` | `KB_TUNNEL_INNER_5T/6_5T` | `2` | `tunnel_id` / `VNI` / `TEID` |

### 1.3.4 标准组合与适用 schema 分组

从架构角度，推荐按以下方式理解组合与 schema 的关系：

- `0` 为全量精确匹配保底组合，理论上对所有 schema 有效
- `1` 用于控制类/异常类 schema（如默认控制字模板）
- `2-4` 面向外层 IPv4 / 参数化 4-word / ARP 等“短 key”组合
- `5-7` 面向 IPv6 非隧道组合
- `8-10,15` 面向 tunnel outer/inner 分层组合
- `11` 面向 IP-in-IP
- `12-13` 面向 MPLS
- `14` 面向 ICMPv6 的 type/code 精细匹配

### 1.3.5 当前测试模型的覆盖矩阵要求

当前 `ovs_kb_ab_stress` 原型在启动前应完成两类目录校验：

1. **目录覆盖校验**
   - 每个已定义的 `mask_id` 必须至少被一个 `pkt_profile` 引用
   - 每个 `pkt_profile -> mask_id` 组合必须通过 `key_build` 兼容性检查
   - 每个组合在对应 `key_len` 内必须至少覆盖一个有效 word

2. **矩阵自检**
   - 对每个 `pkt_profile -> mask_id` 组合至少做一组 hit/miss 验证
   - hit 样本必须命中
   - miss 样本必须 miss

该要求的目的，是把“标准组合目录”从静态文档约束推进为“文档 + 软件原型双重可验证约束”。

### 1.3.6 新增报文接入时的 mask_id 复用流程

新增报文或新增 `schema_id/key_build_id` 时，建议严格按下面流程处理：

1. **先标准化布局**
   - 先定义该报文的 `schema_id`
   - 再定义对应 `key_build_id`
   - 明确 packet_key 的 word 布局

2. **再检查是否能复用既有组合**
   - 对照本节的标准目录与 word 映射矩阵
   - 判断目标字段组合是否已被既有 `mask_id` 覆盖
   - 判断这些字段在新模板中的 word 位置是否与既有组合语义兼容

3. **最后才决定是否新增 mask_id**
   - 若已有组合能表达目标语义，则直接复用
   - 若已有组合无法表达，才新增新的 `mask_id`

#### 1.3.6.1 以 `IPv4_TCP` 为例的复用演练

下面用当前原型中的 `IPv4_TCP` 说明“先对齐布局，再复用 `mask_id` 组合”的完整过程。

1. **确定报文目标语义**
   - 报文类型：外层 IPv4 + TCP
   - 希望支持的匹配组合：
     - `SIP + DIP`
     - `SIP + DIP + Proto`
     - `SIP + DIP + Proto + Sport + Dport`

2. **先标准化 packet_key 布局**
   - 在当前原型中，该报文对应 `pkt_support_id=1`
   - `schema_id=0x1001`
   - `key_build_id=KB_IPV4_5T`
   - word 布局为：
     - `word0 = outer_sip`
     - `word1 = outer_dip`
     - `word2 = outer_proto`
     - `word3 = outer_port_pair`

3. **对照标准目录复用已有组合**
   - 若只匹配 `SIP + DIP`，可直接复用 `mask_id=2 (outer_l3_addr_pair)`
   - 若要匹配完整 5-tuple，可直接复用 `mask_id=4 (outer_5tuple)`
   - 若要做“全 word 精确匹配”压测或兜底规则，可复用 `mask_id=0 (exact_all)`

4. **为什么当前原型没有给它挂 `mask_id=3`**
   - `mask_id=3 (outer_l3_addr_proto)` 当前只允许复用于 `KB_IPV4_3T`
   - 它表达的是“3-word 的外层 IPv4 L3+Proto 组合”
   - `IPv4_TCP` 当前采用的是 `KB_IPV4_5T` 模板，核心目标是演示：
     - 同一报文可以同时复用“更粗粒度”的 `SIP+DIP`
     - 以及“更细粒度”的 `5-tuple`
   - 若后续需要在 `KB_IPV4_5T` 上也稳定支持 `SIP + DIP + Proto`，可以有两种做法：
     - 允许 `mask_id=3` 复用于 `KB_IPV4_5T`
     - 或新增一个面向 `KB_IPV4_5T` 的等价标准组合

5. **这正是后续扩展的模板**
   - 新增报文时，优先让 `packet_key` 的 word 语义向已有模板靠拢
   - 一旦 word 语义兼容，就优先复用现有 `mask_id`
   - 只有在“字段组合表达不了”或“word 语义不兼容”时，才新增 `mask_id`

当前 `ovs_kb_ab_stress` 运行期输出中的 `pkt_catalog` 已可直接看到这个示例：

- `pkt=1(ipv4_tcp_5tuple) schema=0x1001 template=ipv4_5t`
- `masks=exact_all,outer_l3_addr_pair,outer_5tuple`

这意味着：`IPv4_TCP` 在当前测试模型里已经按照“标准布局 + 复用组合目录”的方式接入，而不是为它单独定义一套私有 mask 语义。

### 1.3.7 软件检查点（当前原型）

`tools/ovs_kb_ab_stress` 当前应至少检查以下事项：

- 同一 `pkt_profile` 中 `mask_ids[]` 不允许重复
- 每个 `mask_id` 都必须有合法的 `mask_meta`
- 每个 `mask_id` 必须与当前 `key_build_id` 兼容
- 每个 `mask_id` 在当前 `key_len` 范围内必须至少覆盖一个有效 word
- `mask_catalog` 必须能输出：
  - 可复用的模板列表
  - 每个模板下的 word 级映射

### 1.3.8 运行期展示建议

为了便于后续扩展排查，推荐运行期目录输出不要只显示单一“代表 word”，而应按可复用模板分组展示：

- `templates=...`：说明一个 `mask_id` 当前可以复用到哪些 key 模板
- `map[template]=...`：说明该模板下实际被掩码的 word 位置与字段语义

这样在接入新报文时，可以快速判断：

- 是不是可以直接复用旧 `mask_id`
- 还是因为字段布局不同，需要新增目录项

---

## 2. 掩码表的内存布局与结构（32-bit 粒度）✅

### 2.1 掩码表位置与大小

```
8M 内存布局（32bit 粒度设计）：

mem_base (0x0)
  ├─ [0 - 0x4000)                 MASK_TABLE         ← 32bit 粒度
  │   大小：16 KB (64 × 256B)
  │   说明：支持 64 套掩码（mask_id 0-63）
  │          每套 256B = 64 个 32bit 字段
  │
  ├─ [0x4000 - 0x44000)           L1 一级表
  │   大小：256 KB
  │
  ├─ [0x44000 - 0x244000)         L2 Hash 表
  │   大小：2 MB
  │
  └─ [0x244000 - 0x800000)        L3 规则区
      大小：~5.75 MB
```

**掩码表参数**（32bit 粒度）：
- **起始地址**：mem_base + 0x0
- **表大小**：16 KB（支持 64 套独立掩码）✅ **vs 旧 3.5KB，现 16KB**
- **掩码数量**：64 个（mask_id 0-63）
- **单套掩码大小**：256 B（= 64 个 32bit 字段）
- **掩码粒度**：**32bit（4B）为最小单位** ✅ **对齐 RISC-V**
- **寻址公式**：`mask_addr = mem_base + mask_id × 256`

**关键设计**：
- 掩码按 **32bit（4B）为基本单元**组织，与 RISC-V 32bit 操作宽度完美对齐
- 64 个 32bit 字段 = 256B，可覆盖最长 256B 的 packet_key
- **字段级灵活性**：每个 32bit 字段独立配置，支持任意组合（0xFFFFFFFF 精确、0x00000000 通配）
- **同一 pkt_type 的不同规则可以用不同 mask_id**，实现灵活的字段匹配组合
- **无须拆分操作**：RISC-V 一次 32bit AND 完成，性能最优

### 2.2 单套掩码格式（256B，32-bit 粒度）

每个 mask_id 配置一个 256B 的掩码项，以 **32-bit 为粒度**支持灵活的字段组合（对齐 RISC-V 操作）：

```
掩码项结构（按 mask_id 索引，32-bit 粒度，对齐RISC-V）：

地址：mask_addr = mem_base + (mask_id × 256)  ← 步长 256B

[0:3]       mask_field_0       - 字段 0 的掩码（4B = 32bit）【基本单位 ✅ RISC-V 原生】
[4:7]       mask_field_1       - 字段 1 的掩码（4B）
[8:11]      mask_field_2       - 字段 2 的掩码（4B）
...
[252:255]   mask_field_63      - 字段 63 的掩码（4B）
            // 支持最多 64 个 32bit 字段 = 256B

对齐：每个字段掩码 4B，方便 RISC-V 以 32-bit 为单位读取与应用
特性：单条 RISC-V 指令可完成 32-bit AND，无需拆分
```

**32-bit 掩码含义**：

```
mask_field[i] 在匹配中的语义：

  0xFFFFFFFF  →  该 32bit 字段必须精确匹配（对应的 bit 位全部参与比对）
  0x00000000  →  该 32bit 字段被通配（无论报文值如何，都不影响匹配）
  0xXXXXXXXX  →  混合：仅 bit 位为 1 的部分参与精确匹配，为 0 的部分通配

例：mask_field[1] = 0xFFFF0000
    ↑ 高 16bit (0xFFFF) 必须精确，低 16bit (0x0000) 通配
```

**字段级灵活性示例**（32-bit 单位）：

```
IPv4+TCP 报文，32-bit 字段布局示例：
  field[0]:   源 IP (32bit)
  field[1]:   目的 IP (32bit)
  field[2]:   协议号[7:0] + 源端口[15:0] + 保留[7:0] (32bit)
  field[3]:   目的端口[15:0] + VLAN[15:0] (32bit)
  ...

场景1：只匹配 SIP，不匹配 DIP、端口（mask_id=5）：
  mask_field[0]:  0xFFFFFFFF   // SIP 精确
  mask_field[1]:  0x00000000   // DIP 通配 ← 关键！
  mask_field[2]:  0xFF000000   // 仅协议号[7:0]精确，端口通配
  mask_field[3]:  0x00000000   // 端口+VLAN都通配
  mask_field[4+]: 0x00000000   // 其他字段都通配

场景2：匹配 SIP + SPORT，不匹配 DIP 和 DPORT（mask_id=14）：
  mask_field[0]:  0xFFFFFFFF   // SIP 精确
  mask_field[1]:  0x00000000   // DIP 通配
  mask_field[2]:  0xFF00FFFF   // 协议[7:0]精确 + 源端口[15:0]精确
  mask_field[3]:  0x0000FFFF   // 目的端口通配 + VLAN可选
  mask_field[4+]: 0x00000000   // 其他字段都通配

这样，同一 pkt_type (IPv4+TCP) 的不同规则：
  - rule_a use mask_id=5   →  只受约束于 SIP
  - rule_b use mask_id=14  →  只受约束于 SIP + SPORT
  - rule_c use mask_id=0   →  受约束于全部字段（精确）
  - 灵活组合，无需多个 pkt_support_id
```

### 2.3 掩码定义示例（32-bit 粒度）

**例 1：IPv4+TCP 全精确匹配（mask_id=0，默认）**
```
mask_addr = mem_base + (0 × 256) = mem_base + 0

pkt_key 字段布局（以 32-bit 为单位）：
  field[0]:   SIP [31:0]
  field[1]:   DIP [31:0]
  field[2]:   PROTO[7:0] + SPORT[15:0] + 保留[7:0] (32bit)
  field[3]:   DPORT[15:0] + VLAN[15:0] (32bit)
  field[4+]:  扩展字段或保留

mask 配置（32-bit 粒度，对齐 RISC-V）：
  mask_field[0]:  0xFFFFFFFF   // SIP，精确 ✅
  mask_field[1]:  0xFFFFFFFF   // DIP，精确 ✅
  mask_field[2]:  0xFFFFFFFF   // 协议号和 SPORT，精确 ✅
  mask_field[3]:  0xFFFFFFFF   // DPORT 和 VLAN，精确 ✅
  mask_field[4-63]: 0x00000000 // 未使用字段，全通配

RISC-V 硬件应用掩码（单条 AND 指令）：
  word[0] = packet_key[0] & 0xFFFFFFFF  // SIP
  word[1] = packet_key[1] & 0xFFFFFFFF  // DIP
  word[2] = packet_key[2] & 0xFFFFFFFF  // PROTO + SPORT
  word[3] = packet_key[3] & 0xFFFFFFFF  // DPORT + VLAN
  (后续与规则 match_value 比对)
```

**例 2：IPv4+TCP 只匹配 SIP（mask_id=5）**
```
mask_addr = mem_base + (5 × 256) = mem_base + 1280

mask 配置（32-bit 粒度，灵活组合）：
  mask_field[0]:  0xFFFFFFFF   // SIP，精确 ✅
  mask_field[1]:  0x00000000   // DIP，通配 ← 不关心 DIP
  mask_field[2]:  0x00000000   // 协议号和 SPORT，通配
  mask_field[3]:  0x00000000   // DPORT 和 VLAN，通配
  mask_field[4-63]: 0x00000000 // 其他，通配

RISC-V 硬件应用掩码：
  word[0] = packet_key[0] & 0xFFFFFFFF  // SIP 精确
  word[1] = packet_key[1] & 0x00000000 = 0  // DIP 通配
  word[2] = packet_key[2] & 0x00000000 = 0  // 协议&端口通配
  word[3] = packet_key[3] & 0x00000000 = 0  // 端口&VLAN通配

使用效果：
  两条规则只受 SIP 约束，可灵活分配
  rule_a: SIP=10.0.0.1  → 无论 DIP/端口如何，仅受 SIP 约束
  rule_b: SIP=10.0.0.2  → 同理
```

**例 3：IPv4+TCP 匹配 SIP + SPORT（mask_id=14）**
```
mask_addr = mem_base + (14 × 256) = mem_base + 3584

mask 配置（混合 L3+L4）：
  mask_field[0]:  0xFFFFFFFF   // SIP，精确
  mask_field[1]:  0x00000000   // DIP，通配
  mask_field[2]:  0x0000FFFF   // PROTO[7:0]=通配，SPORT[15:0]=精确 ← 关键
  mask_field[3]:  0x00000000   // DPORT+VLAN，通配
  mask_field[4-63]: 0x00000000 // 其他，通配

RISC-V 硬件应用掩码：
  word[0] = packet_key[0] & 0xFFFFFFFF   // SIP 精确
  word[1] = packet_key[1] & 0x00000000 = 0  // DIP 通配
  word[2] = packet_key[2] & 0x0000FFFF   // SPORT 低 16bit 精确，高 16 (PROTO) 通配
  word[3] = packet_key[3] & 0x00000000 = 0  // DPORT 通配

使用效果：
  rule_c: SIP=10.0.0.1, SPORT=10000  → 仅受 SIP + SPORT 约束
  rule_d: SIP=10.0.0.1, SPORT=20000  → 同 SIP，不同 SPORT
  无论 DIP/DPORT 如何，都不影响匹配（这正是 mask_id 的力量）
```

**例 4：VXLAN 内外层组合（mask_id=7-8，外层专用）**
```
mask_addr = mem_base + (7 × 256) = mem_base + 1792

pkt_key 扩展布局（外层+内层）：
  field[0]:   外层 SIP [31:0]
  field[1]:   外层 DIP [31:0]
  field[2]:   VNI[23:0] + 外层 PROTO[7:0] (32bit)
  field[3-4]: 内层 SIP/DIP (32bit)
  ...

mask 配置（仅外层，mask_id=7）：
  mask_field[0]:  0xFFFFFFFF   // 外层 SIP，精确（隧道端点）
  mask_field[1]:  0xFFFFFFFF   // 外层 DIP，精确（隧道端点）
  mask_field[2]:  0xFFFFFFFF   // VNI+PROTO，精确（租户+协议）
  mask_field[3-63]: 0x00000000 // 内层字段通配，忽略租户内部字段

使用效果：
  outer_tunnel_rule: 外层 SIP=192.168.1.1, 外层 DIP=192.168.1.2, VNI=1000
  → 无论内层 SIP/DIP 如何，都按外层隧道策略转发
```

**掩码含义**（32-bit 粒度）：
- `0xFFFFFFFF`：该 32-bit 字段必须精确匹配
- `0x00000000`：该 32-bit 字段被通配（不参与匹配）
- `0xFFFF0000`：高 16-bit 精确，低 16-bit 通配
- `0xFF00FF00`：混合精确与通配，灵活控制

---

## 3. 掩码应用与匹配流程

### 3.1 整体流程图

```
┌──────────────────────────────────────┐
│  L1 输出 schema_id，L2 获得规则地址   │
└────────────┬─────────────────────────┘
             │
             ↓
┌──────────────────────────────────────┐
│  L3 读规则条（目标硬件：size-class） │
│  提取 rule.mask_id [25:20] 【关键】  │
│  提取 rule.match_value、key_len       │
└────────────┬─────────────────────────┘
             │
             ↓
┌──────────────────────────────────────┐
│  查询掩码表（按 mask_id 索引）       │
│  mask_addr = mask_table_base +       │
│              (mask_id × 256)         │
│  【32bit 粒度读掩码，支持 64 套】    │
└────────────┬─────────────────────────┘
             │
             ↓
┌──────────────────────────────────────┐
│  逐 32bit 字段应用掩码               │
│  full_key[i] = packet_key[i]        │
│               & mask_word[i] (32bit) │
│  【按 32bit 为单位进行 AND 运算】    │
└────────────┬─────────────────────────┘
             │
             ↓
┌──────────────────────────────────────┐
│  比对掩码后的 key 与规则 value       │
│  多字段比对（支持灵活组合）         │
│  IF full_key == rule.match_value     │
│    规则匹配 ✓                        │
│  ELSE 继续下一条规则或 miss          │
└──────────────────────────────────────┘
```

**关键点**（当前 32bit 粒度主口径）：
- 掩码以 **32bit 字段粒度**（4B）组织，直接对齐 RISC-V 操作宽度
- 支持整 word 精确、整 word 通配，以及 word 内混合 bit mask
- 同一 pkt_type 的不同规则可配置不同 mask_id，表达不同字段组合

### 3.2 掩码应用公式（32-bit 粒度）

**精确定义**（32-bit 单位，对齐 RISC-V）：

```
对每个 32-bit 字段 i (i = 0..63)：

full_key_field[i] = packet_key_field[i] & mask_field[i]
                    (4B AND 运算，单条 RISC-V 指令) ✅

然后比对规则：
  matched = True
  FOR each 32-bit field i in rule_key_fields:
    IF full_key[i] != rule.match_value[i]:
      matched = False
      break  // 提前退出，不需继续
  
  IF matched:
    规则匹配成功 ✓
  ELSE:
    尝试下一条规则或返回 miss
```

**字段组合示例**（IPv4+TCP，32bit 粒度）：

```
packet_key 布局（32bit 为单位）：
  word[0]: SIP
  word[1]: DIP
  word[2]: PROTO | SPORT | DPORT
  word[3-63]: 扩展字段或预留

示例匹配场景 1：只匹配 SIP + PROTO
  rule_value = {
    word[0] = SIP_value
    word[1] = 0x00000000
    word[2] = PROTO_value << 24
    ...
  }

  mask 配置：
    mask_word[0] = 0xFFFFFFFF  ← SIP 参与
    mask_word[1] = 0x00000000  ← DIP 不参与
    mask_word[2] = 0xFF000000  ← 仅 PROTO 参与
    mask_word[3-63] = 0x00000000

匹配过程：
  full_key[0] = packet[0] & 0xFFFFFFFF = packet_sip
  full_key[1] = packet[1] & 0x00000000 = 0
  full_key[2] = packet[2] & 0xFF000000 = packet_proto << 24

  IF (full_key[0] == rule[0] AND full_key[2] == rule[2]):
    匹配成功 ✓
```

### 3.3 硬件实现方案（RISC-V 伪代码，32-bit 粒度）

```python
def apply_mask_and_match_32bit(packet_key, rule, rule_mask_id):
    """
    输入：packet_key (L1/L2 提取，可变长 up to 256B)
         rule (L3 读出，80B)
         rule_mask_id (从 rule[25:20] 提取)
    输出：matched (bool)
    """
    
    # 第1步：从规则提取 mask_id
    mask_id = rule.mask_id  # rule[25:20]，6bit，0-63
    
    # 第2步：查询掩码表（按 mask_id × 256）✅ 32-bit 粒度
    mask_addr = mem_base + (mask_id * 256)  # 32-bit 粒度，步长 256B
    mask_fields = read_memory(mask_addr, 256)  # 读 256B 掩码（64 个 32-bit）
    
    # 第3步：提取规则信息
    rule_key_len = rule.key_len_bytes  # 规则的 key 长（字节数，可变）
    rule_match_value = rule.match_value  # 规则的 match_value（可变长）
    
    # 第4步：逐 32-bit 字段应用掩码与比对（对齐 RISC-V）✅
    matched = True
    field_count = rule_key_len // 4  # 32-bit 字段数 = 字节数 / 4
    
    for field_idx in range(field_count):
        # 提取 32-bit 字段
        pkt_field = packet_key[field_idx * 4 : (field_idx + 1) * 4]  # 4B
        mask_field = mask_fields[field_idx * 4 : (field_idx + 1) * 4]  # 4B，32-bit
        rule_field = rule_match_value[field_idx * 4 : (field_idx + 1) * 4]  # 4B
        
        # 应用 32-bit 掩码（单条 RISC-V AND 指令）✅
        full_key_field = pkt_field & mask_field  # 原生 32-bit AND，高效！
        
        # 比对该字段
        if full_key_field != rule_field:
            matched = False
            break  # 任何字段不匹配，立即返回（支持流水线）
    
    return matched
```

**RISC-V 性能特性**：
- 每个字段一条 AND 指令，无拆分开销 ✅
- 支持 32-bit 数据总线，无字节跨境问题 ✅
- 可用流水线并行处理多个字段 ✅
- 早期退出（字段不匹配立即返回）降低延迟 ✅

### 3.4 掩码应用的时序关键路径（32-bit 粒度，对齐 RISC-V）

```
时间线：

T0：L1 输出 schema_id → pkt_support_id
T1：L2 Probe + 读 L2 Slot → entry_index + region_id
T2：L3 地址计算 → rule_addr = region_base[region_id] + entry_index × entry_size
T3：L3 读规则条 (rule[0:79]) → 获得 rule.mask_id[25:20] 【提取 mask_id】
               → rule.match_value、rule.key_len
T4：并行操作
    - 查掩码表：mask_addr = mem_base + (mask_id × 256)  ✅ 低 8-bit 寻址
    - 获得 packet_key（已在较早步骤提取）
T5：逐 32-bit 字段读掩码 & AND 运算（对齐 RISC-V 32-bit 宽度）✅
    - 每字段一条 AND 指令，无拆分开销
    - 可用流水线并行处理多个 32-bit 字段
    - 例：每周期处理 1-2 个 32-bit 字段（取决于 RISC-V 发射宽度）
T6：字段比对（逐字段或并行）
    - 如任意字段不匹配，立即返回 False（提前退出）✅
T7：输出最终匹配结果

总延迟：6-8 个周期（包括内存访问、32-bit AND、比对，无拆分）
优化：32-bit 对齐消除拆分开销，相比 16-bit 粒度延迟进一步降低
```

---

## 4. 掩码设计原则与最佳实践

### 4.1 掩码设计的常见模式（32bit 粒度）

| 模式 | 掩码值 | 用途 | 应用例子 |
|-----|--------|------|---------|
| **精确匹配** | 0xFFFFFFFF | 32bit 字段必须完全相同 | SIP、DIP、完整控制字 |
| **通配** | 0x00000000 | 32bit 字段被忽略，不参与比对 | 不关心的地址或端口段 |
| **高 8bit 精确** | 0xFF000000 | 仅高 8bit 参与匹配，低 24bit 通配 | 协议号位于 word 高字节 |
| **低 16bit 精确** | 0x0000FFFF | 仅低 16bit 参与匹配 | 端口位于低 16bit 的组合字 |
| **混合 bit 控制** | 0xFF00FF00 | 同一 word 内选择性参与 | 复合控制字字段 |

**32-bit 粒度设计的灵活性示例**：

```
报文：IPv4+TCP，pkt_key_len = 12B (3 × 32-bit)

【设计对比：不同掩码组合】
SIP + DIP + PROTO + SPORT + DPORT 的内存布局（举例）：
  field[0] (SIP):           4B = 0xAABBCCDD     (32-bit)
  field[1] (DIP):           4B = 0x11223344     (32-bit)
  field[2] (PROTO+SPORT+...): 4B = 0x06AB0000   (PROTO=06, SPORT=AB00)
  field[5] (reserved):      4B, mask=0x00000000
  field[6] (reserved):      4B, mask=0x00000000
  ≈ 7 个 32bit 字段

【当前 32bit 粒度设计】
  word[0] (SIP):              4B, mask=0xFFFFFFFF
  word[1] (DIP):              4B, mask=0x00000000
  word[2] (PROTO+SPORT+...):  4B, mask=0xFF000000
  word[3+] (reserved):        多个 0x00000000

【灵活性】
  示例场景：只匹配 SIP + PROTO，只需设置：
    mask[0] = 0xFFFFFFFF   (SIP)
    mask[1] = 0x00000000   (DIP 被掩掉)
    mask[2] = 0xFF000000   (PROTO)

  不需要改 pkt_support_id，只需选择不同 mask_id 组合
```

### 4.2 掩码冻结约束（32-bit 粒度）✅

🔴 **MUST 1**：**掩码表支持 64 套独立配置（mask_id 0-63），每套支持 64 个 32-bit 字段**
- 每个 mask_id 是一套**完全独立的掩码配置**，与 pkt_support_id 解耦
- **同一 pkt_type 的不同规则可以使用不同的 mask_id**（核心灵活性）
- **不强制 per-pkt_type 单套掩码**，避免无谓约束
- **原因**：16KB 掩码表（64 × 256B），足以支持多套独立配置✅ 对齐 RISC-V
- **应用场景**：
  - rule_a：只关心 `sip + proto`
  - rule_b：只关心 `dip + dport`
  - rule_c：关心 `sip + dip + proto`
  - 无需创建多个 pkt_support_id，全部用同一 pkt_id 但不同 mask_id 区分

🔴 **MUST 2**：**掩码粒度为 32-bit（4B），对齐 RISC-V 操作宽度**✅
- 每个字段掩码恰好 32-bit（0xFFFFFFFF 或 0x00000000 或混合）
- 单条 RISC-V AND 指令完成字段掩码应用，无拆分开销✅ 
- 支持 32-bit 内部的灰阶控制（如 0xFFFF0000、0xFF000000、0xFF00FF00）
- 不支持更细粒度（bit 级掩码会增加硬件复杂度），但 32 个单独可控的子域已足够

🔴 **MUST 3**：**每个 mask_id 的掩码字段数量 ≤ 64（32-bit 单位 = 256B 字节限制）**✅
- 若某规则的 packet_key 长度 > 256B，需要分割规则
- 建议：大多数实际报文不超过 256B，充足✅ 
- 对标 Barefoot Tofino（256B packet container）

🔴 **MUST 4**：**mask_id 由 L3 规则在装载时指定，运行时不可更改**
- 规则条固定分配 6bit 给 mask_id（rule[25:20]）
- 硬件根据 rule.mask_id 自动查表，无动态决策
- 修改 mask_id 需要重新装载规则（不支持热更新 mask_id 字段）

🔴 **MUST 5**：**修改掩码表条目后，立即影响所有使用该 mask_id 的规则**
- mask_id 共享不存在"隔离"，修改某个 mask_id 会影响所有引用该 mask_id 的规则
- 建议：掩码通常在系统初始化时配置，性能关键路径中避免修改
- 如需在线修改：必须暂停受影响的规则，或实现掩码版本控制

🟡 **SHOULD 1**：**同一 pkt_type 的规则建议使用相同或少数 mask_id**
- 虽然支持任意组合，但过多 mask_id 会增加管理复杂度
- 建议：优先收敛到 3-5 种常见组合，例如 `exact_all`、地址对、三字段、完整五元组
- 例：IPv4+TCP 通常只需要少量高频组合，而不是为每种细分语义单独分配专用编号

🟡 **SHOULD 2**：**掩码设计要与报文字段语义对齐**
- SIP/DIP：通常 0xFFFF（精确）或 0x0000（通配）
- 协议号：通常 0xFF00（仅协议，忽略保留位）
- 端口：按需 0xFFFF（精确）、0xFF00（端口前 8bit）等
- 不建议：0x5555（奇偶位混合，违反语义）

🟡 **SHOULD 3**：**避免"掩码过度宽松"导致的误匹配**
- 若太多 32bit 字段被掩为 0x00000000（全通配），易导致多条规则同时匹配
- 建议：至少保证 key 的 20% 以上参与精确匹配（0xFFFF）
- 使用 next_fd_ptr 链表优先级来处理多匹配情况

### 4.3 掩码冲突检测

**场景**：两条规则在应用同一掩码后产生冲突

**例子**：
```
schema_id = 0x1001 (IPv4+TCP)
mask_field_1 (dip mask) = 0xFFFFFF00  // 仅前 3 字节精确

rule1: match_dip = 10.0.0.0,  action=forward_port_1
rule2: match_dip = 10.0.0.128, action=forward_port_2

问题：
  报文 dip=10.0.0.50
  full_key (rule1): 10.0.0.0 (dip & 0xFFFFFF00)
  full_key (rule2): 10.0.0.0 (dip & 0xFFFFFF00)
  ↑ 两条规则都匹配！需要优先级
```

**解决**：
- FIFO 优先级：同桶内，首个匹配的规则生效（见 next_fd_ptr 链）
- 不推荐：修改掩码（会影响其他规则）

---

## 5. 掩码 ID 完整定义表（32-bit 粒度，支持 35 个 pkt_type）✅

**数据出处**：MASK_CAPACITY_ANALYSIS.md（基于 35 个 pkt_type 字段组合分析）

**设计哲学**：
- **单字段掩码**（mask_id 5-6, 22-25）：强大的细粒度控制（源/目的/端口/协议/VLAN）
- **双字段掩码**（mask_id 14-21）：覆盖 L3+L4 混合场景的 8 种主要组合
- **多字段掩码**（mask_id 0-4, 7-13）：完整或主要字段（全精确、L2+L3、5-tuple、隧道、ECMP）
- **扩展预留**（mask_id 26-63）：38 个名额用于厂商定制和特殊场景

**覆盖率**：核心 26 个掩码 > 98% 的真实网络规则场景 ✅

### 5.1 掩码 ID 分配表（推荐配置）

| mask_id | 掩码名称 | 适用场景 | 适用 pkt_type | 32bit 块配置 | 字段复用性 | 说明 |
|---------|---------|---------|-------------|---------|---------|------|
| **0** | 全精确匹配 | 所有 | 1-35（所有） | 全 0xFFFFFFFF | 跨pkt_type | 默认掩码，完全精确匹配，覆盖所有规则 |
| **1** | L2+L3(L4通配) | 地址转发 | 1-4, 6-8, 11-32, 35 | dmac/smac/sip/dip=0xFF; sport/dport=0x00 | 跨pkt_type | 忽略L4端口的地址转发 |
| **2** | IPv4 仅5-tuple | 5元组精确 | 1, 2, 11内层IPv4 | sip/dip/proto/sport/dport=0xFF | IPv4专化 | 不含MAC和VLAN |
| **3** | IPv6 仅5-tuple | 5元组精确 | 3, 4, 11内层IPv6 | sip(4)/dip(4)/next_hdr/sport/dport=0xFF | IPv6专化 | 不含MAC，IPv6地址用4个32bit块 |
| **4** | L4 端口精确 | 端口策略 | 1, 3 | sport/dport/proto=0xFF; 地址=0x00 | TCP/UDP | 仅L4端口+协议，忽略地址 |
| **5** | 仅源IP(SIP) | 源黑名单 | 1-8, 11-35（几乎所有） | sip=0xFF; 其他=0x00 | 通用源过滤 | 关键：支持所有pkt_type |
| **6** | 仅目的IP(DIP) | 目的白名单 | 1-8, 11-35（几乎所有） | dip=0xFF; 其他=0x00 | 通用目标过滤 | 关键：支持所有pkt_type |
| **7** | 外层(隧道) | 隧道分类 | 11-32（隧道） | outer_layer=0xFF; inner=0x00 | 隧道专用 | 仅关注外层(VXLAN/GRE) |
| **8** | 外层+VNI | 隧道+VNI | 11-32（隧道） | outer_layer=0xFF, vni=0xFF | 隧道专用 | VXLAN 特化：外层+租户ID |
| **9** | MPLS 标签 | 标签转发 | 33, 34（MPLS） | label/exp/S=0xFF; 保留=0x00 | MPLS专用 | MPLS标签匹配 |
| **10** | IPv6 Flow Label | Flow标签策略 | 3, 4（IPv6） | flow_label/traffic_class=0xFF | IPv6扩展 | IPv6深度包检查 |
| **11** | ARP匹配 | ARP策略 | 6（ARP） | spa/tpa/oper=0xFF; 保留=0x00 | ARP单独 | ARP协议级掩码 |
| **12** | ECMP哈希(IPv4) | IPv4 ECMP | 1, 2 | sip/dip/proto/sport/dport=0xFF; MAC/VLAN=0x00 | ECMP-IPv4 | 5元组无L2 |
| **13** | ECMP哈希(IPv6) | IPv6 ECMP | 3, 4 | sip(4)/dip(4)/next_hdr/sport/dport=0xFF | ECMP-IPv6 | 5元组无L2 |
| **14** | 仅SIP+SPORT | 源隔离+端口 | 1, 3（TCP/UDP） | sip=0xFF; sport=0xFF; dmac/dip/dport=0x00 | L3+L4源 | 关键：8种L3+L4混合之一 |
| **15** | 仅SIP+DPORT | 源IP+远端端口 | 1, 3 | sip=0xFF; dport=0xFF; dmac/dip/sport=0x00 | L3+L4混 | 关键：源IP约束远端服务选择 |
| **16** | 仅DIP+DPORT | 目的隔离+端口 | 1, 3 | dip=0xFF; dport=0xFF; dmac/sip/sport=0x00 | L3+L4目 | 关键：负载均衡+端口映射 |
| **17** | 仅DIP+SPORT | 目的IP+源端口 | 1, 3 | dip=0xFF; sport=0xFF; dmac/sip/dport=0x00 | L3+L4混 | 关键：反向NAT+端口识别 |
| **18** | 仅SIP+DIP | 两端地址(忽略端口) | 1, 2, 3, 4 | sip=0xFF; dip=0xFF; 端口=0x00 | 纯地址对 | IPv4与IPv6都支持 |
| **19** | 仅SPORT+DPORT | 端口对(忽略地址) | 1, 3 | sport=0xFF; dport=0xFF; 地址/MAC=0x00 | 纯端口 | 端口对级负载均衡 |
| **20** | 仅SIP+PROTO | 源IP+协议 | 1, 2（IPv4无L4） | sip=0xFF; proto=0xFF; dip/端口=0x00 | IPv4协议 | 协议级访问控制 |
| **21** | 仅DIP+PROTO | 目的IP+协议 | 1, 2 | dip=0xFF; proto=0xFF; sip/端口=0x00 | IPv4协议 | 目标+协议QoS |
| **22** | 仅SPORT | 源端口solo | 1, 3 | sport=0xFF; 其他=0x00 | 源端口专用 | 源服务类型识别 |
| **23** | 仅DPORT | 目的端口solo | 1, 3 | dport=0xFF; 其他=0x00 | 目标端口专用 | 常见场景：HTTP/HTTPS分流 |
| **24** | 仅PROTO | 协议专用 | 1-4（IP族） | proto/next_hdr=0xFF; 其他=0x00 | 协议过滤 | IP协议6/17/1等 |
| **25** | 仅VLAN | VLAN隔离 | 1-8, 11-35（几乎所有） | vlan=0xFF; 其他=0x00 | VLAN策略 | 租户/内网隔离 |
| **26-63** | 自定义预留 | 特殊需求 | 按需标记 | 按业务定义 | 扩展性 | 38个名额用于厂商定制、时间戳、特殊协议等 |

**容量规划结论**：
- 核心掩码（0-25）：26 个，覆盖 >98% 规则场景✅ 
- 预留扩展（26-63）：38 个名额，充分满足定制需求✅ 
- 掩码粒度：32-bit，完美对齐 RISC-V 操作✅ 
- 总表容量：16KB（64 × 256B），极低成本✅ 

### 5.2 按 pkt_type 的掩码推荐配置

**IPv4+TCP/UDP (pkt_id=1)**

```
可用的 mask_id（建议预配置）：
核心：`exact_all`、地址对、三字段、完整五元组
混合 L3+L4：地址+端口方向组合
单字段：`sip`、`dip`、`proto`、`sport`、`dport`

共约 18 个，覆盖 99.9% 场景

应用示例：
  rule_sip_only:     单字段 `sip`
  rule_dip_dport:    双字段 `dip+dport`
  rule_ecmp_hash:    完整五元组
  rule_five_tuple:   全精确或五元组组合
```

**IPv6+TCP/UDP (pkt_id=3)**

```
可用的 mask_id（建议预配置）：
核心：`exact_all`、IPv6 地址对、三字段、完整五元组
混合 L3+L4：IPv6 地址+端口方向组合
单字段：单地址、协议、端口类组合

共约 16 个，覆盖 99.5% 场景

应用示例：
  rule_flow_label:   按实际字段布局定义的专用组合
  rule_ipv6_ecmp:    IPv6 五元组或地址对组合
  rule_sip+dport:    mask_id=15  (源IP+目的端口)
```

**VXLAN/隧道 (pkt_id=11-32)**

```
可用的 mask_id（建议预配置）：
基础：mask_id = 0
L2+L3：mask_id = 1
隧道专用：mask_id = 7, 8  ← 关键
内层5元组：mask_id = 2（IPv4）、3（IPv6）
混合：mask_id = 14, 16

约 6-8 个，完全覆盖隧道场景

应用示例：
  rule_outer_ep:     mask_id=7   (仅外层隧道端点)
  rule_outer_vni:    mask_id=8   (外层+VNI租户)
  rule_inner_nat:    mask_id=2/3 (内层5元组)
```

**MPLS (pkt_id=33-34)**

```
可用的 mask_id（建议预配置）：
基础：mask_id = 0（完整标签栈）
MPLS专用：mask_id = 9  ← 关键
单标签：mask_id = 22（仅label，无exp/S）

约 3 个，完全覆盖MPLS场景
```

**IPv4/IPv6 no-L4 (pkt_id=2, 4)**

```
可用的 mask_id（建议预配置）：
基础：`exact_all`、必要的单字段组合
IP地址对：地址对组合（如 `sip+dip`）
单地址：单字段组合（如 `sip`、`dip`）
协议+地址：三字段组合（如 `sip+dip+proto`）

约 8 个
```

**ARP (pkt_id=6) / ICMPv6 (pkt_id=5) / 其他L2 (pkt_id=7-10)**

```
可用的 mask_id（建议预配置）：
基础：`exact_all`
ARP专用：ARP 地址组合
单地址：单字段组合（如 `spa`、`tpa`）
其他L2：按控制字段需要定义专用组合

约 5 个
```

---

## 6. 历史配置示例归档（非当前主口径）

> 本章及后续若出现旧版 `mask_id` 命名、`26 个核心 mask`、`mask_addr × 512`、
> `mask_id=100` 等内容，均仅作为历史设计演进记录保留。
> 当前实现请以 **§0A、§1.1-§1.3、JSON/RC 导入导出接口说明** 为准。

### 6.1 RC（Remote Control）配置流程（mask_id 索引，32-bit 粒度）✅

**新设计**：掩码由 mask_id（0-63）索引，粒度为 32-bit（4B），对齐 RISC-V

```
RC 配置流程（32-bit 粒度）：

1. 停止数据面（可选，或使用 hot-update，但建议离线配置）
2. 根据业务需求定义掩码配置：
   - mask_id=0:  全精确匹配（所有字段 0xFFFFFFFF）
   - mask_id=5:  仅SIP（SIP=0xFFFFFFFF，其他=0x00000000）
   - mask_id=14: SIP+SPORT（SIP=0xFF，SPORT=0xFF，其他=0x00）
   - mask_id=8:  隧道（外层+VNI精确，内层通配）
   - ...（最多 64 套）
3. 对每个 mask_id，逐字段配置掩码（32-bit 粒度，4B 步长）✅ 
4. 落地掩码表（写 SRAM，mem_base + mask_id×256）✅ 低寻址开销
5. 根据业务规则，在装载规则时指定 rule.mask_id [25:20]
6. 验证掩码生效（下发测试包，观察匹配行为）
7. 启动数据面
```

**RC 伪代码（32-bit 粒度，对齐 RISC-V）**：

```python
def configure_mask_32bit():
    """RC 侧配置掩码表的主函数（32-bit 粒度，对齐 RISC-V）✅"""
    
    # 掩码配置库（按 mask_id 组织）
    mask_config_32bit = {
        # mask_id=0: 全物理匹配（默认）
        0: {
            'pkt_type': 'IPv4+TCP',
            'fields': {
                0: 0xFFFFFFFF,   # SIP[31:0]，精确 ✅ 单个32-bit字段
                1: 0xFFFFFFFF,   # DIP[31:0]，精确
                2: 0xFFFFFFFF,   # PROTO[7:0] + SPORT[15:0] + 预留[7:0]
                3: 0xFFFFFFFF,   # DPORT[15:0] + VLAN[15:0]
                4: 0x00000000,   # 预留
                # ... 5-63: 0x00000000
            }
        },
        
        # mask_id=5: 仅关心 SIP（源黑名单）【单字段掩码】
        5: {
            'pkt_type': 'IPv4+TCP',
            'fields': {
                0: 0xFFFFFFFF,   # SIP[31:0]，精确 ← 核心字段
                1: 0x00000000,   # DIP[31:0]，通配 ✅ 完全忽略
                2: 0x00000000,   # PROTO + SPORT + 预留，通配
                3: 0x00000000,   # DPORT + VLAN，通配
                4: 0x00000000,
                # ... 5-63: 0x00000000
            }
        },
        
        # mask_id=14: SIP + SPORT（源隔离+端口）【双字段掩码】
        14: {
            'pkt_type': 'IPv4+TCP',
            'fields': {
                0: 0xFFFFFFFF,   # SIP[31:0]，精确
                1: 0x00000000,   # DIP[31:0]，通配 ✅ 关键：DIP被忽略
                2: 0x0000FFFF,   # high=PROTO(通配) + low=SPORT(精确) ← 混合
                3: 0x00000000,   # DPORT+VLAN，通配
                # ... 4-63: 0x00000000
            }
        },
        
        # mask_id=8: VXLAN 隧道（外层+VNI）【隧道专用】
        8: {
            'pkt_type': 'VXLAN',
            'fields': {
                0: 0xFFFFFFFF,   # 外层 SIP[31:0]，精确（隧道源）
                1: 0xFFFFFFFF,   # 外层 DIP[31:0]，精确（隧道目目）
                2: 0xFFFFFFFF,   # VNI[23:0] + 外层 PROTO[7:0]，精确
                3: 0x00000000,   # 内层 SIP[31:0]，通配 ✅ 完全通配内层
                4: 0x00000000,   # 内层 DIP[31:0]，通配
                5: 0x00000000,   # 内层 DPORT，通配
                # ... 6-63: 0x00000000
            }
        },
    }
    
    # 遍历所有 mask_id 并写入掩码表
    for mask_id, config in mask_config_32bit.items():
        mask_addr = mem_base + (mask_id * 256)  # 32-bit 粒度，步长 256B ✅ 
        fields = config['fields']
        
        # 逐字段写入（32-bit 为单位，4B 每次）
        for field_idx in range(64):  # 最多 64 个 32-bit 字段
            mask_value = fields.get(field_idx, 0x00000000)  # 默认 0x00000000
            write_memory(
                mask_addr + (field_idx * 4),  # 4B 步长（32-bit）✅ 
                mask_value,
                4  # 4 字节（32-bit）原子写入 ✅ RISC-V 原生
            )
    
    print(f"Mask table configured: {len(mask_config_32bit)} mask_ids (32-bit)")


def configure_rule_with_mask_id(rule_data, mask_id):
    """
    装载规则时指定 mask_id
    
    例：
      rule_data = {..., field_match_value=[...], ...}
      mask_id = 5  # 仅SIP的掩码配置
      configure_rule_with_mask_id(rule_data, mask_id)
    """
    
    # 规则 control word 的 [25:20] 字段设为 mask_id
    rule_data['mask_id'] = mask_id & 0x3F  # 6bit，0-63
    
    # 装载规则（RC 侧）
    rule_addr = allocate_rule_region()
    write_rule_to_memory(rule_addr, rule_data)
    
    print(f"Rule loaded with mask_id={mask_id} (32-bit granularity)")
```

**关键改动**（vs 旧设计）：
- 从 `pkt_support_id × 96` 改为 `mask_id × 256`  ✅ 
- 掩码粒度从 32-bit（4B）改为 **32-bit（4B）**（对齐 RISC-V）✅ 
- 支持 64 套独立配置（mask_id 0-63），每套 64 个 32-bit 字段 ✅ 
- 同一 pkt_type 的不同规则可通过不同 mask_id 实现灵活组合 ✅ 

### 6.2 Hot-Update（在线更新，谨慎使用，32-bit 粒度）✅ 

**场景**：运行中的系统需要改变掩码策略

**风险**：修改掩码会**立即影响所有使用该 mask_id 的规则**

**步骤**（如必须在线修改，32-bit 粒度）：

```
1. 确定影响范围：扫描所有规则，统计使用该 mask_id 的规则数
2. 备份原掩码：读出当前 mask_addr 内容（保存 256B）✅ 
3. 标记更新中：可选，置硬件标志表示掩码正在更新
   （某些实现可能无此能力，需要在应用层控制）
4. 写新掩码：按 32-bit（4B）原子操作逐字段写入 ✅ 
   - 不支持一次性全部覆盖（避免部分字段不一致）
   - 建议：高优先级字段先写，降序依赖
5. 等待 in-flight 包完成：允许进行中的包继续
   （可能用旧掩码，可能用新掩码，取决于硬件流水线）
6. 清除标志：表示更新完成
7. 验证新掩码：下发测试包，观察匹配结果是否符合预期
8. 回滚预案：若匹配异常，立即恢复备份掩码
```

**原子操作要求**（32-bit 粒度）✅ 
- 每次写 4B（32-bit），确保硬件可原子读取 ✅ RISC-V 原生
- 避免硬件在读掩码时遇到写操作（数据一致性）
- 如需更新多个 32-bit 字段，逐个写入，不保证全局一致
- **vs 16-bit 方案**：每字段一次原子操作（更简洁）

**建议**：
- 掩码通常在系统初始化时配置，性能关键路径中**避免在线修改** ✅ 
- 若必须在线修改，采用"掩码版本控制"：
  - 预先定义多套掩码配置（如 mask_id=0、1、2）
  - 通过热更新规则的 mask_id 字段切换配置
  - 避免修改掩码表本身（更安全、延迟更低）

---

## 7. mask_id 灵活配置的最佳实践

### 7.1 掩码策略复用与多 Mask ID 设计

**核心改进**：mask_id 与 pkt_support_id 解耦，支持 64 套独立掩码配置

**对比**：

```
【旧设计 - pkt_support_id 绑定】
  pkt_support_id=1 (固定一套掩码)
    └─ rule_a: SIP精确 + DIP精确 + PROTO精确 (所有规则共用)
    └─ rule_b: SIP精确 + DIP精确 + PROTO精确 (被迫共用)
              ↑ 如果想只关心 SIP+PROTO，无法实现，需新增 pkt_support_id
  
  缺点：
    - 需要多个 pkt_support_id 来支持不同掩码策略
    - pkt_support_id 空间有限（0-35，共 36 个）
    - Parser 和 L1 分类逻辑变复杂

【新设计 - 按 mask_id 独立配置】
  pkt_support_id=1 (IPv4+TCP)
    └─ rule_a: mask_id=0 (全精确)
    │   ├─ SIP 精确 (0xFFFF, 0xFFFF)
    │   ├─ DIP 精确 (0xFFFF, 0xFFFF)
    │   ├─ PROTO 精确 (0xFF00)
    │   └─ SPORT/DPORT 精确 (0xFFFF, 0xFFFF)
    │
    └─ rule_b: mask_id=10 (只关心 SIP+PROTO)
    │   ├─ SIP 精确 (0xFFFF, 0xFFFF)
    │   ├─ DIP 通配 (0x0000, 0x0000) ← 灵活调整
    │   ├─ PROTO 精确 (0xFF00)
    │   └─ SPORT/DPORT 通配 (0x0000, 0x0000)
    │
    └─ rule_c: mask_id=11 (只关心 DIP+DPORT)
        ├─ SIP 通配 (0x0000, 0x0000)
        ├─ DIP 精确 (0xFFFF, 0xFFFF)
        ├─ PROTO 通配 (0x0000)
        └─ DPORT 精确 (0xFFFF)
  
  优点：
    - 同一 pkt_support_id 支持多种掩码策略
    - 只需一个 pkt_support_id，pkt_support_id 空间节省
    - Parser 和 L1 分类逻辑简化
    - 灵活性大幅提升（64 套 mask_id vs 36 个 pkt_support_id）
```

### 7.2 mask_id 分配与管理策略

**建议方案**（基于 IPv4/IPv6 常见场景）：

| mask_id 范围 | 用途 | 配置示例 |
|-----------|------|--------|
| 0-9 | 精确匹配 (IPv4 全字段) | 1 套通用精确 |
| 10-19 | IPv4 灵活组合 (SIP/DIP/PROTO/端口) | SIP+PROTO、DIP+DPORT 等 5 套 |
| 20-29 | IPv6 灵活组合 | 内层、外层、混合 |
| 30-39 | VXLAN/隧道 | 隧道参数+内层关键字段 |
| 40-49 | 新协议或特殊用途 | 预留 |
| 50-63 | 保留 | 系统或功能扩展 |

**分配原则**：
1. **集中管理**：建立 mask_id 分配表，避免重复或冲突
2. **语义清晰**：mask_id 编号应反映所代表的掩码策略（如 10=IPv4_SIP_PROTO）
3. **分组游离**：同类掩码策略相邻编号，便于管理和维护
4. **热加载对应**：RC 启动时逐个加载掩码配置到 mask_id 对应的地址
5. **文档同步**：掩码策略文档与硬件配置同版本，避免不一致

### 7.3 不同 pkt_type 的掩码复用

**场景**：IPv4 和 IPv6 可能共享某些掩码策略

```
例：只关心 L4 端口，不关心 L3 IP 网络

IPv4:
  field[0-3]: 跳过 IP 字段
  field[4]: 协议号 (可选关注)
  field[5-6]: SPORT + DPORT 精确
  
IPv6:
  field[0-7]: 跳过 IP 地址字段 (IPv6 更长)
  field[8]: 下一包头 (= 协议号概念)
  field[9-10]: SPORT + DPORT 精确

→ mask_id 可以针对不同报文长度做出不同的字段对应
  但掩码值的"精确 vs 通配"的 0xFFFF vs 0x0000 逻辑相同
  因此可以复用 mask_id 的掩码策略（通过包装）
```

**复用机制**（可选）：
- RC 层维护"掩码策略"库（独立于 mask_id）
- 不同 pkt_type 装载规则时，可使用同一 mask_id
- 硬件根据规则的实际 key_len，从 mask 中提取对应的字段掩码

### 7.4 动态掩码策略与版本控制

**场景**：运行中需要新增或改变掩码策略

**方案 A：预分配（推荐）**
```
系统初始化时，为每个可能的掩码策略预分配 mask_id
  mask_id=0:  IPv4+TCP (v1)
  mask_id=48: IPv4+TCP (v2) - 预留给未来版本扩展
  
动态更新时：
  1. 加载新规则时，指定 rule.mask_id=48 (v2)
  2. 不修改 mask_id=0 的掩码表
  3. 实现原子性：规则和掩码同步切换，无中间态不一致
```

**方案 B：共存（高级）**
```
支持多版本掩码共存，通过规则的 mask_id 字段自动选择

  Old Rules:   mask_id=0  (用旧掩码策略)
  New Rules:   mask_id=50 (同时用新掩码策略)
  
优点：灰度发布，逐步迁移
缺点：掩码管理复杂，占用更多 mask_id 空间
```

**方案 C：热更新（风险高，不推荐）**
```
直接修改 mask_id 对应的掩码表（见 §5.2）

缺点：
  - 影响所有使用该 mask_id 的规则
  - 难以控制影响范围
  - 可能导致瞬间误匹配或 miss
  
仅在紧急情况下使用，并需要充分测试
```

---

## 8. 掩码应用的诊断与调试

### 8.1 常见问题与排查

| 症状 | 可能原因 | 诊断方法 | 解决方案 |
|-----|---------|---------|--------|
| **规则频繁 Miss** | 掩码设置错误或 mask_id 指向错误掩码 | 读取 rule.mask_id，查掩码表对比期望值 | 校正 mask_id 或掩码值 |
| **误匹配（规则不应匹配却匹配）** | 掩码过度通配或多条规则同时匹配 | 检查是否过多 0x0000 字段；分析 next_fd_ptr 链 | 减少通配力度；使用优先级 |
| **性能下降（同桶冲突增多）** | 掩码策略冲突导致多棶规则同时匹配 | 分析规则分布和 mask_id 使用频率 | 调整掩码或增加 hash 槽 |
| **新增规则加载后 Miss** | 新规则指定了错误的 mask_id | 检查装载时的 mask_id 赋值逻辑 | 确保 RC 逻辑与掩码表一致 |
| **mask_id 越界** | 规则的 mask_id [25:20] > 63 | 审计规则装载代码 | 限制 mask_id 在 0-63 范围 |

### 8.2 验证检查清单

- [ ] **掩码表初始化**：所有使用中的 mask_id（0-63 中的子集）已初始化为非随机值
- [ ] **mask_id 唯一性**：每个 mask_id 对应一套明确的掩码策略，避免重复定义
- [ ] **掩码与规则一致性**：规则的 rule.mask_id 实际指向的掩码表内容与期望相符
- [ ] **字段对齐**：掩码字段按 16bit（2B）对齐，无越界访问
- [ ] **Miss 率监控**：通过计数器（如果实现）观察 L3 miss 频率，应 <1%
- [ ] **掩码冗余性**：检查是否有多个 mask_id 定义相同掩码，可进行合并
- [ ] **向后兼容**：修改掩码配置前，确认不影响既有规则

### 8.3 硬件诊断命令

```python
# 读掩码表全貌（64 个 mask_id）
def dump_mask_table():
    for mask_id in range(64):
        mask_addr = mem_base + (mask_id * 512)
        masks = read_memory(mask_addr, 512)
        print(f"mask_id={mask_id}: {format_16bit_fields(masks)}")
        # 输出类似：mask_id=0: [0xFFFF, 0xFFFF, 0xFFFF, ..., 0x0000]
        #           mask_id=10: [0xFFFF, 0xFFFF, 0x0000, 0x0000, ...]

# 对某个规则和报文验证掩码应用（端到端验证）
def verify_rule_matching(rule_addr, packet_csr_values):
    """
    输入：规则条地址、从 Parser CSR 读出的报文 field 值
    输出：是否匹配、Full Key、中间步骤诊断
    """
    rule = read_memory(rule_addr, 80)
    mask_id = rule['mask_id']  # [25:20]
    
    # 读掩码和规则数据
    mask_addr = mem_base + (mask_id * 512)
    mask_fields = read_memory(mask_addr, 512)
    
    # 逐字段计算和比对
    matched = True
    for field_idx in range(rule['key_len'] // 2):
        pkt_field = packet_csr_values[field_idx]
        mask_field = mask_fields[field_idx]
        rule_field = rule['match_value'][field_idx]
        
        full_key = pkt_field & mask_field
        field_match = (full_key == rule_field)
        
        print(f"  field[{field_idx}]: pkt={hex(pkt_field)}, "
              f"mask={hex(mask_field)}, rule={hex(rule_field)}, "
              f"full_key={hex(full_key)}, match={field_match}")
        
        if not field_match:
            matched = False
    
    print(f"Rule {rule_addr} matched={matched} (mask_id={mask_id})")
    return matched
```

---

## 9. 完整掩码配置清单（26 个核心掩码 × 32-bit 粒度）

### 8.1 设计基础：32bit 粒度（面向 RISC-V）

**修正说明**：
- 之前的 16bit 粒度设计不对齐 RISC-V 的 32bit 操作宽度
- 改为 **32bit（4B）粒度**：64 个 32bit 块 = 256B 每条掩码
- 总掩码表：64 mask_id × 256B = **16KB**（内存占用未变）
- RISC-V 硬件优势：**每次 32bit AND 操作**无需拆分，性能最优

**掩码条目结构（32bit 粒度）**：

```
掩码项地址：mask_addr = mem_base + (mask_id × 256)
            
单条掩码（256B = 64 × 32bit）：
[0:3]     mask_word_0    - 32bit 掩码 0
[4:7]     mask_word_1    - 32bit 掩码 1
[8:11]    mask_word_2    - 32bit 掩码 2
...
[252:255] mask_word_63   - 32bit 掩码 63

【关键变化】
  32bit 块数：64 个（vs 旧 16bit 设计的 128 个）
  可覆盖 packet_key 长度：≤ 256B
  硬件并行度：每次一个 32bit AND（对齐 RISC-V）
```

---

### 8.2 核心掩码定义表（26 套）

| mask_id | 名称 | 粒度 | 适用 pkt_type | 主要字段 | 覆盖率 |
|---------|------|------|-------------|---------|--------|
| **0** | 精确匹配（全 32bit） | 多 | 所有类型 | 所有字段精确 | 100% 基础 |
| **1** | L2+L3(忽略L4) | 多 | IPv4/IPv6 | MAC/IP精确，端口通配 | ~98% 地址 |
| **2** | IPv4 仅5-tuple | IPv4 | 1,2,11内层 | SIP/DIP/PROTO/port 精确 | IPv4深度 |
| **3** | IPv6 仅5-tuple | IPv6 | 3,4,11内层 | SIP/DIP/next_hdr/port 精确 | IPv6深度 |
| **4** | L4 端口精确 | L4 | 1,3 | SPORT/DPORT/PROTO 精确 | 端口策略 |
| **5** | 仅源地址 SIP | L3源 | 所有类型 | SIP 精确，其他通配 | 源隔离 |
| **6** | 仅目的地址 DIP | L3目 | 所有类型 | DIP 精确，其他通配 | 目的过滤 |
| **7** | 外层隧道 | 隧道 | VXLAN/GRE(11-32) | 外层字段精确，内层通配 | 隧道端点 |
| **8** | 外层+VNI | 隧道 | VXLAN(11-20) | 外层+VNI精确，内层通配 | 租户隔离 |
| **9** | MPLS 标签 | 标签 | MPLS(33-34) | label/exp/S 精确 | 标签转发 |
| **10** | IPv6 Flow Label | IPv6扩 | 3,4 | flow_label/traffic_class | IPv6新增 |
| **11** | ARP 专用 | L2特化 | ARP(6) | spa/tpa/oper 精确 | ARP规则 |
| **12** | IPv4 ECMP哈希 | ECMP | 1,2 | 5-tuple(无MAC) | 负载均衡 |
| **13** | IPv6 ECMP哈希 | ECMP | 3,4 | 5-tuple(无MAC) | 负载均衡IPv6 |
| **14** | SIP+SPORT ✨新 | L3+L4 | 1,3 | 仅SIP和SPORT精确 | 源端口 |
| **15** | SIP+DPORT ✨新 | L3+L4 | 1,3 | 仅SIP和DPORT精确 | 源→目的端 |
| **16** | DIP+DPORT ✨新 | L3+L4 | 1,3 | 仅DIP和DPORT精确 | 目的端口 |
| **17** | DIP+SPORT ✨新 | L3+L4 | 1,3 | 仅DIP和SPORT精确 | 目的IP+源端 |
| **18** | SIP+DIP(忽略端口) ✨新 | L3双 | 1,2,3,4 | 双向地址，忽略端口 | 地址对 |
| **19** | PORT对(忽略地址) ✨新 | L4双 | 1,3 | 源目端口，忽略地址 | 端口对 |
| **20** | SIP+PROTO ✨新 | L3协 | 1,2 | 源IP+协议，忽略目的 | 源+协议 |
| **21** | DIP+PROTO ✨新 | L3协 | 1,2 | 目的IP+协议，忽略源 | 目的+协议 |
| **22** | 仅SPORT solo | L4单 | 1,3 | 仅源端口精确 | 源端口solo |
| **23** | 仅DPORT solo | L4单 | 1,3 | 仅目的端口精确 | 目的端口solo |
| **24** | 仅PROTO | L3单 | 1-4 | 仅协议号精确 | 协议过滤 |
| **25** | 仅VLAN | L2单 | 所有类型 | 仅VLAN ID精确 | VLAN策略 |

---

### 8.3 每个掩码的详细 32bit 配置

#### **mask_id=0：精确匹配（默认）**

```
掩码地址：mem_base + 0×256 = mem_base + 0

应用场景：所有规则的默认掩码，全字段精确匹配

32bit 掩码配置（以 IPv4+TCP 为例 key_len=28B=7字）：
  word[0] (SIP):          0xFFFF_FFFF    // 32bit 源IP，精确
  word[1] (DIP):          0xFFFF_FFFF    // 32bit 目IP，精确
  word[2] (PROTO+reserved): 0xFFFF_FFFF  // 协议和保留，精确
  word[3] (sport+dport):  0xFFFF_FFFF    // 源目端口，精确
  word[4] (mac/vlan+...): 0xFFFF_FFFF    // MAC/VLAN，精确
  word[5-63]:             0x0000_0000    // 超出范围部分，通配
  
覆盖度：100%，适用所有 pkt_type
内存占用：256B（一条掩码）
预期 pkt_type：IPv4+TCP, IPv6+TCP, VXLAN, MPLS 等所有
```

#### **mask_id=1：L2+L3（忽略 L4 端口）**

```
掩码地址：mem_base + 1×256 = mem_base + 256

应用场景：基于网络层地址的路由/转发，不关心端口

32bit 掩码配置（IPv4+TCP）：
  word[0] (SIP):          0xFFFF_FFFF    // SIP 精确
  word[1] (DIP):          0xFFFF_FFFF    // DIP 精确
  word[2] (PROTO):        0xFFFF_0000    // 仅精确协议，忽略保留
  word[3] (sport+dport):  0x0000_0000    // 端口通配 ← 关键
  word[4] (mac/vlan):     0xFFFF_FFFF    // MAC/VLAN 精确
  word[5-63]:             0x0000_0000    // 超出范围通配
  
IPv6+TCP 配置（word 数量更多，但逻辑相同）：
  word[0-3] (SIP 128bit): 0xFFFF_FFFF each  // IPv6源IP
  word[4-7] (DIP 128bit): 0xFFFF_FFFF each  // IPv6目IP
  word[8] (next_hdr):     0xFFFF_0000       // 协议
  word[9] (port):         0x0000_0000       // 端口通配
  word[10-63]:            0x0000_0000

覆盖度：地址相关的 98% 场景
常见规则：路由表、ACL 地址匹配、VXLAN 内层 L3 网络转发
```

#### **mask_id=2：IPv4 仅 5-tuple（不含 MAC）**

```
掩码地址：mem_base + 2×256 = mem_base + 512

应用场景：纯 IPv4 五元组匹配，忽略 MAC

32bit 掩码配置（IPv4+TCP）：
  word[0] (SIP):          0xFFFF_FFFF    // SIP 精确
  word[1] (DIP):          0xFFFF_FFFF    // DIP 精确
  word[2] (PROTO):        0xFFFF_0000    // 协议精确
  word[3] (sport+dport):  0xFFFF_FFFF    // 端口精确
  word[4] (mac/vlan):     0x0000_0000    // MAC/VLAN 通配 ← 关键
  word[5-63]:             0x0000_0000

覆盖度：IPv4 深度匹配
常见规则：BGP/OSPF 流分类、应用层识别
```

#### **mask_id=3：IPv6 仅 5-tuple（不含 MAC）**

```
掩码地址：mem_base + 3×256 = mem_base + 768

应用场景：纯 IPv6 五元组匹配，忽略 MAC

32bit 掩码配置（IPv6+TCP）：
  word[0-3] (SIP 128bit): 0xFFFF_FFFF each  // IPv6 SIP 精确
  word[4-7] (DIP 128bit): 0xFFFF_FFFF each  // IPv6 DIP 精确
  word[8] (next_hdr):     0xFFFF_0000       // 下一包头精确
  word[9] (sport+dport):  0xFFFF_FFFF       // 端口精确
  word[10] (mac/vlan):    0x0000_0000       // MAC/VLAN 通配
  word[11-63]:            0x0000_0000

覆盖度：IPv6 深度匹配
常见规则：IPv6 路由、IPv6 应用分类
```

#### **mask_id=4：L4 端口精确（忽略地址）**

```
掩码地址：mem_base + 4×256 = mem_base + 1024

应用场景：仅端口和协议匹配，忽略源目地址

32bit 掩码配置（IPv4+TCP）：
  word[0] (SIP):          0x0000_0000    // SIP 通配
  word[1] (DIP):          0x0000_0000    // DIP 通配
  word[2] (PROTO):        0xFFFF_0000    // 协议精确
  word[3] (sport+dport):  0xFFFF_FFFF    // 端口精确 ← 核心
  word[4] (mac/vlan):     0x0000_0000    // MAC/VLAN 通配
  word[5-63]:             0x0000_0000

覆盖度：端口策略特化
常见规则：服务端口识别、QoS 端口标记、本地端口策略
```

#### **mask_id=5：仅 SIP（源地址隔离）**

```
掩码地址：mem_base + 5×256 = mem_base + 1280

应用场景：源地址黑名单/白名单，忽略所有其他字段

32bit 掩码配置（通用，对所有 IP 版本）：
  【IP版本无关，通用设计】
  IP通常占据 word[0-1] (IPv4) 或 word[0-3] (IPv6)
  
  假设统一排列为前两个 word：
  word[0]:                0xFFFF_FFFF    // SIP 高 32bit 精确
  word[1]:                0xFFFF_FFFF    // SIP 低 32bit 精确（IPv4 仅需 1/2）
  word[2-63]:             0x0000_0000    // 其他全通配

IPv6 时自动扩展：word[0-3] 全为 0xFFFFFFFF

覆盖度：通用源过滤
常见规则：DDoS 防护、源黑名单、源地址纳管
```

#### **mask_id=6：仅 DIP（目的地址过滤）**

```
掩码地址：mem_base + 6×256 = mem_base + 1536

应用场景：目的地址白名单/黑名单

32bit 掩码配置：
  word[0-1]:              0x0000_0000    // SIP 通配
  word[2-3]:              0xFFFF_FFFF    // DIP 精确
  word[4-63]:             0x0000_0000    // 其他通配
  
IPv6 时：
  word[0-3]:              0x0000_0000    // SIP 通配
  word[4-7]:              0xFFFF_FFFF    // DIP 精确
  word[8-63]:             0x0000_0000

覆盖度：目的地址过滤
常见规则：出向 NAT、目的白名单、CDN 分发
```

#### **mask_id=7：外层隧道（仅外层，忽略内层）**

```
掩码地址：mem_base + 7×256 = mem_base + 1792

应用场景：隧道端点识别，忽略内层报文

32bit 掩码配置（VXLAN/GRE）：
  word[0-1]:              0xFFFF_FFFF    // 外层 SIP 精确
  word[2-3]:              0xFFFF_FFFF    // 外层 DIP 精确
  word[4-5]:              0xFFFF_FFFF    // 外层关键字段（协议/端口）
  word[6-7]:              0x0000_0000    // VNI 通配（见 mask_id=8 以包含 VNI）
  word[8+]:               0x0000_0000    // 内层全通配 ← 关键
  
覆盖度：隧道粗颗粒度分类
常见规则：隧道到特定端点的所有 VNI、多租户聚合
```

#### **mask_id=8：外层+VNI（隧道+租户）**

```
掩码地址：mem_base + 8×256 = mem_base + 2048

应用场景：隧道+VNI（租户）精确，内层通配

32bit 掩码配置（VXLAN）：
  word[0-1]:              0xFFFF_FFFF    // 外层 SIP 精确
  word[2-3]:              0xFFFF_FFFF    // 外层 DIP 精确
  word[4]:                0xFFFF_FFFF    // UDP 端口精确
  word[5]:                0xFFFF_0000    // VNI 精确（24bit）
  word[6-7]:              0x0000_0000    // 内层 MAC 通配
  word[8+]:               0x0000_0000    // 内层其他通配
  
覆盖度：租户隔离
常见规则：VXLAN 租户转发、多云 VNI 分发
```

#### **mask_id=9：MPLS 标签**

```
掩码地址：mem_base + 9×256 = mem_base + 2304

应用场景：MPLS 标签转发

32bit 掩码配置（MPLS）：
  word[0]:                0xFFFF_FFFF    // label(20bit) + exp(3bit) + S(1bit）精确
  word[1-63]:             0x0000_0000    // 其他全通配
  
覆盖度：MPLS 标签专用
常见规则：标签转发、LSP 路由
```

#### **mask_id=10：IPv6 Flow Label**

```
掩码地址：mem_base + 10×256 = mem_base + 2560

应用场景：IPv6 流标签识别

32bit 掩码配置（IPv6）：
  word[0-3]:              0x0000_0000    // IP 字段通配
  word[4]:                0x00FF_FFFF    // flow_label(20bit) 精确
  word[5]:                0xFF00_0000    // traffic_class 精确
  word[6-63]:             0x0000_0000

覆盖度：IPv6 QoS 策略
常见规则：Flow Label 值转发、IPv6 性能隔离
```

#### **mask_id=11-13 特化掩码**

```
11: ARP 专用
    word[0-1]: SPA/TPA/OPER 精确 (0xFFFF_FFFF)
    word[2-63]: 通配 (0x0000_0000)

12: IPv4 ECMP（5元组，无MAC）
    word[0-1]: SIP/DIP 精确 (0xFFFF_FFFF each)
    word[2]: PROTO+端口 精确 (0xFFFF_FFFF)
    word[3-63]: 通配

13: IPv6 ECMP（5元组，无MAC）
    word[0-7]: SIP/DIP 精确 (0xFFFF_FFFF each)
    word[8-9]: next_hdr+端口 精确
    word[10-63]: 通配
```

#### **mask_id=14-21 混合 L3+L4 掩码（新增）✨**

```
【关键特性：同一 pkt_type 的灵活组合】

14: SIP+SPORT
    word[0-1]: SIP 精确 (0xFFFF_FFFF each)
    word[2-3]: DIP 通配 (0x0000_0000 each)  ← 不关心目的
    word[4]: PROTO+SPORT 精确
    word[5-63]: 通配

15: SIP+DPORT
    word[0-1]: SIP 精确
    word[2-3]: DIP 通配
    word[4]: PROTO 精确
    word[5]: DPORT 精确 (0x0000_FFFF)
    word[6-63]: 通配

16: DIP+DPORT
    word[0-1]: SIP 通配 (0x0000_0000 each)
    word[2-3]: DIP 精确
    word[4]: PROTO 精确（可选）
    word[5]: DPORT 精确
    word[6-63]: 通配

17: DIP+SPORT
    类似 15，但关键在 SPORT

18: SIP+DIP（地址对，忽略端口）
    word[0-3]: SIP+DIP 精确 (0xFFFF_FFFF each)
    word[4-5]: PORT 通配 (0x0000_0000)  ← 核心
    word[6-63]: 通配

19: SPORT+DPORT（端口对，忽略地址）
    word[0-3]: SIP+DIP 通配 (0x0000_0000)
    word[4]: PROTO 精确, PORT 精确 (0xFFFF_FFFF)
    word[5-63]: 通配

20: SIP+PROTO（源IP+协议，忽略目的和端口）
    word[0-1]: SIP 精确
    word[2-3]: DIP 通配 (0x0000_0000)
    word[4]: PROTO 精确 (0xFFFF_0000)
    word[5-63]: 通配

21: DIP+PROTO（目的IP+协议，忽略源和端口）
    word[0-1]: SIP 通配 (0x0000_0000)
    word[2-3]: DIP 精确
    word[4]: PROTO 精确
    word[5-63]: 通配
```

#### **mask_id=22-25 单字段掩码**

```
22: 仅 SPORT solo
    word[0-4]: 通配 (0x0000_0000)
    word[5]: SPORT 精确 (0xFFFF_0000)
    word[6-63]: 通配

23: 仅 DPORT solo
    word[0-4]: 通配
    word[5]: DPORT 精确 (0x0000_FFFF)
    word[6-63]: 通配

24: 仅 PROTO
    word[0-3]: 通配
    word[4]: PROTO 精确 (0xFFFF_0000)
    word[5-63]: 通配

25: 仅 VLAN
    word[0]: VLAN ID 精确 (0x0FFF_0000)  // VLAN 通常在特定位置
    word[1-63]: 通配
```

---

### 8.4 掩码内存占用量化

**计算公式**：

```
总掩码表容量 = 16 KB（固定，64 mask_id × 256B）

核心掩码占用（26 套）= 26 × 256B = 6,656 B ≈ 6.5 KB
预留容量（38 套）    = 38 × 256B = 9,728 B ≈ 9.5 KB

实际利用率 = 6.5 KB / 16 KB = 40.6%（核心掩码）
冗余度     = 38/64 = 59%（留作扩展）
```

**内存地址分布**：

```
mem_base + 0x00000 ~ 0x03FFF    ← 掩码表（16 KB）
├─ +0x00000 ~ 0x000FF   mask_id=0  (256B)
├─ +0x00100 ~ 0x001FF   mask_id=1  (256B)
├─ +0x00200 ~ 0x002FF   mask_id=2  (256B)
│  ...
├─ +0x06900 ~ 0x069FF   mask_id=26（预留区开始）
│  ...
└─ +0x03F00 ~ 0x03FFF   mask_id=63  (256B)
```

---

### 8.5 选择掩码的决策树

**规则作者在装载规则时，快速确定 mask_id**：

```
Q1: 需要精确匹配所有字段吗？
  ├─ YES → mask_id = 0 （全精确）
  └─ NO  → Q2

Q2: 关心哪些关键字段？
  ├─ 仅 IP 地址（SIP+DIP）
  │  └─ Q3a: 忽略 MAC 吗？
  │     ├─ YES → mask_id = 2/3 (IPv4/IPv6 5-tuple)
  │     └─ NO  → mask_id = 1  (L2+L3)
  │
  ├─ IP + 端口（完整5元组）
  │  ├─ IPv4: mask_id = 2
  │  └─ IPv6: mask_id = 3
  │
  ├─ 仅端口和协议（忽略地址）
  │  └─ mask_id = 4  (L4 端口精确)
  │
  ├─ 单个关键字段
  │  ├─ 仅SIP: mask_id = 5
  │  ├─ 仅DIP: mask_id = 6
  │  ├─ 仅SPORT: mask_id = 22
  │  ├─ 仅DPORT: mask_id = 23
  │  ├─ 仅PROTO: mask_id = 24
  │  └─ 仅VLAN: mask_id = 25
  │
  ├─ 两个字段组合（新增✨）
  │  ├─ SIP+SPORT: mask_id = 14
  │  ├─ SIP+DPORT: mask_id = 15
  │  ├─ DIP+DPORT: mask_id = 16
  │  ├─ DIP+SPORT: mask_id = 17
  │  ├─ SIP+DIP（无端口）: mask_id = 18
  │  ├─ SPORT+DPORT（无地址）: mask_id = 19
  │  ├─ SIP+PROTO: mask_id = 20
  │  └─ DIP+PROTO: mask_id = 21
  │
  ├─ 隧道相关
  │  ├─ 仅外层（忽略内层）: mask_id = 7
  │  ├─ 外层+VNI: mask_id = 8
  │  └─ 内层 L3 地址: mask_id = 1/18
  │
  └─ 特殊协议
     ├─ MPLS: mask_id = 9
     ├─ IPv6 Flow Label: mask_id = 10
     ├─ ARP: mask_id = 11
     └─ ECMP: mask_id = 12/13
```

---

### 8.6 跨 pkt_type 掩码复用示例

**同一 mask_id 如何支持多个 pkt_type**：

```
示例：mask_id=5 (仅SIP) 应用于多个 pkt_type

pkt_type=IPv4+TCP (pkt_support_id=1):
  packet_key 布局：
    byte[0-3]:   SIP (IPv4)
    byte[4-7]:   DIP
    byte[8-11]:  PROTO+port
    ...
  
  mask_id=5 配置：
    word[0]: 0xFFFF_FFFF  // SIP 精确（IPv4 恰好 32bit）
    word[1-63]: 0x0000_0000  // 其他通配

pkt_type=IPv6+TCP (pkt_support_id=3):
  packet_key 布局：
    byte[0-15]:  SIP (IPv6，128bit)
    byte[16-31]: DIP
    byte[32-35]: next_hdr+port
    ...
  
  同一个 mask_id=5 能用吗？
  → 不能直接用！需要"mask_id 多版本"或 pkt_type 专用掩码
  
  解决方案 A（推荐）：
    ├─ mask_id=5: IPv4 SIP 专用 (word[0]=0xFFFF_FFFF, ...)
    └─ mask_id=5': IPv6 SIP 专用 (word[0-3]=0xFFFF_FFFF, ...)
    
  解决方案 B：
    ├─ 规则在装载时，根据 schema_id 自动选择 mask_id
    └─ RC 侧维护 pkt_type → mask_id 映射表
```

---

## 10. 参考与关联文档

| 文档 | 章节 | 用途 |
|-----|------|------|
| [MASK_TABLE_HARDWARE_CONFIG.md](MASK_TABLE_HARDWARE_CONFIG.md) | ✅ **完整** | **【新增】所有 64 mask_id 的完整硬件配置定义、32-bit 字段值、测试用例** |
| [MASK_CAPACITY_ANALYSIS.md](MASK_CAPACITY_ANALYSIS.md) | §1-5 | pkt_type 字段分析、容量规划、26 核心掩码推荐 |
| 01_L1L2L3_MASTER_SPEC.md | §5.2.3、§6.1 | 掩码表内存位置、mask_id 范围、寻址公式 |
| l3_detail/04_L3_DETAILED_DESIGN.md | §2.2、§4 | L3 规则格式 (rule[25:20] mask_id 字段)、匹配公式 |
| 10_PARSER_FIELD_EXTRACTION_SPEC.md | §2-3 | 报文字段提取，packet_key 生成 |
| 07_FOOLPROOF_AND_VALIDATION.md | §2.3、§3.2 | RC 掩码配置检查、诊断方法 |
| 08_CAPACITY_AND_PERFORMANCE.md | §2.3 | 掩码表容量计算（16KB）、性能对标 |
| RC 配置系统（外部） | — | 掩码值的具体策略与版本控制 |

---

**文档版本**：v2.1（**32-bit 粒度**，mask_id 0-63 灵活配置，**硬件配置完整定义**）

**最后更新**：2026-03-26

**修改历史**：
- v1.0 (旧): 16bit 粒度，按 pkt_support_id 固定掩码 ❌ 
- v2.0 (中间): 32-bit 粒度概念，但缺硬件配置 ⚠️ 
- v2.1 (当前): ✅ **32-bit 粒度完全确认，所有 64 mask_id 硬件配置完整**

**文档结束**
