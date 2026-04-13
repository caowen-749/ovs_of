const pptxgen = require('pptxgenjs');
const {
  warnIfSlideHasOverlaps,
  warnIfSlideElementsOutOfBounds,
} = require('./pptxgenjs_helpers');

const pptx = new pptxgen();
pptx.layout = 'LAYOUT_WIDE';
pptx.author = 'Codex';
pptx.company = 'OpenAI';
pptx.subject = 'OVS Offload L1/L2/L3 unified review';
pptx.title = 'OVS Offload L1/L2/L3 unified review';
pptx.lang = 'zh-CN';
pptx.theme = {
  headFontFace: 'Noto Sans CJK SC',
  bodyFontFace: 'Noto Sans CJK SC',
  lang: 'zh-CN',
};

const C = {
  bg: '07111F',
  panel: '101B2D',
  panel2: '16253B',
  line: '243654',
  text: 'E8F1FB',
  sub: '9FB1C8',
  muted: '71829C',
  blue: '32C5FF',
  cyan: '1CC8B5',
  green: '34D399',
  amber: 'F59E0B',
  red: 'F97373',
  purple: '8B5CF6',
  white: 'FFFFFF',
};

const W = 13.333;
const H = 7.5;

function addBackground(slide) {
  slide.background = { color: C.bg };
  slide.addShape(pptx.ShapeType.rect, {
    x: 0,
    y: 0,
    w: W,
    h: H,
    line: { color: C.bg, transparency: 100 },
    fill: { color: C.bg },
  });
  slide.addShape(pptx.ShapeType.rect, {
    x: 0,
    y: 0,
    w: W,
    h: 0.14,
    line: { color: C.blue, transparency: 100 },
    fill: { color: C.blue },
  });
  slide.addShape(pptx.ShapeType.rect, {
    x: 0,
    y: H - 0.15,
    w: W,
    h: 0.15,
    line: { color: C.line, transparency: 100 },
    fill: { color: C.line },
  });
}

function addHeader(slide, title, section, pageNo) {
  slide.addText(section, {
    x: 0.58,
    y: 0.28,
    w: 2.9,
    h: 0.32,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 10,
    bold: true,
    color: C.blue,
    margin: 0,
  });
  slide.addText(title, {
    x: 0.58,
    y: 0.58,
    w: 8.6,
    h: 0.54,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 22,
    bold: true,
    color: C.text,
    margin: 0,
  });
  slide.addText(String(pageNo).padStart(2, '0'), {
    x: 12.3,
    y: 0.38,
    w: 0.45,
    h: 0.28,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 11,
    bold: true,
    align: 'right',
    color: C.sub,
    margin: 0,
  });
  slide.addShape(pptx.ShapeType.line, {
    x: 0.58,
    y: 1.05,
    w: 12.15,
    h: 0,
    line: { color: C.line, pt: 1.1 },
  });
}

function addFooter(slide, text) {
  slide.addText(text, {
    x: 0.58,
    y: 7.03,
    w: 12.0,
    h: 0.24,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 8.5,
    color: C.muted,
    margin: 0,
  });
}

function addCard(slide, x, y, w, h, title, body, accent = C.blue) {
  slide.addShape(pptx.ShapeType.roundRect, {
    x,
    y,
    w,
    h,
    rectRadius: 0.08,
    line: { color: C.line, pt: 1.0 },
    fill: { color: C.panel },
  });
  slide.addShape(pptx.ShapeType.rect, {
    x,
    y,
    w: 0.08,
    h,
    line: { color: accent, transparency: 100 },
    fill: { color: accent },
  });
  slide.addText(title, {
    x: x + 0.18,
    y: y + 0.12,
    w: w - 0.3,
    h: 0.25,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 14,
    bold: true,
    color: C.text,
    margin: 0,
  });
  slide.addText(body, {
    x: x + 0.18,
    y: y + 0.42,
    w: w - 0.3,
    h: h - 0.5,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 10.5,
    color: C.sub,
    margin: 0,
    valign: 'top',
    breakLine: false,
  });
}

function addBulletList(slide, x, y, w, h, items, opts = {}) {
  const runs = [];
  items.forEach((item, idx) => {
    runs.push({
      text: item,
      options: {
        bullet: { indent: 14 },
        breakLine: idx !== items.length - 1,
      },
    });
  });
  slide.addText(runs, {
    x,
    y,
    w,
    h,
    fontFace: 'Noto Sans CJK SC',
    fontSize: opts.fontSize || 11,
    color: opts.color || C.sub,
    margin: 0,
    valign: 'top',
    paraSpaceAfterPt: opts.paraSpaceAfterPt || 6,
  });
}

function addPill(slide, x, y, w, text, fill, color = C.white) {
  slide.addShape(pptx.ShapeType.roundRect, {
    x,
    y,
    w,
    h: 0.34,
    rectRadius: 0.12,
    line: { color: fill, transparency: 100 },
    fill: { color: fill },
  });
  slide.addText(text, {
    x,
    y: y + 0.03,
    w,
    h: 0.24,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 9.5,
    bold: true,
    align: 'center',
    color,
    margin: 0,
  });
}

function addSectionLabel(slide, x, y, text, fill) {
  addPill(slide, x, y, 1.18, text, fill);
}

function addMilestone(slide, x, y, label, desc, fill) {
  slide.addShape(pptx.ShapeType.ellipse, {
    x,
    y,
    w: 0.28,
    h: 0.28,
    line: { color: fill, transparency: 100 },
    fill: { color: fill },
  });
  slide.addShape(pptx.ShapeType.line, {
    x: x + 0.14,
    y: y + 0.28,
    w: 0,
    h: 0.62,
    line: { color: C.line, pt: 1 },
  });
  slide.addText(label, {
    x: x - 0.42,
    y: y + 0.36,
    w: 1.12,
    h: 0.2,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 9.5,
    bold: true,
    align: 'center',
    color: C.text,
    margin: 0,
  });
  slide.addText(desc, {
    x: x - 0.7,
    y: y + 0.57,
    w: 1.7,
    h: 0.5,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 8.5,
    align: 'center',
    color: C.sub,
    margin: 0,
  });
}

