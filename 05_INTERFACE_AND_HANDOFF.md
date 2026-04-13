# OVS Offload L1/L2/L3 接口与信息交递规范

**版本**：v2.0  
**日期**：2026-03-26  
**参考**：01_L1L2L3_MASTER_SPEC.md §8  

---

## 1. L1 → L2 接口

### 1.1 信号定义

```
L1_OUTPUT {
  l1_hit:1        - 1=命中；0=miss→RSS fallback
  hash_seed:16    - 域隔离种子
  schema_id:16    - full_key 族索引 (0x1000-0x1023)
  key_build_id:8  - 键组装微程序（可选）
  rss_mode:4      - 0=RSS(F) / 1=FD(H)
  [其它预留]
}
```

### 1.2 L2 期望操作

1. 若 l1_hit=0，跳转 RSS fallback，**不进行** L2/L3 查表
2. 若 l1_hit=1，继续 L2 查表，使用 hash_seed 参与 mix 计算

### 1.3 时序

- L1 输出延迟：≤2 周期（表访问 + mux）
- L2 可在下一周期开始 hash 计算

---

## 2. L2 → L3 接口

### 2.1 信号定义

```
L2_OUTPUT {
  fp:16            - 指纹（已在 L2 比对）
  entry_index:17   - L3 条目索引 (0-131071)
  region_id:2      - 规则区编号 (0-3)
  slot_state:2     - L2 slot 状态 (valid=11b)
  bucket_state:2   - 当前 bucket 是否允许读 L3 (valid / updating / blocked)
  l3_entry_size:8  - 当前 L3 成员块大小
  l3_format_id:8   - 当前 L3 成员块格式标识
}
```

### 2.2 L3 地址计算

```
rule_addr = region_base[region_id] + entry_index × region_size[region_id]

例：region_id=1, entry_index=1000
  rule_addr = 0x35DC0 + 1000 × 64
            = mem_base + 226752
```

### 2.3 L3 读操作流程

1. 校验 `slot_state == valid`
2. 校验 `bucket_state == valid`
3. 依据 `region_id + l3_entry_size + l3_format_id` 计算并解释当前 L3 成员块
4. 读取规则条
5. 校对 valid 标志
6. 提取 key_len 与 match_value
7. 从掩码表读取对应 `mask_id` 的 mask
8. 执行匹配公式：(packet_key & mask) == match_value

---

## 3. L3 → 动作执行接口

### 3.1 信号定义

```
L3_RESULT {
  matched:1           - 1=匹配成功；0=fail
  rule_ref:32         - 匹配规则的全局 ID
  action:14 byte      - 转发/修改/drop/tunnel 动作
}
```

### 3.2 动作执行（RISC-V/ACE）

- 若 matched=1，应用 action 到数据帧
- 若 matched=0 且有后续规则，跟随 next_fd_ptr 继续匹配
- 若 matched=0 且无后续，进入 miss 处理（drop/RSS/flood）

---

## 4. 错误处理

| 情况 | 处理方式 |
|-----|---------|
| L1 miss | 转 RSS fallback，不进行 L2/L3 |
| L2 miss | 报 miss，进入 CPU fallback |
| L2 bucket updating/blocked | 阻止 L3 读取，按 miss/retry/fallback 策略处理 |
| L3 miss（无后续） | 报 miss，执行 miss action |
| L3 超时（链无限） | Watchdog 中断，报错 |

---

## 5. 时序设计

```
周期 0：Parser 输出 pkt_support_id
周期 1：L1 表答应 → schema_id
周期 2：L2 hash 计算开始
周期 3-4：L2 槽读取与 probe
周期 5：L3 地址已知，开始读规则
周期 6：规则数据返回
周期 7：匹配完成，action 下发
周期 8：动作执行
```

总延迟：~8 周期（可流水线优化至 4-5 周期）

---

**本规范与 01_MASTER_SPEC.md §8 对应**
