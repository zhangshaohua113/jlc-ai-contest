#!/usr/bin/env node
// T4 · 定位孔与限高区落到 PCB —— 写操作（幂等，可重复跑）
// 用法：
//   node eda-bridge/scripts/pcb_apply_constraints.mjs --card <需求卡.json> --pcb <pcbUuid> [--session <id>] [--dry-run]
// 说明：
//   - 读需求卡 board_outline.mounting_holes / height_limit
//   - 定位孔 → 多层(12) 非金属化通孔焊盘，编号 MH1..MHn（已存在同编号则跳过）
//   - 限高区 → 约束区域（规则 [9] FOLLOW_REGION_RULE），命名「限高<N>mm」，覆盖板框包围盒
//     （EDA API 没有独立的高度数值字段，高度值记录在区域名与需求卡里，实际约束靠 3D 检查/人工复核）
//   - PCB 坐标单位：1 unit = 1 mil = 0.0254mm（用 PH2.0 2.0mm 焊盘间距实测核对）
// 退出码：0=成功，1=有 error，2=参数/环境错误

import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MIL = 0.0254; // mm / unit

function runLceda(args, timeoutMs = 180000) {
  const parts = args.map((x) => (/\s/.test(x) ? `"${x}"` : x));
  return execSync(['lceda-pro', ...parts].join(' ') + ' 2>&1', {
    encoding: 'utf8', timeout: timeoutMs, maxBuffer: 50 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function pickJson(raw) {
  const line = raw.split(/\r?\n/).map((s) => s.trim()).find((s) => s.startsWith('{'));
  if (!line) throw new Error(`无 JSON 输出：${raw.slice(0, 200)}`);
  return JSON.parse(line);
}
function findSession() {
  const j = pickJson(runLceda(['session', 'list'], 60000));
  const alive = (j.value || []).filter((s) => s.status === 'alive');
  return alive.length ? alive[alive.length - 1].sessionId : null;
}
function invoke(session, code, timeoutMs = 180000) {
  const dir = mkdtempSync(join(tmpdir(), 'pcbc-'));
  const f = join(dir, 'c.js');
  writeFileSync(f, code, 'utf8');
  const j = pickJson(runLceda(['invoke', '--session', session, '--code-file', f, '--timeout', String(timeoutMs)], timeoutMs + 60000));
  if (!j.ok) throw new Error(j.err || 'invoke 失败');
  return j.value;
}

function parseArgs(argv) {
  const a = { card: null, pcb: null, session: null, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--card') a.card = argv[++i];
    else if (k === '--pcb') a.pcb = argv[++i];
    else if (k === '--session') a.session = argv[++i];
    else if (k === '--dry-run') a.dryRun = true;
  }
  return a;
}

function buildCode(card, pcb, dryRun) {
  const bo = card.board_outline || {};
  const holes = [];
  for (const h of bo.mounting_holes || []) {
    if (typeof h.diameter_mm !== 'number') continue;
    for (const p of h.positions_mm || []) {
      holes.push({
        dMm: h.diameter_mm, xMm: p[0], yMm: p[1],
        d: Math.round(h.diameter_mm / MIL), x: Math.round(p[0] / MIL), y: Math.round(p[1] / MIL),
      });
    }
  }
  const hl = bo.height_limit && bo.height_limit.enabled && bo.height_limit.max_height_mm
    ? { name: '限高' + bo.height_limit.max_height_mm + 'mm', maxMm: bo.height_limit.max_height_mm }
    : null;

  return [
    'const out = { created: [], skipped: [], region: null, warnings: [], board: null };',
    `const PCB = ${JSON.stringify(pcb)};`,
    `const HOLES = ${JSON.stringify(holes)};`,
    `const HL = ${JSON.stringify(hl)};`,
    `const DRY = ${dryRun ? 'true' : 'false'};`,
    'const tab = await eda.dmt_EditorControl.openDocument(PCB);',
    'await eda.dmt_EditorControl.waitForDocumentReady(tab);',
    // 板框 bbox
    'let b = { x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9, ok: false };',
    'try {',
    '  const pids = await eda.pcb_PrimitivePolyline.getAllPrimitiveId();',
    '  const pa = await eda.pcb_PrimitivePolyline.get(pids);',
    '  const arr = Array.isArray(pa) ? pa : Object.values(pa || {});',
    '  arr.forEach(function (p) {',
    '    try {',
    '      if (p.getState_Layer() !== 11) return;',
    '      const src = p.getState_Polygon().getSource();',
    '      const nums = src.filter(function (v) { return typeof v === "number"; });',
    '      for (let i = 0; i + 1 < nums.length; i += 2) {',
    '        b.x0 = Math.min(b.x0, nums[i]); b.x1 = Math.max(b.x1, nums[i]);',
    '        b.y0 = Math.min(b.y0, nums[i + 1]); b.y1 = Math.max(b.y1, nums[i + 1]); b.ok = true;',
    '      }',
    '    } catch (e) {}',
    '  });',
    '} catch (e) { out.warnings.push("读板框失败: " + String(e)); }',
    'if (b.ok) out.board = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, w_mm: +((b.x1 - b.x0) * 0.0254).toFixed(2), h_mm: +((b.y1 - b.y0) * 0.0254).toFixed(2) };',
    // 已有定位孔编号
    'const have = new Set();',
    'try {',
    '  const ids = await eda.pcb_PrimitivePad.getAllPrimitiveId();',
    '  const ps = await eda.pcb_PrimitivePad.get(ids);',
    '  const arr = Array.isArray(ps) ? ps : Object.values(ps || {});',
    '  arr.forEach(function (p) { try { const n = p.getState_PadNumber(); if (/^MH\\d+$/.test(n)) have.add(n); } catch (e) {} });',
    '} catch (e) { out.warnings.push("读焊盘失败: " + String(e)); }',
    'for (let i = 0; i < HOLES.length; i++) {',
    '  const h = HOLES[i]; const num = "MH" + (i + 1);',
    '  if (have.has(num)) { out.skipped.push(num); continue; }',
    '  if (!DRY) {',
    '    const pad = await eda.pcb_PrimitivePad.create(12, num, h.x, h.y, 0, ["ELLIPSE", h.d, h.d], "", ["ROUND", h.d], 0, 0, 0, false, 0);',
    '    out.created.push({ num: num, x: h.x, y: h.y, d_mil: h.d, d_mm: h.dMm, x_mm: h.xMm, y_mm: h.yMm, id: pad.getState_PrimitiveId() });',
    '  } else { out.created.push({ num: num, x: h.x, y: h.y, d_mm: h.dMm, dry: true }); }',
    '}',
    // 限高区
    'if (HL) {',
    '  const regs = await eda.pcb_PrimitiveRegion.getAll();',
    '  const rarr = Array.isArray(regs) ? regs : Object.values(regs || {});',
    '  let exists = false;',
    '  rarr.forEach(function (r) { try { if (r.getState_RegionName() === HL.name) exists = true; } catch (e) {} });',
    '  if (exists) out.region = { name: HL.name, skipped: true };',
    '  else if (!b.ok) out.warnings.push("没有板框，无法创建限高区");',
    '  else if (!DRY) {',
    '    const poly = eda.pcb_MathPolygon.createPolygon(["R", b.x0, b.y1, b.x1 - b.x0, b.y1 - b.y0, 0, 0]);',
    '    const reg = await eda.pcb_PrimitiveRegion.create(12, poly, [9], HL.name, 10, false);',
    '    out.region = { name: HL.name, max_height_mm: HL.maxMm, id: reg.getState_PrimitiveId(), skipped: false };',
    '  } else out.region = { name: HL.name, dry: true };',
    '}',
    'if (!DRY) await eda.pcb_Document.save();',
    'return out;',
  ].join('\n');
}

function main() {
  const a = parseArgs(process.argv.slice(2));
  if (!a.card || !a.pcb) {
    console.error('用法：node eda-bridge/scripts/pcb_apply_constraints.mjs --card <需求卡.json> --pcb <pcbUuid> [--session <id>] [--dry-run]');
    process.exit(2);
  }
  let card;
  try { card = JSON.parse(readFileSync(a.card, 'utf8')); }
  catch (e) { console.error('读取需求卡失败：' + e.message); process.exit(2); }

  let session = a.session;
  if (!session) {
    try { session = findSession(); } catch (e) { console.error('❌ 无法获取会话：' + e.message); process.exit(2); }
  }
  if (!session) { console.error('❌ 没有 alive 会话。请先打开嘉立创EDA专业版。'); process.exit(2); }

  let r;
  try { r = invoke(session, buildCode(card, a.pcb, a.dryRun)); }
  catch (e) { console.error('❌ 执行失败：' + e.message); process.exit(2); }

  console.log(JSON.stringify({ ok: r.warnings.length === 0, dry_run: a.dryRun, card: a.card, pcb: a.pcb, ...r }, null, 2));
  process.exitCode = r.warnings.length ? 1 : 0;
}

main();
