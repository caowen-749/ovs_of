# OVS Offload L1 详细方案设计

**版本**：v2.0  
**日期**：2026-04-11  
**参考**：[../01_L1L2L3_MASTER_SPEC.md](../01_L1L2L3_MASTER_SPEC.md) §3、[../05_INTERFACE_AND_HANDOFF.md](../05_INTERFACE_AND_HANDOFF.md) §1、[../10_PARSER_FIELD_EXTRACTION_SPEC.md](../10_PARSER_FIELD_EXTRACTION_SPEC.md) §0-§4  

---

## 1. L1 的职责边界

L1 的目标不是做最终规则匹配，而是把 Parser 输出的报文上下文，收敛成后续 L2/L3 可稳定消费的分类结果。

L1 负责四件事：

1. **分类**：把 `pkt_support_id + port_id` 映射到唯一 `schema_id`
2. **异常归一**：把 `parse_err` 归到固定异常 schema
3. **模板选择**：给出 `key_build_id`，决定 packet key 组装模板
4. **域隔离**：给出 `hash_seed`，供 L2 做 hash 分域

L1 的输出必须满足以下原则：

- `schema_id` 唯一决定 key 序列化格式
- 同一 `schema_id` 下的 key 长度必须固定
- 缺失字段补 0，不允许因为报文变化导致变长
- `l1_hit=0` 时不进入 L2/L3，直接 fallback

---

## 2. L1 输入字段、位宽及作用

### 2.1 输入总览

| 字段 | 位宽 | 来源 | 作用 |
|---|---:|---|---|
| `pkt_support_id` | 6 bit | Parser | 报文类型分类号，决定 schema 族 |
| `port_id` | 5 bit | Parser | 入端口号，用于 per-port 分类 |
| `parse_err` | 2 bit | Parser | 异常归类输入 |
| `Parser CSR` | 32 × 64 bit | Parser | 原始字段池，用于 key 组装 |

### 2.2 `pkt_support_id`

- 位宽：`6 bit`
- 作用：标识报文类型
- 当前有效范围：`1-35`
- `0` 保留
- L1 以它为主键，映射出 `schema_id = 0x1000 | pkt_support_id`

### 2.3 `port_id`

- 位宽：`5 bit`
- 作用：表示入端口
- 不是单纯统计字段，而是参与分类映射
- 同一 `pkt_support_id` 在不同 `port_id` 上可以落到不同 schema

### 2.4 `parse_err`

- 位宽：`2 bit`
- 作用：把异常报文归类到固定 schema
- 当前处理规则：
  - `parse_err == 1` -> `pkt_support_id := 9`
  - `parse_err == 2` -> `pkt_support_id := 10`
  - 其他 -> 保持原值

### 2.5 `Parser CSR`

- 不是单一字段，而是字段寄存器池
- 作用是为后续 key 组装提供原始字段值
- 位置和字段拆分规则见 [../10_PARSER_FIELD_EXTRACTION_SPEC.md](../10_PARSER_FIELD_EXTRACTION_SPEC.md)

---

## 3. L1 输出字段、位宽及响应作用

### 3.1 输出总览

L1 输出在主规范里定义为 64bit 表项：

| 字段 | 位宽 | 响应作用 |
|---|---:|---|
| `l1_hit` | 1 bit | 决定是否继续进入 L2 |
| `rsv` | 15 bit | 预留 / ECC / 版本位 |
| `hash_seed` | 16 bit | L2 hash 域隔离种子 |
| `schema_id` | 16 bit | 决定 key 序列化格式 |
| `key_build_id` | 8 bit 或 6 bit | 决定 key 组装模板 |
| `rss_mode` | 4 bit | 决定 RSS / FD / 双段路径 |
| `hash_domain` | 4 bit | 冗余 / 调试信息 |

### 3.2 `l1_hit`

- 位宽：`1 bit`
- 语义：
  - `1`：命中 L1 表，继续 L2
  - `0`：miss，走 RSS / CPU fallback
- 响应作用：
  - 决定后续路径是否继续
  - 是 L1 的门闸位

### 3.3 `rsv`

- 位宽：`15 bit`
- 用途：保留给 ECC、版本、冗余控制
- 不参与正常业务语义

