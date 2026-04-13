/*
 * OVS Offload RV32 ASM Include Template
 *
 * 用途：
 *   给 RISC-V 汇编工程师提供可直接参考/裁剪的常量、偏移、位提取模板。
 *
 * 注意：
 *   1. 这是“编程模型模板”，不是最终可链接源码。
 *   2. 真正落地前，应由硬件/RC 团队确认基址、格式号和状态编码。
 *   3. 热路径只认 slot / meta / rule / mask_slot 四类定长对象。
 */

/* -------------------------------------------------------------------------- */
/* Base Address                                                               */
/* -------------------------------------------------------------------------- */

.equ MASK_TABLE_BASE,        0x000000
.equ L1_TABLE_BASE,          0x004000
.equ L2_TABLE_BASE,          0x044000
.equ L2_BUCKET_META_BASE,    0x244000
.equ L3_REGION0_BASE,        0x246000
.equ L3_REGION1_BASE,        0x360000
.equ L3_REGION2_BASE,        0x4B0000
.equ L3_REGION3_BASE,        0x600000

/* -------------------------------------------------------------------------- */
/* L2 Slot                                                                    */
/* -------------------------------------------------------------------------- */

.equ L2_SLOT_SIZE,           8
.equ L2_SLOT_W0_OFF,         0
.equ L2_SLOT_W1_OFF,         4

.equ L2_STATE_EMPTY,         0
.equ L2_STATE_TOMBSTONE,     1
.equ L2_STATE_UPDATING,      2
.equ L2_STATE_VALID,         3

/*
 * 输入:
 *   t0 = slot_w0
 *   t1 = slot_w1
 * 输出:
 *   t2 = fp
 *   t3 = entry_index
 *   t4 = region_id
 *   t5 = slot_state
 */
.macro KB_L2_SLOT_DECODE
    andi  t2, t0, 0xFFFF
    srli  t3, t0, 16
    andi  t6, t1, 0x1
    slli  t6, t6, 16
    or    t3, t3, t6
    srli  t4, t1, 1
    andi  t4, t4, 0x3
    srli  t5, t1, 3
    andi  t5, t5, 0x3
.endm

/* -------------------------------------------------------------------------- */
/* L2 Bucket Meta                                                             */
/* -------------------------------------------------------------------------- */

.equ L2_BUCKET_META_SIZE,    8
.equ L2_META_W0_OFF,         0
.equ L2_META_W1_OFF,         4

.equ BUCKET_STATE_EMPTY,     0
.equ BUCKET_STATE_BLOCKED,   1
.equ BUCKET_STATE_UPDATING,  2
.equ BUCKET_STATE_VALID,     3

/*
 * 输入:
 *   t0 = meta_w0
 *   t1 = meta_w1
 * 输出:
 *   t2 = bucket_state
 *   t3 = entry_index
 *   t4 = region_id
 *   t5 = l3_entry_size
 *   t6 = l3_format_id
 */
.macro KB_BUCKET_META_DECODE
    andi  t2, t0, 0x3
    srli  t3, t0, 2
    li    a7, 0x1FFFF
    and   t3, t3, a7
    srli  t4, t0, 19
    andi  t4, t4, 0x3
    andi  t5, t1, 0xFF
    srli  t6, t1, 8
    andi  t6, t6, 0xFF
.endm

/* -------------------------------------------------------------------------- */
/* L3 Rule                                                                    */
/* -------------------------------------------------------------------------- */

.equ L3_RULE_CTRL_OFF,       0
.equ L3_RULE_KEYLEN_OFF,     4
.equ L3_RULE_VALUE_OFF,      8

/*
 * CTRL_WORD
 * [17:0]   next_fd_ptr
 * [18]     end
 * [19]     valid
 * [25:20]  mask_slot_id
 */
.macro KB_RULE_CTRL_DECODE
    li    a7, 0x3FFFF
    and   t1, t0, a7
    srli  t2, t0, 18
    andi  t2, t2, 0x1
    srli  t3, t0, 19
    andi  t3, t3, 0x1
    srli  t4, t0, 20
    andi  t4, t4, 0x3F
.endm

/* -------------------------------------------------------------------------- */
/* Mask Slot                                                                  */
/* -------------------------------------------------------------------------- */

.equ MASK_SLOT_SIZE,         256
.equ MASK_SLOT_WORDS,        64
.equ MASK_SLOT_W0_OFF,       0

/* -------------------------------------------------------------------------- */
/* Region Select                                                              */
/* -------------------------------------------------------------------------- */

/*
 * 约定:
 *   s4 = region0 base
 *   s5 = region1 base
 *   s6 = region2 base
 *   s7 = region3 base
 * 输入:
 *   t4 = region_id
 * 输出:
 *   t0 = selected region base
 */
.macro KB_SELECT_REGION_BASE
    beqz  t4, 100f
    li    t0, 1
    beq   t4, t0, 101f
    li    t0, 2
    beq   t4, t0, 102f
    mv    t0, s7
    j     103f
100:
    mv    t0, s4
    j     103f
101:
    mv    t0, s5
    j     103f
102:
    mv    t0, s6
103:
.endm

/* -------------------------------------------------------------------------- */
/* Address Formula                                                            */
/* -------------------------------------------------------------------------- */

/*
 * t3 = entry_index
 * t5 = l3_entry_size
 * t0 = region_base
 * 输出:
 *   t6 = rule_addr
 */
.macro KB_CALC_RULE_ADDR
    mul   t6, t3, t5
    add   t6, t6, t0
.endm

/*
 * t4 = mask_slot_id
 * 输出:
 *   t6 = mask_addr
 */
.macro KB_CALC_MASK_ADDR
    slli  t6, t4, 8
    li    a7, MASK_TABLE_BASE
    add   t6, t6, a7
.endm

/* -------------------------------------------------------------------------- */
/* Compare Loop                                                               */
/* -------------------------------------------------------------------------- */

/*
 * 输入:
 *   a0 = packet_key_ptr
 *   a1 = mask_ptr
 *   a2 = match_value_ptr
 *   a3 = word_cnt
 * 出口:
 *   匹配成功继续向下执行
 *   不匹配跳转 fail_label
 */
.macro KB_COMPARE_LOOP fail_label
1:
    lw    t2, 0(a0)
    lw    t3, 0(a1)
    lw    t4, 0(a2)
    and   t5, t2, t3
    bne   t5, t4, \fail_label
    addi  a0, a0, 4
    addi  a1, a1, 4
    addi  a2, a2, 4
    addi  a3, a3, -1
    bnez  a3, 1b
.endm

/* -------------------------------------------------------------------------- */
/* Suggested Register Convention                                              */
/* -------------------------------------------------------------------------- */

/*
 * s0 = l1_output base
 * s1 = packet_key base
 * s2 = L2_TABLE_BASE
 * s3 = L2_BUCKET_META_BASE
 * s4 = L3_REGION0_BASE
 * s5 = L3_REGION1_BASE
 * s6 = L3_REGION2_BASE
 * s7 = L3_REGION3_BASE
 * s8 = MASK_TABLE_BASE
 */

/* -------------------------------------------------------------------------- */
/* RC / Data-plane Contract                                                   */
/* -------------------------------------------------------------------------- */

/*
 * bucket_state != VALID 时:
 *   - 不允许读 L3 rule
 *   - 不允许读 mask slot
 *
 * RC 推荐提交顺序:
 *   1. bucket_state <- updating
 *   2. 写 member block
 *   3. 写 mask slot
 *   4. 写 meta
 *   5. bucket_state <- valid
 */