// Slide 1: cover
{
  const s = pptx.addSlide();
  addBackground(s);
  s.addShape(pptx.ShapeType.rect, {
    x: 0,
    y: 0,
    w: 5.45,
    h: H,
    line: { color: C.bg, transparency: 100 },
    fill: { color: '08101C' },
  });
  s.addShape(pptx.ShapeType.rect, {
    x: 5.45,
    y: 0,
    w: 0.08,
    h: H,
    line: { color: C.blue, transparency: 100 },
    fill: { color: C.blue },
  });
  s.addText('OVS Offload L1/L2/L3', {
    x: 0.78,
    y: 1.08,
    w: 4.2,
    h: 0.42,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 20,
    bold: true,
    color: C.blue,
    margin: 0,
  });
  s.addText('统一方案评审', {
    x: 0.78,
    y: 1.48,
    w: 4.8,
    h: 0.84,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 28,
    bold: true,
    color: C.text,
    margin: 0,
  });
  s.addText('面向 100k@8MB 的三级查表架构\n并补充利用现有芯片规则把特定 VNI 的 VXLAN 报文导入 RPU 进行匹配的路径', {
    x: 0.82,
    y: 2.38,
    w: 4.45,
    h: 0.74,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 13,
    color: C.sub,
    margin: 0,
  });
  addPill(s, 0.82, 3.42, 1.08, '100k', C.blue);
  addPill(s, 2.0, 3.42, 1.44, '8MB 约束', C.cyan);
  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.82,
    y: 4.12,
    w: 4.15,
    h: 1.68,
    rectRadius: 0.08,
    line: { color: C.line, pt: 1 },
    fill: { color: C.panel },
  });
  s.addText('评审重点', {
    x: 1.02,
    y: 4.32,
    w: 1.2,
    h: 0.2,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 12,
    bold: true,
    color: C.text,
    margin: 0,
  });
  addBulletList(s, 1.02, 4.62, 3.8, 0.9, [
    '统一 L1/L2/L3 语义与接口边界',
    '补入特定 VNI 的 VXLAN 导入 RPU 路径',
    '明确导入路径仅表示流量选择，RPU 内部逻辑不变',
  ], { fontSize: 10.5 });

  const x0 = 6.25;
  const boxW = 2.1;
  const boxH = 0.78;
  const ys = [1.1, 2.06, 3.02, 3.98];
  const titles = ['Parser', 'L1 / schema', 'L2 / hash', 'L3 / match'];
  const subs = [
    '字段提取与分类',
    '固定布局与域隔离',
    'CRC32C + open addressing',
    'mask 匹配与动作输出',
  ];
  const colors = [C.blue, C.cyan, C.amber, C.green];
  for (let i = 0; i < titles.length; i++) {
    s.addShape(pptx.ShapeType.roundRect, {
      x: x0,
      y: ys[i],
      w: boxW,
      h: boxH,
      rectRadius: 0.06,
      line: { color: colors[i], pt: 1.4 },
      fill: { color: i % 2 === 0 ? C.panel : C.panel2 },
    });
    s.addText(titles[i], {
      x: x0 + 0.16,
      y: ys[i] + 0.08,
      w: 1.8,
      h: 0.22,
      fontFace: 'Noto Sans CJK SC',
      fontSize: 13,
      bold: true,
      color: C.text,
      margin: 0,
      align: 'center',
    });
    s.addText(subs[i], {
      x: x0 + 0.1,
      y: ys[i] + 0.34,
      w: 1.9,
      h: 0.18,
      fontFace: 'Noto Sans CJK SC',
      fontSize: 9,
      color: C.sub,
      margin: 0,
      align: 'center',
    });
    if (i < titles.length - 1) {
      s.addShape(pptx.ShapeType.chevron, {
        x: x0 + 0.73,
        y: ys[i] + 0.86,
        w: 0.64,
        h: 0.34,
        line: { color: colors[i], transparency: 100 },
        fill: { color: colors[i] },
      });
    }
  }
  s.addShape(pptx.ShapeType.roundRect, {
    x: 6.25,
    y: 5.12,
    w: 2.1,
    h: 0.72,
    rectRadius: 0.05,
    line: { color: C.purple, pt: 1.4 },
    fill: { color: C.panel2 },
  });
  s.addText('RPU filter table', {
    x: 6.37,
    y: 5.24,
    w: 1.86,
    h: 0.42,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 11.5,
    bold: true,
    color: C.text,
    margin: 0,
    align: 'center',
  });
  s.addShape(pptx.ShapeType.line, {
    x: 6.95,
    y: 4.82,
    w: 0,
    h: 0.28,
    line: { color: C.purple, pt: 1.6, beginArrowType: 'none', endArrowType: 'triangle' },
  });
  addFooter(s, 'OVS Offload L1/L2/L3 unified review deck | v2.0 baseline + VXLAN/VNI import extension');
}

