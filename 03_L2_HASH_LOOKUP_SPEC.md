# OVS Offload L2 Hash 查表设计规范

**版本**：v2.0  
**日期**：2026-03-26  
**参考**：01_L1L2L3_MASTER_SPEC.md §4  

---

## 1. L2 职责

L2 通过 **CRC32C hash + 开放寻址** 快速定位规则条目在 L3 规则区的位置。

**核心特性**：
- 装载因子 0.38（100k/262k）
- 平均探针 1.6 次
- 线速转发 24.41 Mpps @256B

---

## 2. L1 级跳转表（一级表）

### 2.1 结构

| 参数 | 值 |
|-----|-----|
| 地址宽度 | 16 bit |
| 项数 | 64K（2^16） |
| 项宽度 | 4 字节 |
| 总大小 | 256 KB |

### 2.2 表项格式（32bit）

```
[31]      valid          - 1=该 schema 有规则；0=未配置
[30:8]    bucket_head    - 规则入口在二级表的字节偏移（23bit）
[7:0]     reserved       - 保留
```

### 2.3 寻址

```
l1_addr = MASK_TABLE_BASE + (schema_id << 2)
        = mem_base + 3.5KB + schema_id × 4

rule_entry_base = mem_base + 259.5KB
bucket_addr = rule_entry_base + bucket_head
```

---

## 3. L2 Hash 表（开放寻址）

### 3.1 设计参数

| 参数 | 值 |
|-----|-----|
| 槽位总数 N | 262144 = 2^18 |
| 槽位大小 | 8 字节 |
| 总内存 | 2.0 MB |
| Hash 函数 | CRC32C（多项式 0x1EDC6F41） |
| 探针方式 | 线性 |
| 探针上限 K | 16 |

### 3.2 L2 Slot 结构（8B）

```
[15:0]   fp             - Fingerprint（16bit）
[32:16]  entry_index    - L3 条目索引（17bit）
[34:33]  region_id      - 规则区编号（2bit，0-3）
[36:35]  state          - 槽状态（2bit）
[63:37]  reserved       - 保留（27bit）
```

**状态定义**：
- 00 = empty：空槽
- 01 = tombstone：已删除标记
- 10 = updating：更新中
- 11 = valid：有效规则

### 3.2A L2 桶指针与 L3 成员块元数据

L2 在把 `hash -> pos` 解析成可供 L3 读取的入口时，不能只返回 `entry_index/region_id`，还必须隐含或显式提供“当前 L3 成员块是否可读、成员按什么格式解释”。

推荐每个有效 bucket 至少具备以下元数据：

```
L2_BUCKET_META {
  bucket_state:2      - empty / blocked / updating / valid
  entry_index:17      - L3 桶头成员索引
  region_id:2         - 当前成员块所在 region
  l3_entry_size:N     - 当前 region 对应成员块大小
  l3_format_id:M      - 当前成员块解释格式（可由 schema_id/key_build_id 派生）
}
```

约束：

- `bucket_state != valid` 时，L3 **不得发起规则读取**
- `l3_entry_size` 用于决定 `next_fd_ptr` 的地址步长
- `l3_format_id` 用于决定当前 L3 规则条如何解释 `key_len/match_value/action`
- `entry_index/region_id/l3_entry_size/l3_format_id` 必须来自同一已提交版本，不允许跨版本混搭

### 3.3 Hash 输入（必须定长）

```
buf = rss_hash_fields || mix_le32

rss_hash_fields：由 schema_id 唯一确定，固定长
mix：[profile_id(16) | hash_seed(16)]
```

### 3.4 Hash 计算

```
H_slot = CRC32C(buf)
idx0 = H_slot & 0x3FFFF              // 18bit mask
fp = (H_slot >> 16) & 0xFFFF

probe[i] = (idx0 + i) % 262144       // 线性探测
```

### 3.5 查表算法

```
1. 计算 idx0, fp
2. LOOP (i=0..K-1):
     slot = L2[idx0 + i]
     IF slot.state == empty: RETURN MISS
     IF slot.state == updating OR slot.state == tombstone:
       CONTINUE
     IF slot.state == valid AND slot.fp == fp:
       读取 bucket_meta
       IF bucket_meta.bucket_state != valid:
         RETURN MISS_OR_RETRY
       RETURN (slot.entry_index, slot.region_id,
               bucket_meta.l3_entry_size, bucket_meta.l3_format_id)
3. RETURN MISS
```

### 3.6 下表编程状态阻止读取

RC 在装载/搬迁某个 L2 bucket 对应的 L3 成员块时，应先把该 bucket 标记为 `updating` 或 `blocked`，完成 L3 写入和元数据提交后，再原子切换到 `valid`。

推荐流程：

1. RC 标记 `bucket_state = updating`
2. 完成 L3 成员块写入
3. 写入 `entry_index/region_id/l3_entry_size/l3_format_id`
4. 最后原子提交 `bucket_state = valid`

数据面约束：

- 当 `bucket_state != valid` 时，L3 不得读取该 bucket 指向的成员块
- 可选策略为 `MISS`、`RETRY` 或 `fallback`，但不允许“带着不完整元数据继续读 L3”

---

## 4. 性能指标

| 指标 | 值 |
|-----|------|
| 装载因子 | h = 0.38 |
| 平均探针次数 | 1.6 |
| 探针分布 | 62%@1, 23%@2, 10%@3, 5%@4-8 |
| 吞吐量 | 24.41 Mpps @256B |
| Miss 率 | <0.01% |

---

## 5. 关键约束

🔴 **MUST 1**：CRC32C 多项式与端序 RC/RISC-V 一致
- 多项式：0x1EDC6F41
- 端序：小端（LE）

🔴 **MUST 2**：Probe 序列必须线性一致
- 违反后果：规则无法查到

🔴 **MUST 3**：Hash 输入必须定长
- 同 schema_id 的所有规则用同一长度

🟡 **SHOULD**：装载因子 ≤0.4，维持平均探针 ≤2 次

---

**本规范与 01_MASTER_SPEC.md §4 对应**
