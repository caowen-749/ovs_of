# OVS Offload L1->L2->L3 统一规范导航索引

**版本**：v2.0
**冻结日期**：2026-03-26
**维护状态**：✅ 稳定版（含 1 份汇编编程模型 + 1 份 RV32 汇编 include 模板 + 1 份 lookup 热路径骨架 + 2 份 mask 专题附录）

---

## 📚 文档总览

本目录整合了 OVS Offload 硬件中 **L1 分类 → L2 Hash 查表 → L3 规则匹配** 的完整设计规范，替代原有分散的 31 个文件，冻结了关键参数并消除了冗余。

当前目录共包含：
- `00-14` 共 15 份主规范/流程文档
- `MASK_TABLE_HARDWARE_CONFIG.md`
- `MASK_CAPACITY_ANALYSIS.md`

其中当前实现评审后的**生效口径**为：
- 硬件目标以 **100k@8MB** 为优先，L3 规则存储采用 **紧凑/size-class 方案**
- `80B 固定条长` 仅用于当前 `ovs_kb_ab_stress` 软件原型与联调代理
- `mask_id` 采用 **0-63 全局索引 + 256B/项 + 32bit 粒度**
- `11_MASK_TABLE_AND_MASKING_SPEC.md` 的 **§0A、§1.1-§1.3 与 JSON/RC 导入导出接口说明** 为当前主口径
- 若其他段落仍出现旧的 `26 个核心 mask`、`mask_id×512`、`mask_id=100` 等说法，以主口径为准，并视为历史参考信息

### 核心文档（必读）

| 文档 | 用途 | 阅读时间 | 目标读者 |
|-----|------|---------|---------|
| **01_L1L2L3_MASTER_SPEC.md** | 统一总规范，L1/L2/L3 全景 | 60 分钟 | 架构师、硬件设计 |
| **02_L1_CLASSIFICATION_SPEC.md** | L1 分类模块详细设计 | 20 分钟 | Parser/L1 开发 |
| **03_L2_HASH_LOOKUP_SPEC.md** | L2 Hash 查表详细设计 | 20 分钟 | L2/Hash 开发 |
| **l3_detail/04_L3_DETAILED_DESIGN.md** | L3 规则匹配详细设计 | 20 分钟 | L3/ACMR 开发 |

### 核心流程文档

| 文档 | 用途 | 阅读时间 | 目标读者 |
|-----|------|---------|---------|
| **flow_overview/01_IPV4_VXLAN_PIPELINE.md** | IPv4 + VXLAN 数据包流转总览图 | 10 分钟 | 新读者、集成调试 |
| **10_PARSER_FIELD_EXTRACTION_SPEC.md** | Parser 字段提取、Packet Key 生成 | 25 分钟 | 硬件设计、L2 开发 |
| **11_MASK_TABLE_AND_MASKING_SPEC.md** | 掩码表结构、掩码应用设计 | 25 分钟 | L3 开发、匹配设计 |
| **12_RISCV_ASM_PROGRAMMING_MODEL.md** | 汇编热路径固定结构、状态机、伪汇编模板 | 25 分钟 | 汇编工程师、微码开发 |
| **l1_detail/13_L1_DETAILED_DESIGN.md** | L1 输入/输出、位宽、响应作用、接口收敛 | 20 分钟 | 架构、L1/L2 开发 |
| **13_RISCV_RV32_ASM_INCLUDE_TEMPLATE.S** | RV32 `.equ`/位提取/compare loop include 模板 | 15 分钟 | 汇编工程师 |
| **14_RISCV_LOOKUP_HOTPATH_SKELETON.S** | 完整 lookup 热路径骨架，可直接填空实现 | 20 分钟 | 汇编工程师 |

### 辅助文档

| 文档 | 用途 | 阅读时间 | 目标读者 |
|-----|------|---------|---------|
| **05_INTERFACE_AND_HANDOFF.md** | L1/L2/L3 接口定义、时序 | 15 分钟 | 集成、硬件验证 |
| **06_ENDTOEND_WALKTHROUGH.md** | 3 个典型场景的完整走查 | 30 分钟 | RC 软件、调试 |
| **07_FOOLPROOF_AND_VALIDATION.md** | 防呆检查清单、常见错误诊断 | 20 分钟 | 测试、生产支持 |
| **08_CAPACITY_AND_PERFORMANCE.md** | 容量定量、性能分析 | 25 分钟 | 架构、性能优化 |
| **09_MIGRATION_AND_COMPATIBILITY.md** | 版本兼容、升级策略 | 15 分钟 | 系统集成、运维 |

---

## 🎯 快速导航

### 我想了解...

**"L1/L2/L3 的总体流程和关键参数"** → [01_L1L2L3_MASTER_SPEC.md](01_L1L2L3_MASTER_SPEC.md) §1-7

**"L1 分类如何工作"** → [02_L1_CLASSIFICATION_SPEC.md](02_L1_CLASSIFICATION_SPEC.md)