// Slide 2: agenda
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, '目录', 'Agenda', 2);
  const items = [
    ['01', '项目背景与立项原因', C.blue],
    ['02', '方案总览与控制面路径', C.cyan],
    ['03', 'L1 详细设计', C.amber],
    ['04', '新增 VXLAN / VNI 导入路径', C.green],
    ['05', '项目目标与范围', C.purple],
    ['06', '可行性分析', C.blue],
    ['07', '需求、里程碑、人力与交付', C.cyan],
    ['08', '验收、风险与评审决策', C.red],
  ];
  items.forEach((it, idx) => {
    const y = 1.35 + idx * 0.72;
    s.addShape(pptx.ShapeType.roundRect, {
      x: 0.78,
      y,
      w: 12.0,
      h: 0.48,
      rectRadius: 0.06,
      line: { color: C.line, pt: 0.8 },
      fill: { color: idx === 2 ? '1A2536' : C.panel },
    });
    addPill(s, 0.96, y + 0.07, 0.46, it[0], it[2]);
    s.addText(it[1], {
      x: 1.56,
      y: y + 0.12,
      w: 6.0,
      h: 0.2,
      fontFace: 'Noto Sans CJK SC',
      fontSize: 12.5,
      bold: idx === 2,
      color: idx === 2 ? C.text : C.sub,
      margin: 0,
    });
    if (idx === 2) {
      s.addText('新增', {
        x: 11.72,
        y: y + 0.11,
        w: 0.8,
        h: 0.18,
        fontFace: 'Noto Sans CJK SC',
        fontSize: 9.5,
        bold: true,
        color: C.amber,
        margin: 0,
        align: 'right',
      });
    }
  });
  addFooter(s, '评审顺序建议：先统一口径，再看新增导入路径，最后确认交付与验收边界');
}

// Slide 3: background
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, '项目背景与立项原因', '01 / Background', 3);
  addCard(s, 0.78, 1.35, 5.78, 2.38, '为什么现在需要立项', [
    '历史设计材料分散，L1/L2/L3、mask、hash、容量口径曾并存多个版本。',
    '旧口径继续沿用会导致 RC、硬件、RISC-V 与验证对“同一条规则”的理解不同。',
    '新增的是把特定 VNI 的 VXLAN 报文导入 RPU 的路径，RPU 内部匹配逻辑保持原构想。'
  ].join('\n'), C.blue);
  addCard(s, 6.78, 1.35, 5.78, 2.38, '立项要解决什么', [
    '把三级查表链路收敛成单一工程口径，避免容量、字段和动作解释漂移。',
    '把导入语义纳入统一设计，而不是后续临时外挂。',
    '把 100k@8MB 约束、迁移方式、验证边界和风险响应同步固化。'
  ].join('\n'), C.cyan);
  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 4.05,
    w: 11.78,
    h: 1.4,
    rectRadius: 0.06,
    line: { color: C.amber, pt: 1.1 },
    fill: { color: '1A1D2A' },
  });
  s.addText('评审视角的核心判断', {
    x: 1.0,
    y: 4.26,
    w: 2.6,
    h: 0.22,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 13,
    bold: true,
    color: C.text,
    margin: 0,
  });
  addBulletList(s, 1.0, 4.55, 11.1, 0.65, [
    '这不是从零开新方案，而是把已有设计正式收敛为工程可交付能力。',
    '新增的是特定 VNI 的 VXLAN 导入 RPU 路径，需要同步评审导入条件与表项选择边界。',
  ], { fontSize: 10.6 });
  addFooter(s, '立项价值 = 统一口径 + 明确边界 + 让新增导入能力进入同一套设计/验证/迁移框架');
}

// Slide 4: architecture overview
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, '方案总览与控制面路径', '02 / Architecture', 4);
  // main pipeline
  const xs = [0.95, 3.25, 5.55, 7.85];
  const titles = ['Parser', 'L1 分类', 'L2 Hash', 'L3 规则匹配'];
  const descs = ['字段提取', 'schema_id / hash_seed', 'CRC32C + probe', 'mask / action'];
  const fills = [C.panel, C.panel2, C.panel, C.panel2];
  const accents = [C.blue, C.cyan, C.amber, C.green];
  for (let i = 0; i < 4; i++) {
    s.addShape(pptx.ShapeType.roundRect, {
      x: xs[i],
      y: 1.58,
      w: 1.85,
      h: 0.92,
      rectRadius: 0.06,
      line: { color: accents[i], pt: 1.2 },
      fill: { color: fills[i] },
    });
    s.addText(titles[i], {
      x: xs[i],
      y: 1.76,
      w: 1.85,
      h: 0.2,
      fontFace: 'Noto Sans CJK SC',
      fontSize: 13,
      bold: true,
      align: 'center',
      color: C.text,
      margin: 0,
    });
    s.addText(descs[i], {
      x: xs[i] + 0.04,
      y: 2.0,
      w: 1.77,
      h: 0.18,
      fontFace: 'Noto Sans CJK SC',
      fontSize: 8.8,
      align: 'center',
      color: C.sub,
      margin: 0,
    });
    if (i < 3) {
      s.addShape(pptx.ShapeType.chevron, {
        x: xs[i] + 1.92,
        y: 1.92,
        w: 0.34,
        h: 0.25,
        line: { color: accents[i], transparency: 100 },
        fill: { color: accents[i] },
      });
    }
  }
  // control plane extension
  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.92,
    y: 3.08,
    w: 11.48,
    h: 1.5,
    rectRadius: 0.06,
    line: { color: C.line, pt: 1.0 },
    fill: { color: C.panel },
  });
  s.addText('新增导入路径', {
    x: 1.1,
    y: 3.28,
    w: 1.8,
    h: 0.22,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 13,
    bold: true,
    color: C.text,
    margin: 0,
  });
  s.addText('switch rule -> VNI', {
    x: 1.1,
    y: 3.65,
    w: 6.5,
    h: 0.3,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 16,
    bold: true,
    color: C.amber,
    margin: 0,
  });
  s.addText('用于利用现有芯片规则，只将特定 VNI 的 VXLAN 报文导入当前 RPU 方案过滤表进行匹配。', {
    x: 1.1,
    y: 4.0,
    w: 10.4,
    h: 0.24,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 10.5,
    color: C.sub,
    margin: 0,
  });
  s.addShape(pptx.ShapeType.line, {
    x: 7.38,
    y: 3.88,
    w: 2.2,
    h: 0,
    line: { color: C.amber, pt: 1.6, endArrowType: 'triangle' },
  });
  addPill(s, 9.62, 3.5, 1.1, 'VNI 选择', C.cyan);
  addPill(s, 10.84, 3.5, 1.1, 'JUMPB', C.amber);
  addPill(s, 12.06, 3.5, 1.1, 'RPU', C.green);
  s.addText('主数据面', {
    x: 10.76,
    y: 1.08,
    w: 1.8,
    h: 0.2,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 10,
    color: C.blue,
    bold: true,
    margin: 0,
    align: 'right',
  });
  addCard(s, 0.92, 4.98, 3.62, 1.24, 'L1 负责什么', '按 pkt_support_id + port_id 决定 schema_id / key_build_id / hash_seed。', C.blue);
  addCard(s, 4.68, 4.98, 3.62, 1.24, 'L2 负责什么', 'CRC32C + 开放寻址定位 entry_index / region_id / bucket_state。', C.cyan);
  addCard(s, 8.44, 4.98, 3.96, 1.24, 'L3 负责什么', '按 mask_id 执行匹配并输出 matched_rule_ref / action。', C.green);
  addFooter(s, '主链路负责规则匹配，新增 jump 只负责把特定 VNI 的 VXLAN 报文导入到 RPU filter table。');
}

