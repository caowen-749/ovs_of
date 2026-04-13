/*
 * OVS Offload RV32 Lookup Hotpath Skeleton
 *
 * 用途：
 *   给 RISC-V 汇编工程师提供一份可直接填空实现的 lookup 热路径骨架。
 *
 * 说明：
 *   1. 这是“热路径骨架模板”，不是最终可链接源码。
 *   2. CRC32C 子程序、action 解释、回退路径由具体工程补充。
 *   3. 结构偏移、状态机和寻址公式应与 12/13 文档保持一致。
 */

/* -------------------------------------------------------------------------- */
/* Include / Base Register Convention                                         */
/* -------------------------------------------------------------------------- */

/*
 * 建议：
 *   - 将 13_RISCV_RV32_ASM_INCLUDE_TEMPLATE.S 裁剪后作为真实 include
 *   - 这里直接复用其中的 .equ / .macro 约定
 *
 * 固定寄存器建议：
 *   s0 = l1_output base
 *   s1 = packet_key base
 *   s2 = L2_TABLE_BASE
 *   s3 = L2_BUCKET_META_BASE
 *   s4 = L3_REGION0_BASE
 *   s5 = L3_REGION1_BASE
 *   s6 = L3_REGION2_BASE
 *   s7 = L3_REGION3_BASE
 *   s8 = MASK_TABLE_BASE
 */

/* -------------------------------------------------------------------------- */
/* Entry Contract                                                             */
/* -------------------------------------------------------------------------- */

/*
 * 输入约定：
 *   s0 -> L1_OUTPUT
 *   s1 -> packet_key words
 *
 * 输出约定：
 *   a0 = 0 表示 miss / fallback
 *   a0 = 1 表示 hit
 *   a1 = action 或 action_id
 *
 * 临时寄存器：
 *   t0-t6, a2-a7 可在热路径使用
 */

    .section .text
    .align  4
    .globl  kb_lookup_hotpath

kb_lookup_hotpath:
    /* -------------------------------------------------------------- */
    /* Step 0: 读取 L1 输出                                            */
    /* -------------------------------------------------------------- */
    /* TODO:
     *   - 从 [s0 + offset] 读取 l1_hit / hash_seed / schema_id / key_build_id
     *   - 若 l1_hit == 0，跳转 fallback
     *   - 准备 packet_key_ptr = s1
     */

    /* -------------------------------------------------------------- */
    /* Step 1: 计算初始 hash / probe 位置                              */
    /* -------------------------------------------------------------- */
    /* TODO:
     *   - 调用 CRC32C 子程序或内联实现
     *   - 输入应至少覆盖 packet_key + hash_seed
     *   - 输出:
     *       a0 = slot_pos
     *       a1 = expected_fp
     *   - 将 probe_cnt 清零
     */

    li      a6, 0                  /* probe_cnt */

.L_probe_loop:
    /* -------------------------------------------------------------- */
    /* Step 2: 读取 L2 slot                                            */
    /* -------------------------------------------------------------- */
    slli    t0, a0, 3              /* slot_pos * L2_SLOT_SIZE */
    add     t0, s2, t0             /* t0 = slot_addr */
    lw      t1, L2_SLOT_W0_OFF(t0)
    lw      t2, L2_SLOT_W1_OFF(t0)

    mv      t0, t1
    mv      t1, t2
    KB_L2_SLOT_DECODE              /* t2=fp t3=entry_index t4=region_id t5=slot_state */

    li      a7, L2_STATE_EMPTY
    beq     t5, a7, .L_miss

    li      a7, L2_STATE_VALID
    bne     t5, a7, .L_next_probe

    bne     t2, a1, .L_next_probe

    /* -------------------------------------------------------------- */
    /* Step 3: 读取 bucket meta                                        */
    /* -------------------------------------------------------------- */
    slli    t0, a0, 3              /* slot_pos * L2_BUCKET_META_SIZE */
    add     t0, s3, t0             /* t0 = meta_addr */
    lw      t1, L2_META_W0_OFF(t0)
    lw      t2, L2_META_W1_OFF(t0)

    mv      t0, t1
    mv      t1, t2
    KB_BUCKET_META_DECODE          /* t2=state t3=entry_index t4=region_id t5=entry_size t6=format_id */

    li      a7, BUCKET_STATE_VALID
    bne     t2, a7, .L_next_probe

    /* -------------------------------------------------------------- */
    /* Step 4: 选择 region 并计算 rule 地址                            */
    /* -------------------------------------------------------------- */
    KB_SELECT_REGION_BASE          /* t0 = region_base */
    KB_CALC_RULE_ADDR              /* t6 = rule_addr */

