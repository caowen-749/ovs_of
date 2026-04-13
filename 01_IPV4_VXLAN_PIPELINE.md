# IPv4 + VXLAN 数据包流转总览

**范围**：Parser → L1 → L2 → L3 → 动作执行  
**示例**：`IPv4 + VXLAN + inner IPv4/TCP`

---

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ 输入报文                                                                     │
│ 以太网头 | Outer IPv4 | UDP | VXLAN | Inner IPv4 | TCP | Payload             │
│                                                                              │
│ 关键信息：                                                                   │
│ - outer_sip / outer_dip                                                     │
│ - VNI                                                                       │
│ - inner_sip / inner_dip                                                     │
│ - inner_sport / inner_dport                                                 │
└──────────────────────────────────────────────────────────────────────────────┘
                                      │
                                      ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ Parser                                                                       │
│ - 识别 pkt_support_id = 11 (VXLAN)                                           │
│ - 提取字段到 CSR                                                             │
│   CSR[0]=outer_sip, CSR[1]=outer_dip, CSR[2]=VNI                             │
│   CSR[3]=inner_sip, CSR[4]=inner_dip, CSR[5]=sport, CSR[6]=dport             │
└──────────────────────────────────────────────────────────────────────────────┘
                                      │
                                      ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ L1 分类                                                                      │
│ - port_id + pkt_support_id → schema_id                                       │
│ - 输出 l1_hit / schema_id / hash_seed / key_build_id                         │
│ - 例：schema_id = 0x100B (SC_TUNNEL_VXLAN)                                   │
└──────────────────────────────────────────────────────────────────────────────┘
                                      │
                                      ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ L2 Hash 查表                                                                 │
│ - 按 schema_id + key_build_id 拼接定长 rss_fields                             │
│ - rss_fields = [outer_sip, outer_dip, VNI, inner_sip, inner_dip, sport, dport] │
│ - 追加 mix_le32 = [profile_id | hash_seed]                                   │
│ - CRC32C → idx0 / fp                                                         │
│ - 线性探针 → entry_index / region_id / l3_entry_size / l3_format_id         │
└──────────────────────────────────────────────────────────────────────────────┘
                                      │
                                      ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ L3 规则匹配                                                                  │
│ - 按 region_id + entry_index 计算规则地址                                     │
│ - 读 rule[0:79] / key_len / match_value / action                             │
│ - 执行 (packet_key & mask) == match_value                                    │
│ - 命中则返回 matched_rule_ref / action                                       │
└──────────────────────────────────────────────────────────────────────────────┘
                                      │
                                      ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ 动作执行                                                                     │
│ - VXLAN 转发 / 解封 / 改写 / drop / miss fallback                             │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 对应走查

完整字段和每一步计算可继续参考：
- [../06_ENDTOEND_WALKTHROUGH.md](../06_ENDTOEND_WALKTHROUGH.md)