// Slide 5: L1 detailed design
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, 'L1 详细方案设计', '02 / L1 Detail', 5);
  s.addText('L1 负责分类、模板选择、异常归一和域隔离，不做最终匹配。', {
    x: 0.78,
    y: 1.28,
    w: 11.8,
    h: 0.2,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 10.8,
    color: C.sub,
    margin: 0,
  });

  addCard(s, 0.78, 1.62, 4.1, 2.38, '输入字段与位宽', [
    'pkt_support_id | 6bit | 报文类型分类号',
    'port_id | 5bit | 入端口号',
    'parse_err | 2bit | Parser 异常码',
    'Parser CSR | 32×64bit | 原始字段池',
  ].join('\n'), C.blue);

  addCard(s, 4.98, 1.62, 4.16, 2.38, '输出字段与位宽', [
    'l1_hit | 1bit | 命中门闸',
    'schema_id | 16bit | key 语义锚点',
    'hash_seed | 16bit | L2 域隔离',
    'key_build_id | 6bit(内部) / 8bit(外部) | 模板选择',
    'rss_mode | 4bit | 路径模式',
    'hash_domain | 4bit | 调试 / 冗余',
  ].join('\n'), C.cyan);

  addCard(s, 9.24, 1.62, 3.32, 2.38, '响应作用', [
    '分类',
    '异常归一',
    '模板选择',
    '域隔离',
    '是否继续进入 L2',
  ].join('\n'), C.green);

  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 4.22,
    w: 11.78,
    h: 1.72,
    rectRadius: 0.06,
    line: { color: C.line, pt: 1 },
    fill: { color: C.panel },
  });
  s.addText('表项结构与响应规则', {
    x: 1.0,
    y: 4.44,
    w: 2.0,
    h: 0.2,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 13,
    bold: true,
    color: C.text,
    margin: 0,
  });
  addBulletList(s, 1.0, 4.76, 11.0, 1.0, [
    'L1 SRAM 基线 16KB，地址公式为 `l1_idx = (port_id << 6) | pkt_support_id`。',
    'parse_err 会先归一化，再决定是否落到异常 schema。',
    'schema_id 统一公式为 `0x1000 | pkt_support_id`，并唯一决定 key 序列化格式。',
    'l1_hit=0 时直接 fallback，不进入 L2/L3。',
  ], { fontSize: 10 });

  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 6.18,
    w: 11.78,
    h: 0.56,
    rectRadius: 0.04,
    line: { color: C.amber, pt: 1 },
    fill: { color: '1A1D2A' },
  });
  s.addText('关键不变量：同一 schema_id 下 key 长度必须固定；缺失字段补 0；`key_build_id` 只选模板，不改变 schema 语义。', {
    x: 1.0,
    y: 6.35,
    w: 11.2,
    h: 0.16,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 9.6,
    color: C.sub,
    margin: 0,
  });
  addFooter(s, '这一页专门给 L1 的输入、输出、表项和响应作用做收敛说明。');
}