.L_rule_loop:
    /* -------------------------------------------------------------- */
    /* Step 5: 读取 rule header                                        */
    /* -------------------------------------------------------------- */
    lw      t0, L3_RULE_CTRL_OFF(t6)
    lw      t1, L3_RULE_KEYLEN_OFF(t6)
    KB_RULE_CTRL_DECODE            /* t1=next_fd_ptr t2=end t3=valid t4=mask_slot_id */

    beqz    t3, .L_rule_next_or_miss

    /* TODO:
     *   - 可选：校验 key_len 与当前 schema/key_build 是否兼容
     *   - 可选：校验 l3_format_id 是否属于当前热路径支持集合
     */

    /* -------------------------------------------------------------- */
    /* Step 6: 计算 match_value / mask 地址                            */
    /* -------------------------------------------------------------- */
    addi    a0, t6, L3_RULE_VALUE_OFF
    mv      a2, a0

    /* 注意：
     *   KB_RULE_CTRL_DECODE 之后 t4 = mask_slot_id
     *   KB_CALC_MASK_ADDR 输出 t6 = mask_addr
     */
    KB_CALC_MASK_ADDR
    mv      a1, t6

    /* -------------------------------------------------------------- */
    /* Step 7: compare loop                                            */
    /* -------------------------------------------------------------- */
    mv      a0, s1
    mv      a3, t1                 /* word_cnt = key_len_words，具体位宽按真实格式补齐 */
    KB_COMPARE_LOOP .L_rule_next_or_miss

    /* -------------------------------------------------------------- */
    /* Step 8: hit，读取 action                                         */
    /* -------------------------------------------------------------- */
    /* TODO:
     *   - 从 rule 中读取 action / action_id
     *   - 写入 a1
     */
    li      a0, 1
    ret

.L_rule_next_or_miss:
    /* -------------------------------------------------------------- */
    /* Step 9: next_fd_ptr / end 处理                                  */
    /* -------------------------------------------------------------- */
    bnez    t2, .L_next_probe

    /* TODO:
     *   - 根据 next_fd_ptr 和当前 region/l3_entry_size 计算下一 rule 地址
     *   - 推荐使用 next_fd_ptr 作为“当前 region 内逻辑索引”
     */
    j       .L_rule_loop

.L_next_probe:
    /* -------------------------------------------------------------- */
    /* Step 10: 线性探测下一槽位                                        */
    /* -------------------------------------------------------------- */
    addi    a6, a6, 1

    /* TODO:
     *   - 若 probe_cnt >= PROBE_LIMIT，则 miss/fallback
     *   - a0 = (a0 + 1) & (L2_SLOT_COUNT - 1)
     */
    j       .L_probe_loop

.L_fallback:
    li      a0, 0
    li      a1, 0
    ret

.L_miss:
    li      a0, 0
    li      a1, 0
    ret

/* -------------------------------------------------------------------------- */
/* Optional Helper Labels                                                     */
/* -------------------------------------------------------------------------- */

/*
 * 可选拆分子程序：
 *   kb_crc32c_hash:
 *     - 输入 packet_key_ptr / key_len_words / hash_seed
 *     - 输出 slot_pos / fp
 *
 *   kb_decode_action:
 *     - 输入 rule_addr
 *     - 输出 action / action_id
 *
 *   kb_fallback_handler:
 *     - L1 miss 或热路径不支持的 schema/key_build 进入此路径
 */
