# OVS Offload L1->L2->L3 端到端流程走查

**版本**：v2.0  
**日期**：2026-03-26  
**参考**：01_L1L2L3_MASTER_SPEC.md §2  

---

## 总览图：IPv4 + VXLAN 数据包流转

总览图已单独抽到 [flow_overview/01_IPV4_VXLAN_PIPELINE.md](flow_overview/01_IPV4_VXLAN_PIPELINE.md)。

这份走查文档继续保留逐步跟踪和字段级示例，方便按步骤阅读。

---

## 案例 1：IPv4 + TCP + VXLAN（标准隧道）

### 输入报文

```
以太网头 | IP(外) | UDP | VXLAN | IP(内) | TCP | 数据

MAC src=aa:bb:cc:dd:ee:01
MAC dst=aa:bb:cc:dd:ee:02
Outer IP src=192.168.1.100
Outer IP dst=10.0.0.1
Inner IP src=172.16.0.1
Inner IP dst=172.16.0.2
Inner TCP sport=8080
Inner TCP dport=443
VNI=100
```

### 逐步跟踪

**Step 1：Parser 分类**
```
Parser 识别报文结构 → pkt_support_id = 11 (VXLAN)
port_id = 0 (GigabitEthernet 0/0/0)
parse_err = 0 (正常)

提取字段到 CSR：
  CSR[0] = outer_sip = 192.168.1.100
  CSR[1] = outer_dip = 10.0.0.1
  CSR[2] = VNI = 100
  CSR[3] = inner_sip = 172.16.0.1
  CSR[4] = inner_dip = 172.16.0.2
  CSR[5] = sport = 8080
  CSR[6] = dport = 443
```

**Step 2：L1 分类**
```
l1_idx = (port_id << 6) | pkt_support_id
       = (0 << 6) | 11
       = 11

L1[11] 读出：
  l1_hit = 1
  schema_id = 0x1000 | 11 = 0x100B (SC_TUNNEL_VXLAN)
  hash_seed = 0x1234 (配置值)
  rss_mode = 1 (FD)
```

**Step 3：L2 Hash 计算**
```
按 schema_id=0x100B 获取序列化格式：
  rss_fields = [outer_sip, outer_dip, VNI, inner_sip, inner_dip, sport, dport]
             = [192.168.1.100(4), 10.0.0.1(4), 100(4), 172.16.0.1(4), 
                172.16.0.2(4), 8080(2), 443(2)]
             = 28 字节（定长）

mix = profile_id(0) | (hash_seed(0x1234) << 16)
    = 0x12340000

buf = [outer_sip, outer_dip, VNI, inner_sip, inner_dip, sport, dport] || mix
    = 28B + 4B = 32B (定长)

H_slot = CRC32C(buf, init=0) = 0xABCD1234

idx0 = 0xABCD1234 & 0x3FFFF = 0xCD1234 & 0x3FFFF = 0x0D1234 = 862772
fp = (0xABCD1234 >> 16) & 0xFFFF = 0xABCD
```

**Step 4：L2 Probe**
```
probe[0] = 862772
L2[862772] 读出：
  state = 11 (valid)
  fp = 0xABCD ✓ 匹配
  entry_index = 5000
  region_id = 1 (64B 区)
```

**Step 5：L3 地址计算与读取**
```
rule_addr = 0x360000 + 5000 × 64
          = 0x360000 + 320000
          = mem_base + 0x4ED200

Rule[0:79]：
  字节 [0:7]   链接与控制：next_fd_ptr=0, end=1, valid=1
  字节 [8:9]   key_len = 7 (28字节)
  字节 [10:37] match_key = [192.168.1.100, 10.0.0.1, 100, 172.16.0.1, 172.16.0.2, 8080, 443]
  字节 [38:65] match_value = [192.168.1.100, 10.0.0.1, 100, 172.16.0.1, 172.16.0.2, 8080, 443]
  字节 [66:79] action = {转发端口=2, ...}
```

**Step 6：掩码表查询**
```
mask_addr = mem_base + (11 << 5) = mem_base + 352B
mask_value = [0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF, ...]
            (VXLAN 类型所有字段都全匹配)
```

**Step 7：精确匹配**
```
(packet_key & mask) == match_value?

(192.168.1.100 & 0xFFFFFFFF) == 192.168.1.100? ✓
(10.0.0.1 & 0xFFFFFFFF) == 10.0.0.1? ✓
(100 & 0xFFFFFFFF) == 100? ✓
...
所有字段都匹配 → MATCHED = 1
```

**Step 8：动作执行**
```
转发至端口 2 (GigabitEthernet 0/0/2)
去隧道 VXLAN 后转发(VXLAN 解封)
```

---

## 案例 2：IPv6 + ICMPv6（非隧道 + 异常处理）

### 输入

```
报文：IPv6(src=fe80::1, dst=ff02::1) + ICMPv6(type=135)
入端口：port_3
Parser 检测到字段不完整 → parse_err=1 (异常)
```

### 逐步跟踪

**Step 1-2：Parser + L1**
```
Parser: pkt_support_id 原本应为 5 (ICMPv6)
        但 parse_err=1 → 调整为 9 (SC_EXC 异常)

L1[9 + (3<<6)] = L1[201]：
  schema_id = 0x1009
  l1_hit = 1
```

**Step 3-4：L2 Hash**
```
异常包规则通常使用通配 mask 或特殊处理
hash_seed = 0x0000 (固定异常域)
匹配结果：enter miss 或使用默认异常处理规则
```

**Step 5：结果**
```
L3 匹配异常规则 → action = {drop | CPU_TRAP}
```

---

## 案例 3：IPv4 无 L4（分片）+ 规则链多匹配

### 输入

```
报文：IPv4(src=10.1.1.1, dst=10.1.1.2, proto=6 但无 TCP port) + 分片标志
识别为：pkt_support_id = 2 (SC_NT_NO_L4)
```

### 逐步跟踪

**Step 1-2：L1**
```
schema_id = 0x1002
l1_hit = 1
```

**Step 3-4：L2 Hash**
```
rss_fields = [sip, dip, proto] = 9字节 → 12字节 (对齐)
H_slot = CRC32C(...) = 0x12345678
idx0 = 0x345678
fp = 0x1234

L2[idx0] 命中：entry_index=1000, region_id=1
```

**Step 5-7：L3 链遍历**
```
Rule[0]（entry_index=1000）：
  match_key = [10.1.1.1, 10.1.1.2, 6]
  match_value = [10.1.1.0/24, 10.1.1.0/24, 6]
  mask = [0xFFFFFF00, 0xFFFFFF00, 0xFF] (子网掩码)
  (10.1.1.1 & 0xFFFFFF00) == 10.1.1.0? ✓ 匹配 → action1
  end = 0（有后续规则）

继续链：next_fd_ptr = 1001
Rule[1]（entry_index=1001）：
  ... 进一步细粒度匹配 ...
  end = 1（链尾）
```

---

**端到端走查完成，展示了 L1→L2→L3 的完整信息流**