// Slide 6: new capability deep dive
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, 'L1 字段位宽与响应作用表', '02 / L1 Field Table', 6);

  const headers = [
    { x: 0.78, w: 2.0, text: '字段', fill: C.blue },
    { x: 2.88, w: 1.0, text: '位宽', fill: C.cyan },
    { x: 3.98, w: 3.1, text: '来源 / 含义', fill: C.amber },
    { x: 7.18, w: 2.2, text: '输出 / 作用', fill: C.green },
    { x: 9.48, w: 3.08, text: '备注', fill: C.purple },
  ];
  headers.forEach((h) => {
    s.addShape(pptx.ShapeType.roundRect, {
      x: h.x,
      y: 1.35,
      w: h.w,
      h: 0.34,
      rectRadius: 0.04,
      line: { color: h.fill, transparency: 100 },
      fill: { color: h.fill },
    });
    s.addText(h.text, {
      x: h.x,
      y: 1.42,
      w: h.w,
      h: 0.14,
      fontFace: 'Noto Sans CJK SC',
      fontSize: 9.5,
      bold: true,
      align: 'center',
      color: C.white,
      margin: 0,
    });
  });

  const rows = [
    ['pkt_support_id', '6 bit', 'Parser 报文分类号', '映射 schema_id', '当前有效 1-35'],
    ['port_id', '5 bit', '入端口号', '参与 L1 索引', '支持 per-port 分类'],
    ['parse_err', '2 bit', '异常码', '异常归类到固定 schema', '1=异常，2=错包'],
    ['Parser CSR', '32×64 bit', '字段寄存器池', '供 key 组装读取', '按 schema 选择字段'],
    ['l1_hit', '1 bit', 'L1 命中位', '决定是否进 L2', '0=fallback'],
    ['rsv', '15 bit', '预留/ECC', '冗余位', '可用于版本扩展'],
    ['hash_seed', '16 bit', '域隔离种子', 'L2 hash 域隔离', '不改变 L3 语义'],
    ['schema_id', '16 bit', '分类输出', 'key 语义锚点', '0x1000 | pkt_support_id'],
    ['key_build_id', '6/8 bit', '模板编号', '决定 key 组装模板', '建议内部按 6 bit'],
    ['rss_mode', '4 bit', '路径模式', 'RSS/FD/双段选择', '决定后续路径'],
    ['hash_domain', '4 bit', '调试域', '冗余标识', '辅助排障'],
  ];

  rows.forEach((r, idx) => {
    const y = 1.78 + idx * 0.42;
    const fill = idx % 2 === 0 ? C.panel : C.panel2;
    s.addShape(pptx.ShapeType.rect, {
      x: 0.78,
      y,
      w: 11.78,
      h: 0.38,
      line: { color: C.line, pt: 0.6 },
      fill: { color: fill },
    });
    s.addText(r[0], { x: 0.88, y: y + 0.08, w: 1.82, h: 0.12, fontFace: 'Noto Sans CJK SC', fontSize: 9.6, bold: true, color: C.text, margin: 0 });
    s.addText(r[1], { x: 2.94, y: y + 0.08, w: 0.9, h: 0.12, fontFace: 'Noto Sans CJK SC', fontSize: 9.4, color: C.text, margin: 0 });
    s.addText(r[2], { x: 4.06, y: y + 0.08, w: 3.0, h: 0.12, fontFace: 'Noto Sans CJK SC', fontSize: 9.2, color: C.sub, margin: 0 });
    s.addText(r[3], { x: 7.24, y: y + 0.08, w: 2.15, h: 0.12, fontFace: 'Noto Sans CJK SC', fontSize: 9.2, color: C.sub, margin: 0 });
    s.addText(r[4], { x: 9.56, y: y + 0.08, w: 3.0, h: 0.12, fontFace: 'Noto Sans CJK SC', fontSize: 9.0, color: C.sub, margin: 0 });
  });

  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 6.74,
    w: 11.78,
    h: 0.34,
    rectRadius: 0.03,
    line: { color: C.amber, pt: 0.8 },
    fill: { color: '151E2C' },
  });
  s.addText('L1 的输出不是最终匹配结果，而是稳定地给出 schema / 模板 / 域隔离信息，保证后续 L2/L3 语义一致。', {
    x: 1.0,
    y: 6.82,
    w: 11.2,
    h: 0.12,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 9.2,
    color: C.sub,
    margin: 0,
  });
  addFooter(s, '这一页补齐 L1 输入/输出字段的位宽和作用。');
}

// Slide 7: L1 response rules
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, 'L1 响应作用与接口边界', '02 / L1 Response', 7);

  addCard(s, 0.78, 1.35, 3.8, 2.0, '输入到响应', [
    'pkt_support_id + port_id -> schema_id',
    'parse_err -> 异常 schema',
    'CSR -> key 组装模板',
    'hash_seed -> L2 域隔离',
  ].join('\n'), C.blue);

  addCard(s, 4.8, 1.35, 3.8, 2.0, '响应动作', [
    '命中：继续进入 L2',
    '未命中：RSS/CPU fallback',
    'schema 不变：key 语义不变',
    '模板不变：组装结果不变',
  ].join('\n'), C.cyan);

  addCard(s, 8.82, 1.35, 3.68, 2.0, '接口边界', [
    'L1 不做最终匹配',
    'L1 不改 Parser CSR 布局',
    'L1 不改 L3 规则语义',
    'L1 只输出稳定分类结果',
  ].join('\n'), C.green);

  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 3.72,
    w: 11.78,
    h: 2.12,
    rectRadius: 0.06,
    line: { color: C.line, pt: 1 },
    fill: { color: C.panel },
  });
  s.addText('L1 关键不变量', {
    x: 1.0,
    y: 3.95,
    w: 1.6,
    h: 0.2,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 13,
    bold: true,
    color: C.text,
    margin: 0,
  });
  addBulletList(s, 1.0, 4.28, 11.2, 1.1, [
    '同一 `schema_id` 下的 key 长度必须固定，不能因报文变化而变长。',
    '缺失字段补 0，不允许动态改字段顺序。',
    '`l1_hit=0` 时不进入 L2/L3，直接 fallback。',
    '`key_build_id` 只选模板，不改 schema 语义。',
    '`hash_seed` 只做 L2 域隔离，不改 L3 语义。',
  ], { fontSize: 10 });

  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 6.12,
    w: 11.78,
    h: 0.42,
    rectRadius: 0.03,
    line: { color: C.amber, pt: 0.8 },
    fill: { color: '151E2C' },
  });
  s.addText('建议把 L1 理解为“分类 + 模板选择 + 域隔离 + 异常归一”的稳定前置层。', {
    x: 1.0,
    y: 6.24,
    w: 11.1,
    h: 0.12,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 9.6,
    color: C.sub,
    margin: 0,
  });
  addFooter(s, '这一页补齐 L1 的响应作用和接口边界。');
}