### 3.4 `hash_seed`

- 位宽：`16 bit`
- 用途：L2 域隔离
- 响应作用：
  - 同一 `schema_id` 的不同域可使用不同 hash 结果
  - 不改变 L3 匹配语义

### 3.5 `schema_id`

- 位宽：`16 bit`
- 统一公式：`schema_id = 0x1000 | pkt_support_id`
- 响应作用：
  - 决定后续 key 的字段集合
  - 决定字段顺序、总长度、对齐规则、端序
  - 也是 L2/L3 的语义锚点

### 3.6 `key_build_id`

- 文档口径：
  - 主文档中有 `8 bit 可选` 的表述
  - 详细设计已收敛为 `6 bit` 模板编号
- 建议实现口径：
  - **内部按 6 bit 使用**
  - 若外部保留 8 bit 表示，只使用低 6 bit
- 响应作用：
  - 告诉 RISC-V / 片内逻辑用哪套模板拼 key

### 3.7 `rss_mode`

- 位宽：`4 bit`
- 响应作用：
  - 指示当前路径属于 RSS、FD 或双段模式
  - 影响 key 拼装和后续路径选择

### 3.8 `hash_domain`

- 位宽：`4 bit`
- 用途：调试 / 冗余域区分
- 一般不作为业务核心字段

---

## 4. L1 表项结构与容量

### 4.1 表项位定义

```text
[63]     l1_hit
[62:48]  rsv
[47:32]  hash_seed
[31:16]  schema_id
[15:8]   key_build_id
[7:4]    rss_mode
[3:0]    hash_domain
```

### 4.2 SRAM 配置

- 基线大小：`16KB`
- 表项数：`512-1024`
- 寻址公式：`l1_idx = (port_id << 6) | pkt_support_id`
- 接口形式：双口 SRAM 或寄存器表
- 更新策略：支持 RC 热配置

### 4.3 表项响应逻辑

1. 读入 `(port_id, pkt_support_id)`
2. 定位 L1 表项
3. 若 `l1_hit=0`，直接 fallback
4. 若 `l1_hit=1`，输出 `schema_id / hash_seed / key_build_id`
5. 后续进入 L2 hash 查表

---

## 5. 异常处理与归类策略

### 5.1 `parse_err` 归类

```c
if (parse_err == 1)
    pkt_support_id = 9;
else if (parse_err == 2)
    pkt_support_id = 10;
else
    pkt_support_id = 原值;
```

### 5.2 设计目的

- 避免异常包破坏后续 key 语义
- 保持数据面路径确定性
- 方便测试和统计闭环

---

## 6. 与 Parser / L2 / L3 的接口关系

### 6.1 与 Parser 的关系

- Parser 负责把字段写入 CSR
- L1 负责决定哪套字段组装模板生效
- L1 不改变 Parser 的字段硬件布局

### 6.2 与 L2 的关系

- L1 输出 `schema_id + hash_seed`
- L2 用 `schema_id` 决定 key 序列化规则
- L2 用 `hash_seed` 做域隔离
- `l1_hit=0` 时不进入 L2

### 6.3 与 L3 的关系

- L1 不直接参与匹配
- L1 只确定后续 L3 所需的 key 语义
- L3 依赖 L1 输出保证匹配公式稳定

---

## 7. 关键不变量

1. `schema_id` 唯一决定 key 序列化格式
2. 同一 `schema_id` 下的 key 长度必须固定
3. 缺失字段必须补 0
4. `l1_hit=0` 时不进入 L2/L3
5. `hash_seed` 只影响 L2 hash 域，不改变 L3 语义
6. 新 schema 只能在既有 CSR 字段组合内定义

---

## 8. 建议的实现收敛口径

建议把 L1 收敛成四个子功能：

1. **分类映射**：`pkt_support_id + port_id -> schema_id`
2. **异常归一**：`parse_err -> 异常 pkt_support_id`
3. **模板选择**：`schema_id -> key_build_id`
4. **域隔离**：`hash_seed -> L2 hash 域`

这样可以保证：

- L1 逻辑简单
- L2 hash 口径稳定
- L3 匹配语义固定
- Parser CSR 布局不需要动态改动