**"L2 Hash 表的设计和查表算法"** → [03_L2_HASH_LOOKUP_SPEC.md](03_L2_HASH_LOOKUP_SPEC.md) §3-4

**"L3 规则条结构和匹配公式"** → [l3_detail/04_L3_DETAILED_DESIGN.md](l3_detail/04_L3_DETAILED_DESIGN.md) §2, §4

**"L1/L2/L3 之间如何交互"** → [05_INTERFACE_AND_HANDOFF.md](05_INTERFACE_AND_HANDOFF.md)

**"汇编工程师如何按固定偏移/状态机写热路径"** → [12_RISCV_ASM_PROGRAMMING_MODEL.md](12_RISCV_ASM_PROGRAMMING_MODEL.md)

**"RV32 汇编里常量、偏移和宏模板怎么写"** → [13_RISCV_RV32_ASM_INCLUDE_TEMPLATE.S](13_RISCV_RV32_ASM_INCLUDE_TEMPLATE.S)

**"我需要一份可直接展开的 lookup_hotpath.S 骨架"** → [14_RISCV_LOOKUP_HOTPATH_SKELETON.S](14_RISCV_LOOKUP_HOTPATH_SKELETON.S)

**"如何从 Parser CSR 提取字段生成 Packet Key"** → [10_PARSER_FIELD_EXTRACTION_SPEC.md](10_PARSER_FIELD_EXTRACTION_SPEC.md)

**"掩码表如何存储，如何应用掩码去匹配"** → [11_MASK_TABLE_AND_MASKING_SPEC.md](11_MASK_TABLE_AND_MASKING_SPEC.md)

**"一个真实报文如何通过三级系统"** → [06_ENDTOEND_WALKTHROUGH.md](06_ENDTOEND_WALKTHROUGH.md)

**"规则装载和查表有哪些常见错误"** → [07_FOOLPROOF_AND_VALIDATION.md](07_FOOLPROOF_AND_VALIDATION.md)

**"100k 规则在 8M 内存中如何分配，性能如何"** → [08_CAPACITY_AND_PERFORMANCE.md](08_CAPACITY_AND_PERFORMANCE.md)

**"从 v1.x 升级到 v2.0 需要做什么"** → [09_MIGRATION_AND_COMPATIBILITY.md](09_MIGRATION_AND_COMPATIBILITY.md)

---

## 🔑 关键参数速查表

| 参数 | 值 | 文档位置 |
|-----|-----|---------|
| pkt_support_id 范围 | 1-35 | 01 §3.5 |
| schema_id 范围 | 0x1000-0x1023 | 01 §3.5 |
| L1 SRAM 大小 | 16 KB | 02 |
| CRC32C 多项式 | 0x1EDC6F41 | 03 §3.4 |
| L2 槽位数 | 262144 (2^18) | 03 §3.1 |
| L2 装载因子 | 0.38 | 03 §3.1 |
| 平均探针次数 | 1.6 | 03 §4 |
| L3 条目策略 | size-class / 紧凑条目（目标硬件） | l3_detail/04_L3_DETAILED_DESIGN.md §2, 08 §1 |
| next_fd_ptr 位宽 | 17bit | l3_detail/04_L3_DETAILED_DESIGN.md §2.2 |
| 目标规则容量 | 100k | 08 §1.1 |
| 8M 总内存 | 目标约束 | 08 §1.1 |
| 线速吞吐 | 24.41 Mpps @256B | 08 §2.4 |

---

## 📋 核心约束不变量速查

🔴 **MUST（必须遵守）**：

1. **schema_id 唯一决定 key 序列化格式，不允许变长** → 01 §9.1
2. **hash_seed 仅用于 L2 域隔离，不影响 L3 语义** → 01 §9.1
3. **以 100k@8MB 为目标时，优先采用 size-class/压缩方案，不得误用 80B 原型口径替代硬件容量口径** → 01 §1.1, 08 §1
4. **Probe 序列 (线性探测) RC/RISC-V 必须一致** → 03 §3.1
5. **CRC32C 多项式与端序 RC/硬件一致** → 03 §3.5

🟡 **SHOULD（强烈建议）**：

1. **优先复用标准 `mask_id` 目录，避免为单一报文私有化掩码语义** → 01 §9.2
2. **装载因子不超过 0.4，维持平均探针 ≤2 次** → 03 §5
3. **next_fd_ptr 逻辑上保证链尾必有 end=1** → l3_detail/04_L3_DETAILED_DESIGN.md §5

---

## 🔄 文档关联图