// Slide 8: key_build template details
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, 'key_build 模板内容、作用与宽度', '02 / key_build Template', 8);

  addCard(s, 0.78, 1.35, 4.0, 2.1, '含义', [
    '`key_build` 不是匹配规则，而是 key 组装执行模板。',
    '它告诉后续逻辑：从哪些 CSR 取值、按什么格式提取、写到 key 的哪个位置。',
  ].join('\n'), C.blue);

  addCard(s, 5.0, 1.35, 3.8, 2.1, '作用', [
    '决定字段顺序',
    '决定写入位置',
    '决定是否补 0',
    '决定是否仅对 RSS/FD 生效',
  ].join('\n'), C.cyan);

  addCard(s, 9.02, 1.35, 3.54, 2.1, '宽度', [
    '模板头：16bit',
    '单条操作：16bit',
    '两条操作打包：32bit',
    '模板体：变长',
  ].join('\n'), C.green);

  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 3.72,
    w: 11.78,
    h: 2.16,
    rectRadius: 0.06,
    line: { color: C.line, pt: 1 },
    fill: { color: C.panel },
  });
  s.addText('模板结构', {
    x: 1.0,
    y: 3.95,
    w: 1.6,
    h: 0.2,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 13,
    bold: true,
    color: C.text,
    margin: 0,
  });

  addBulletList(s, 1.0, 4.28, 11.1, 1.1, [
    '模板头 `KEY_BUILD_TEMPLATE_HDR`：16bit，定义 valid/mode/op_pair_cnt/key_len_words/auto_zero/stop_on_zero/use_field_tbl。',
    '单条操作 `KEY_BUILD_OP16`：16bit，定义 src_sel/fmt_sel/dst_word/dst_sub/flags。',
    '两条操作按 32bit 打包：`[15:0] op0 | [31:16] op1`，适合 RISC-V `lw/sw`。',
    '辅助表依赖 `SCHEMA_META_MIN`（schema 元信息）和 `FIELD_DESC_TABLE`（字段描述表）。',
  ], { fontSize: 9.8 });

  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 6.06,
    w: 11.78,
    h: 0.6,
    rectRadius: 0.03,
    line: { color: C.amber, pt: 0.8 },
    fill: { color: '151E2C' },
  });
  s.addText('一句话：`key_build template` 是 L1 到 packet key 的执行脚本，决定“怎么拼”，不是决定“拼出来是什么语义”。', {
    x: 1.0,
    y: 6.24,
    w: 11.1,
    h: 0.14,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 9.4,
    color: C.sub,
    margin: 0,
  });
  addFooter(s, '这一页补齐 key_build 模板的含义、作用和宽度。');
}

// Slide 9: new capability deep dive
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, '新增路径：switch rule -> VNI', '03 / New Path', 9);
  addCard(s, 0.78, 1.35, 3.9, 4.72, '这条路径的作用', [
    '利用芯片现有规则把特定 VNI 的 VXLAN 报文导入 RPU。',
    '导入选择表示将特定 VNI 的 VXLAN 报文送入 RPU filter table。',
    'RPU 里的匹配与动作逻辑保持之前的构想不变。',
    '让导入语义变成受控的能力，而不是临时旁路。'
  ].join('\n'), C.amber);
  addCard(s, 4.93, 1.35, 3.63, 4.72, '对系统的影响', [
    '控制面需要新增 VNI 选择和导入条件映射。',
    '规则导入/导出需包含 switch / VNI 路径的关联信息。',
    '验证侧要增加“特定 VNI 导入 RPU”与“非目标 VNI 不误导入”的样本。',
    '风险重点是导入条件歧义和表项冲突。'
  ].join('\n'), C.cyan);
  addCard(s, 8.82, 1.35, 3.74, 4.72, '评审需要确认', [
    'RPU filter table 的优先级与回退规则。',
    'RPU 内部匹配逻辑是否保持原构想不变。',
    '异常时是否允许 fallback 到默认流标。'
  ].join('\n'), C.green);
  s.addShape(pptx.ShapeType.line, {
    x: 1.23,
    y: 6.43,
    w: 10.85,
    h: 0,
    line: { color: C.line, pt: 1.1 },
  });
  addPill(s, 1.25, 6.63, 1.66, 'switch rule', C.blue);
  s.addText('→', { x: 3.06, y: 6.64, w: 0.25, h: 0.18, fontFace: 'Noto Sans CJK SC', fontSize: 16, bold: true, color: C.text, margin: 0 });
  addPill(s, 3.4, 6.63, 1.2, 'VNI', C.cyan);
  s.addText('→', { x: 4.78, y: 6.64, w: 0.25, h: 0.18, fontFace: 'Noto Sans CJK SC', fontSize: 16, bold: true, color: C.text, margin: 0 });
  addPill(s, 5.05, 6.63, 2.15, 'RPU filter table', C.green);
  s.addText('= 特定 VNI VXLAN 导入路径', {
    x: 7.45,
    y: 6.64,
    w: 2.4,
    h: 0.18,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 10.5,
    bold: true,
    color: C.amber,
    margin: 0,
  });
  addFooter(s, '这页用于把导入语义单独讲清楚，避免在总览页里误解成 RPU 算法变化。');
}

// Slide 10: objectives and scope
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, '项目目标与范围', '04 / Scope', 10);
  addCard(s, 0.78, 1.35, 4.05, 2.55, '本期目标', [
    '形成可支撑 100k@8MB 的统一硬件基线。',
    '把特定 VNI 的 VXLAN 导入路径纳入统一设计。',
    '交付可验证、可迁移、可回滚的工程能力。'
  ].join('\n'), C.blue);
  addCard(s, 4.99, 1.35, 3.6, 2.55, '范围内', [
    'L1 / L2 / L3 统一口径。',
    '导入语义仅表示流量选择。',
    '验证、防呆、迁移、回滚。'
  ].join('\n'), C.cyan);
  addCard(s, 8.78, 1.35, 3.78, 2.55, '范围外', [
    '200k+ 长期扩容。',
    '所有未来协议编码一次性兜底。',
    '非本期的架构重构。'
  ].join('\n'), C.amber);
  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 4.15,
    w: 11.78,
    h: 1.75,
    rectRadius: 0.06,
    line: { color: C.line, pt: 1 },
    fill: { color: C.panel },
  });
  s.addText('关键量化指标', {
    x: 1.0,
    y: 4.36,
    w: 1.8,
    h: 0.2,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 13,
    bold: true,
    color: C.text,
    margin: 0,
  });
  const metrics = [
    ['100k', '目标规则容量', C.blue],
    ['8MB', '总内存约束', C.cyan],
    ['262k', 'L2 槽位数', C.amber],
    ['1.6', '平均探针', C.green],
    ['24.41', 'Mpps @256B', C.purple],
  ];
  metrics.forEach((m, idx) => {
    const x = 1.0 + idx * 2.28;
    s.addShape(pptx.ShapeType.roundRect, {
      x,
      y: 4.82,
      w: 1.98,
      h: 0.64,
      rectRadius: 0.06,
      line: { color: m[2], pt: 1.2 },
      fill: { color: '172338' },
    });
    s.addText(m[0], {
      x,
      y: 4.95,
      w: 1.98,
      h: 0.2,
      fontFace: 'Noto Sans CJK SC',
      fontSize: 17,
      bold: true,
      align: 'center',
      color: C.text,
      margin: 0,
    });
    s.addText(m[1], {
      x,
      y: 5.2,
      w: 1.98,
      h: 0.12,
      fontFace: 'Noto Sans CJK SC',
      fontSize: 8.4,
      align: 'center',
      color: C.sub,
      margin: 0,
    });
  });
  addFooter(s, '本期目标不是原型演示，而是把目标容量、导入路径和交付边界一次讲清。');
}

