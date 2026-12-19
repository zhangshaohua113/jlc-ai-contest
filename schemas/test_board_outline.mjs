#!/usr/bin/env node
// 板框三选一 + 需求卡 离线测试 —— 不依赖 EDA / 网络，纯本地
// 用法：node schemas/test_board_outline.mjs
// 退出码：0=全过，1=有失败

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'board_outline.mjs');
let pass = 0, fail = 0;

function run(args, expectCode = 0) {
  let code = 0, out = '';
  try {
    out = execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  } catch (e) {
    code = e.status ?? 1;
    out = e.stdout || '';
  }
  if (code !== expectCode) throw new Error(`退出码 ${code}（期望 ${expectCode}）：${args.join(' ')}\n${out}`);
  return out;
}
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${detail}`); }
}

// ---- 路1：DXF（闭合多段线 + 4 孔 + 圆弧） ----
console.log('路1 · DXF 解析');
let r = JSON.parse(run(['--dxf', join(HERE, 'fixtures', 'outline_rect4holes.dxf')]));
check('板框 50×30', r.outline_mm.width === 50 && r.outline_mm.height === 30, JSON.stringify(r.outline_mm));
check('status=resolved', r.status === 'resolved');
check('识别 4 个定位孔', r.mounting_holes.length === 4, JSON.stringify(r.mounting_holes));
check('孔径 3.0mm', r.mounting_holes.every((h) => h.diameter_mm === 3), JSON.stringify(r.mounting_holes));
check('闭合多段线为外框', r.polygon_mm.length === 4);
check('圆弧有近似告警', r.warnings.some((w) => w.includes('ARC')));
check('单位告警不误报 mm 板', !r.warnings.some((w) => w.includes('英寸')));

// ---- 路1 变体：只有 LINE → 包围盒回退 ----
console.log('路1 变体 · 无闭合多段线');
r = JSON.parse(run(['--dxf', join(HERE, 'fixtures', 'outline_lines_only.dxf')]));
check('包围盒 80×40', r.outline_mm.width === 80 && r.outline_mm.height === 40, JSON.stringify(r.outline_mm));
check('包围盒回退告警', r.warnings.some((w) => w.includes('包围盒')));

// ---- 路1 变体：英寸换算 ----
console.log('路1 变体 · 英寸单位');
const inchDxf = join(mkdtempSync(join(tmpdir(), 'bo-')), 'inch.dxf');
const inchSrc = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '40', '1', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '90', '4', '70', '1',
  '10', '0', '20', '0', '10', '2', '20', '0', '10', '2', '20', '1', '10', '0', '20', '1',
  '0', 'ENDSEC', '0', 'EOF', ''].join('\n');
writeFileSync(inchDxf, inchSrc, 'utf8');
r = JSON.parse(run(['--dxf', inchDxf]));
check('2in×1in → 50.8×25.4mm', r.outline_mm.width === 50.8 && r.outline_mm.height === 25.4, JSON.stringify(r.outline_mm));
check('英寸换算告警', r.warnings.some((w) => w.includes('英寸')));

// ---- 路2：手填长宽 ----
console.log('路2 · 手填长宽');
r = JSON.parse(run(['--width', '15', '--height', '22']));
check('矩形 15×22', r.outline_mm.width === 15 && r.outline_mm.height === 22);
check('status=resolved', r.status === 'resolved');
check('四点矩形', r.polygon_mm.length === 4);

// ---- 路3：无要求 ----
console.log('路3 · 无要求最小化（占位）');
r = JSON.parse(run(['--none']));
check('status=pending_layout', r.status === 'pending_layout');
check('不出具体尺寸', r.outline_mm === null);
check('指明布局反推', r.next.includes('布局') && r.next.includes('反推'));

// ---- 卡片驱动：555 样例（manual 33.02×36.83，2026-12-19 按实测 PCB 更正） ----
console.log('卡片驱动 · 555 样例');
const cardPath = join(HERE, 'examples', '555-breath-led.requirement-card.json');
r = JSON.parse(run(['--card', cardPath]));
check('按 manual 走路2', r.mode === 'manual');
check('33.02×36.83', r.outline_mm.width === 33.02 && r.outline_mm.height === 36.83);

// ---- 卡片驱动 + 回写 ----
console.log('卡片驱动 · --update-card 回写');
const tmpCard = join(mkdtempSync(join(tmpdir(), 'bo-')), 'card.json');
writeFileSync(tmpCard, JSON.stringify({
  board_outline: { source: 'manual', width_mm: 15, height_mm: 22 },
}));
run(['--card', tmpCard, '--update-card']);
const updated = JSON.parse(readFileSync(tmpCard, 'utf8'));
check('resolution 回写', updated.board_outline.resolution && updated.board_outline.resolution.outline_mm.width === 15);
check('强制卡点 outline_ok=true', updated.forced_gates && updated.forced_gates.outline_ok === true);

// ---- 卡片驱动：无要求 + 底图 → 拒绝图片转板框 ----
console.log('卡片驱动 · 图片底图拒绝');
writeFileSync(tmpCard, JSON.stringify({ board_outline: { source: 'none', reference_image: 'shell.png' } }));
r = JSON.parse(run(['--card', tmpCard]));
check('仍走占位', r.status === 'pending_layout');
check('图片不能变板框告警', r.warnings.some((w) => w.includes('不能转板框')));

// ---- 互斥与参数错误 ----
console.log('参数防线');
run(['--none', '--width', '15', '--height', '22'], 2);
check('三路互斥拒绝', true);
run(['--width', 'abc', '--height', '22'], 2);
check('非数字拒绝', true);
run(['--dxf', join(HERE, 'fixtures', '不存在.dxf')], 1);
check('DXF 缺文件报错', true);

// ---- 需求卡结构校验（schema 必备段 + 结论带出处） ----
console.log('需求卡结构（对照 schema required）');
const schema = JSON.parse(readFileSync(join(HERE, 'requirement-card.schema.json'), 'utf8'));
const card = JSON.parse(readFileSync(cardPath, 'utf8'));
for (const key of schema.required) check(`必备段 ${key}`, card[key] !== undefined);
for (const rail of card.power_tree.rails) check(`电源轨 ${rail.rail} 带 source`, typeof rail.source === 'string' && rail.source.length > 0);
check('板框来源枚举合法', ['dxf', 'manual', 'none'].includes(card.board_outline.source));
check('工艺能力给出封装下限', card.process_capability.min_package === '0603');
check('认证 marks 非空', Array.isArray(card.certification.marks) && card.certification.marks.length > 0);

console.log(`\n结果：${pass} 过 / ${fail} 挂`);
process.exit(fail ? 1 : 0);