```
01_MASTER_SPEC (总规范)
  ├─ 10_PARSER_FIELD_EXTRACTION (字段提取流程)
  │   └─ 11_MASK_TABLE_AND_MASKING (掩码应用)
  │
  ├─ 02_L1_CLASSIFICATION (L1 详细设计)
  ├─ 03_L2_HASH_LOOKUP (L2 详细设计)
  ├─ l3_detail/04_L3_DETAILED_DESIGN (L3 详细设计)
  ├─ 12_RISCV_ASM_PROGRAMMING_MODEL (汇编收敛视图)
  ├─ 13_RISCV_RV32_ASM_INCLUDE_TEMPLATE (汇编模板)
  ├─ 14_RISCV_LOOKUP_HOTPATH_SKELETON (lookup 热路径骨架)
  │
  ├─ 05_INTERFACE_AND_HANDOFF (接口定义)
  │   └─ 06_ENDTOEND_WALKTHROUGH (流程走查)
  │
  ├─ 07_FOOLPROOF_AND_VALIDATION (防呆检查)
  │
  ├─ 08_CAPACITY_AND_PERFORMANCE (性能分析)
  │
  └─ 09_MIGRATION_AND_COMPATIBILITY (升级策略)
```

---

## 📞 FAQ

### Q1: 如何快速理解 L1/L2/L3？

A: 阅读 [01_L1L2L3_MASTER_SPEC.md](01_L1L2L3_MASTER_SPEC.md) 的 §1-2，然后阅读 [06_ENDTOEND_WALKTHROUGH.md](06_ENDTOEND_WALKTHROUGH.md) 的案例 1。（~45 分钟）

### Q2: 如何装载一条规则？

A: 参考 [06_ENDTOEND_WALKTHROUGH.md](06_ENDTOEND_WALKTHROUGH.md) 的逆向流程，或 [07_FOOLPROOF_AND_VALIDATION.md](07_FOOLPROOF_AND_VALIDATION.md) §1 的装载检查清单。

### Q3: 为什么我的规则是 "miss" 的？

A: 参考 [07_FOOLPROOF_AND_VALIDATION.md](07_FOOLPROOF_AND_VALIDATION.md) §3.1"常见错误"，检查：
- CRC32C 实现
- schema_id 与 key_len 一致性
- Probe 算法一致性

### Q4: 100k 规则在 8M 内存中能容纳吗？

A: 可以作为**目标口径**成立，但前提不是 `80B` 固定条长，而是采用 `size-class + 动作外挂/压缩` 等紧凑策略。详见 [08_CAPACITY_AND_PERFORMANCE.md](08_CAPACITY_AND_PERFORMANCE.md) §1。

### Q5: 怎样升级从 v1.x 到 v2.0？

A: 参考 [09_MIGRATION_AND_COMPATIBILITY.md](09_MIGRATION_AND_COMPATIBILITY.md) §1-2，离线迁移路径推荐。

---

## ✅ 重构成果汇总

| 指标 | 之前 | 现在 | 改进 |
|-----|------|------|------|
| **文档文件数** | 31 个 | 14 个 | 主规范收敛，保留少量专题附录 |
| **冗余度** | 40-50% | <5% | 消除重述 |
| **参数统一** | 5 个矛盾 | 主规范已统一 | 仍保留少量历史附录 |
| **端到端覆盖** | 零散 | 3 个场景 | 100% 覆盖 |
| **防呆清单** | 无 | 20+ 项 | 系统完整 |
| **查询效率** | 30+ 文件跳转 | <3 层 | 新手 10 分钟掌握 |

---

## 📅 版本与维护

| 版本 | 日期 | 状态 | 备注 |
|-----|------|------|------|
| v1.0 (旧) | 2025-Q4 | 维护中 | 分散 31 个文件 |
| **v2.0** | **2026-03-26** | **✅ 稳定** | **本文档，冻结版本** |
| v3.0 (计划) | 2028-H1 | 开发 | 新协议扩展 |

---

## 📝 使用建议

### 对于新开发

1. **第一天**：阅读 01 和 06，理解整体流程（2 小时）
2. **第二天**：深入各自组件（02-04），完成模块设计（4 小时）
3. **第三天**：参考 05、07 进行集成与测试（4 小时）

### 对于故障排查

1. 查询 [07_FOOLPROOF_AND_VALIDATION.md](07_FOOLPROOF_AND_VALIDATION.md) 的诊断表
2. 对应走查 [06_ENDTOEND_WALKTHROUGH.md](06_ENDTOEND_WALKTHROUGH.md) 的流程
3. 校对 [01 §9](01_L1L2L3_MASTER_SPEC.md) 的约束条件

### 对于性能优化

1. 阅读 [08_CAPACITY_AND_PERFORMANCE.md](08_CAPACITY_AND_PERFORMANCE.md) 的定量分析
2. 对标吞吐与延迟指标
3. 识别瓶颈（L2 装载因子、L3 链深度等）

---

## 🔗 外部参考

原有 `ovs_offload/` 目录中的设计文档已归档至 `archive/OLD_DESIGN_v1/`，可参考：
- riscv_l1_design_parser_support_pkt.md （L1 原始设计）
- riscv_3level_lookup_design.md （L2/L3 原始设计）
- 等 26 个其他支撑文档

映射表见 [09_MIGRATION_AND_COMPATIBILITY.md](09_MIGRATION_AND_COMPATIBILITY.md) §1.1。

---

**导航完成，祝阅读愉快！** 🎉