// Slide 11: feasibility
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, '可行性分析', '05 / Feasibility', 11);
  const rows = [
    ['技术', '三级职责边界清晰，新增特定 VNI 导入路径可挂在统一规则框架下。', C.blue],
    ['容量', '100k@8MB 依赖 size-class + 紧凑条目，而不是 80B 固定条长。', C.amber],
    ['性能', 'L1/L2/L3 目标时延已给出，端到端具备线速可行性。', C.green],
    ['实施', 'RC、硬件、RISC-V 的接口和 Golden Sample 可以统一收敛。', C.cyan],
    ['风险', '一旦 CRC32C、字节序、probe 或导入语义不一致，结果会直接失真。', C.red],
  ];
  rows.forEach((r, idx) => {
    const x = 0.78 + (idx % 2) * 6.05;
    const y = 1.35 + Math.floor(idx / 2) * 1.42;
    addCard(s, x, y, 5.75, 1.18, r[0], r[1], r[2]);
  });
  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 5.82,
    w: 11.78,
    h: 0.72,
    rectRadius: 0.06,
    line: { color: C.red, pt: 1.1 },
    fill: { color: '1A1620' },
  });
  s.addText('结论：项目可行，但必须坚持 size-class / 统一校验 / 导入语义冻结 三个前提。', {
    x: 1.0,
    y: 6.03,
    w: 11.2,
    h: 0.2,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 12,
    bold: true,
    color: C.text,
    margin: 0,
  });
  addFooter(s, '可行性重点不在“有没有方案”，而在“目标口径是否被冻结并跨端一致”。');
}

// Slide 12: requirements
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, '需求定义', '06 / Requirements', 12);
  const cards = [
    ['功能需求', ['L1/L2/L3 正常链路', '特定 VNI 的 VXLAN 导入 RPU', '命中 / miss / fallback 路径'], C.blue],
    ['接口需求', ['schema_id / mask_id 冻结', 'jump 关联字段可导入导出', '控制面字段一致性校验'], C.cyan],
    ['性能需求', ['100k 规则规模', '平均探针 <= 2', '吞吐不低于 24.41 Mpps @256B'], C.green],
    ['兼容需求', ['离线迁移与回滚', '版本检查', '规则格式转换'], C.amber],
    ['防呆需求', ['非法 schema / key_len 拦截', '链长限制和 watchdog', '异常时明确告警'], C.red],
  ];
  cards.forEach((c, idx) => {
    const x = 0.78 + (idx % 2) * 6.05;
    const y = 1.35 + Math.floor(idx / 2) * 1.44;
    addCard(s, x, y, 5.75, 1.2, c[0], c[1].join('\n'), c[2]);
  });
  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 5.95,
    w: 11.78,
    h: 0.62,
    rectRadius: 0.06,
    line: { color: C.line, pt: 1 },
    fill: { color: C.panel2 },
  });
  s.addText('评审时建议单独确认：导入条件、回退策略、以及同一 VNI 对应多个 switch rule 时的冲突处理。', {
    x: 1.0,
    y: 6.14,
    w: 11.2,
    h: 0.16,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 10.2,
    color: C.sub,
    margin: 0,
  });
  addFooter(s, '需求页的目的不是罗列功能，而是把控制面、数据面和验证边界同时冻结。');
}

// Slide 13: milestones
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, '里程碑计划', '07 / Roadmap', 13);
  s.addShape(pptx.ShapeType.line, {
    x: 1.05,
    y: 3.08,
    w: 11.1,
    h: 0,
    line: { color: C.line, pt: 1.5 },
  });
  const ms = [
    ['M1', '方案冻结', '2026-04 ~ 2026-04', C.blue],
    ['M2', '接口对齐', '2026-05 ~ 2026-06', C.cyan],
    ['M3', '原型联调', '2026-06 ~ 2026-08', C.amber],
    ['M4', '性能收敛', '2026-08 ~ 2026-09', C.green],
    ['M5', '版本交付', '2026-09', C.purple],
  ];
  const mX = [1.05, 3.55, 6.05, 8.55, 11.0];
  ms.forEach((m, idx) => addMilestone(s, mX[idx], 2.9, m[0], `${m[1]}\n${m[2]}`, m[3]));
  addCard(s, 0.78, 4.9, 5.72, 1.28, '节奏建议', '先冻结主方案和接口，再让特定 VNI 导入路径进入联调，最后做性能与回滚演练。', C.blue);
  addCard(s, 6.72, 4.9, 5.84, 1.28, '关键里程碑', 'M1 主方案冻结，M2 接口冻结，M3 端到端可跑通，M4 指标达标，M5 版本发布。', C.green);
  addFooter(s, '时间表按 5 个阶段推进，优先让“口径冻结”早于“性能收敛”。');
}

// Slide 14: staffing
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, '人力安排', '08 / Staffing', 14);
  const roles = [
    ['PM / 架构', '1 人', '统一口径、推进评审、控制风险与里程碑', C.blue],
    ['硬件 / 微码', '2 人', 'L1/L2/L3 和 jump 路径实现', C.cyan],
    ['RC / 驱动', '1-2 人', '规则装载、迁移工具、导入导出', C.amber],
    ['验证测试', '1-2 人', '功能、性能、异常、防呆、回归', C.green],
    ['集成支持', '1 人', '联调、版本收敛、发布支撑', C.purple],
  ];
  roles.forEach((r, idx) => {
    const y = 1.38 + idx * 0.95;
    s.addShape(pptx.ShapeType.roundRect, {
      x: 0.9,
      y,
      w: 11.55,
      h: 0.72,
      rectRadius: 0.05,
      line: { color: C.line, pt: 0.9 },
      fill: { color: idx % 2 === 0 ? C.panel : C.panel2 },
    });
    addPill(s, 1.12, y + 0.18, 1.4, r[0], r[3]);
    s.addText(r[1], {
      x: 2.78,
      y: y + 0.16,
      w: 0.8,
      h: 0.18,
      fontFace: 'Noto Sans CJK SC',
      fontSize: 12,
      bold: true,
      color: C.text,
      margin: 0,
    });
    s.addText(r[2], {
      x: 3.9,
      y: y + 0.16,
      w: 7.7,
      h: 0.18,
      fontFace: 'Noto Sans CJK SC',
      fontSize: 10.5,
      color: C.sub,
      margin: 0,
    });
  });
  addFooter(s, '联调期和性能收敛期是人力高峰，建议尽早锁定验证资源。');
}

// Slide 15: deliverables
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, '交付件', '09 / Deliverables', 15);
  addCard(s, 0.78, 1.35, 5.72, 1.92, '文档类', '主规范 / parser / mask / interface / foolproof / capacity / migration。', C.blue);
  addCard(s, 6.82, 1.35, 5.72, 1.92, '实现类', 'RC 装载原型 / 掩码表工具 / RISC-V 汇编模型 / lookup 热路径骨架。', C.cyan);
  addCard(s, 0.78, 3.54, 5.72, 1.92, '验证类', '单规则命中 / 多规则链 / 100k 压测 / 性能基准 / 回滚演练。', C.green);
  addCard(s, 6.82, 3.54, 5.72, 1.92, '上线支撑类', '版本检查 / 升级清单 / 回滚预案 / 定位手册 / 样本核验。', C.amber);
  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 5.88,
    w: 11.78,
    h: 0.58,
    rectRadius: 0.05,
    line: { color: C.line, pt: 1 },
    fill: { color: C.panel2 },
  });
  s.addText('交付件要覆盖设计、实现、验证、迁移四个维度，确保方案不仅讲得通，还能落地、联调、回滚和验收。', {
    x: 1.0,
    y: 6.07,
    w: 11.2,
    h: 0.15,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 10.2,
    color: C.sub,
    margin: 0,
  });
  addFooter(s, '交付件不只是文档，评审通过后要能直接进入联调与验证。');
}

// Slide 16: acceptance and risks
{
  const s = pptx.addSlide();
  addBackground(s);
  addHeader(s, '验收要求、风险与评审决策', '10 / Acceptance & Risk', 16);
  addCard(s, 0.78, 1.35, 3.72, 4.88, '验收要求', [
    'L1/L2/L3 主链路正确。',
    '特定 VNI 的 VXLAN 导入路径可配置、可验证。',
    '典型场景跑通：非隧道、隧道、异常包、分片、jump。',
    '性能、长尾、稳定性和兼容性同时达标。'
  ].join('\n'), C.green);
  addCard(s, 4.84, 1.35, 3.72, 4.88, '主要风险', [
    '继续沿用旧口径，导致 100k@8MB 目标失真。',
    'RC / 硬件 / RISC-V 的 hash、probe、jump 语义不一致。',
    'JUMPB 与 RPU filter table 的导入优先级、冲突处理不明确。',
    '迁移与回滚工具不足。'
  ].join('\n'), C.red);
  addCard(s, 8.9, 1.35, 3.52, 4.88, '评审决策项', [
    '是否冻结 switch/VNI 的导入映射表。',
    '是否确认 jump 仅表示导入/表项选择。',
    '是否允许默认流标 fallback。',
    '是否按离线迁移作为默认交付方式。'
  ].join('\n'), C.amber);
  s.addShape(pptx.ShapeType.roundRect, {
    x: 0.78,
    y: 6.42,
    w: 11.78,
    h: 0.34,
    rectRadius: 0.03,
    line: { color: C.line, pt: 0.8 },
    fill: { color: '151E2C' },
  });
  s.addText('结论：本项目的核心不是“有没有方案”，而是“统一口径是否冻结、jump 语义是否明确、交付链路是否可验收”。', {
    x: 1.0,
    y: 6.49,
    w: 11.2,
    h: 0.12,
    fontFace: 'Noto Sans CJK SC',
    fontSize: 9.8,
    bold: true,
    color: C.text,
    margin: 0,
  });
  addFooter(s, '建议评审输出：冻结项、待确认项、风险项、下一步动作四列表。');
}

async function main() {
  if (process.env.PPTX_DIAG === '1') {
    for (const slide of pptx._slides) {
      warnIfSlideHasOverlaps(slide, pptx);
      warnIfSlideElementsOutOfBounds(slide, pptx);
    }
  }

  const out = process.argv[2] || '/tmp/ovs_review_ppt/ovs_offload_l1l2l3_unified_review.pptx';
  await pptx.writeFile({ fileName: out });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
