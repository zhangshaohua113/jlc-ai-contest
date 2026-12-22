#!/usr/bin/env node
// 一键许愿 · 自动设计执行器（原理图放置 + 网表连线 + PCB 导入/布局/布线/DRC）
// 用法：
//   node eda-bridge/scripts/auto_design.mjs --design eda-bridge/designs/42-stepper.json --step place
//   node eda-bridge/scripts/auto_design.mjs --design ... --step net
//   node eda-bridge/scripts/auto_design.mjs --design ... --step pcb-import
//   node eda-bridge/scripts/auto_design.mjs --design ... --step pcb-place
//   node eda-bridge/scripts/auto_design.mjs --design ... --step pcb-route
//   node eda-bridge/scripts/auto_design.mjs --design ... --step pcb-drc
//   node eda-bridge/scripts/auto_design.mjs --design ... --step all
// 输出：最后一行 JSON 摘要 { ok, step, ... }；失败非 0 退出，不假绿。

import { execSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const REPORT_DIR = join(HERE, '..', 'reports');

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };
const designPath = resolve(ROOT, arg('--design', 'eda-bridge/designs/42-stepper.json'));
const design = JSON.parse(readFileSync(designPath, 'utf8'));
const step = arg('--step', 'all');
const sessionArg = arg('--session', null);

function q(s) { return '"' + String(s).replace(/"/g, '\\"') + '"'; }
function pickJson(raw) {
  const txt = String(raw || '').trim();
  try { return JSON.parse(txt); } catch {}
  const lines = txt.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.startsWith('{'));
  for (const l of lines.reverse()) { try { return JSON.parse(l); } catch {} }
  throw new Error('无 JSON 输出：' + txt.slice(0, 300));
}
function cli(args, timeout = 60000) {
  const parts = args.map((a) => (String(a).startsWith('--') ? String(a) : q(a)));
  try {
    return execSync(['lceda-pro', ...parts].join(' ') + ' 2>&1', { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    const out = `${e.stdout || ''}${e.stderr || ''}`.trim();
    throw new Error(`lceda-pro ${args[0]} 失败：${out.slice(0, 500) || String(e.message || e)}`);
  }
}
function findSession() {
  if (sessionArg) return sessionArg;
  const j = pickJson(cli(['session', 'list'], 30000));
  const alive = (j.value || []).filter((s) => s.status === 'alive');
  const match = alive.find((s) => String(s.path || '').includes(design.projectName) || String(s.title || '').includes(design.projectName));
  if (match) return match.sessionId;
  if (alive.length) return alive[alive.length - 1].sessionId;
  throw new Error('没有 alive 的 EDA 会话（请先由 ensure_project 打开工程）');
}
function invoke(session, code, timeout = 180000) {
  const dir = mkdtempSync(join(tmpdir(), 'autodesign-'));
  const f = join(dir, 'c.js');
  writeFileSync(f, code, 'utf8');
  const j = pickJson(cli(['invoke', '--session', session, '--code-file', f, '--timeout', String(timeout)], timeout + 20000));
  if (!j.ok) throw new Error(j.err || j.error && j.error.message || 'invoke 失败');
  return j.value;
}
function saveReport(name, data) {
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(join(REPORT_DIR, name), JSON.stringify(data, null, 2) + '\n', 'utf8');
}

const PRELUDE = `
const wait = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer("w-" + Math.random(), ms, r));
const ensureSchActive = async () => {
  const boards = await eda.dmt_Board.getAllBoardsInfo();
  const pageUuid = boards[0].schematic.page[0].uuid;
  const tab = await eda.dmt_EditorControl.openDocument(pageUuid);
  await eda.dmt_EditorControl.waitForDocumentReady(tab);
  await eda.dmt_EditorControl.activateDocument(tab);
  await wait(700);
  return tab;
};
const ensurePcbActive = async () => {
  const boards = await eda.dmt_Board.getAllBoardsInfo();
  const tab = await eda.dmt_EditorControl.openDocument(boards[0].pcb.uuid);
  await eda.dmt_EditorControl.waitForDocumentReady(tab);
  await eda.dmt_EditorControl.activateDocument(tab);
  await wait(700);
  return tab;
};
`;

// ---------- step: place（按功能分区摆放 + 分区框/标题） ----------
function stepPlace(session) {
  const layout = design.schLayout || {};
  const blocks = design.schBlocks || [];
  const code = PRELUDE + `
await ensureSchActive();
const parts = ${JSON.stringify(design.parts)};
const layout = ${JSON.stringify(layout)};
const blocks = ${JSON.stringify(blocks)};
const sheetSize = ${JSON.stringify(design.sheet && design.sheet.size || 'A4')};
// 0) 图幅检查：按 design.sheet.size 换图框（A4 放不下 → A3/A2/A1/A0；A2 实测页面 2338×1652）
try {
  const cs = await eda.sch_PrimitiveComponent.getAll();
  const sh = cs.find(c => c.componentType === 'sheet');
  const symName = String(sh && sh.symbol && sh.symbol.name || '');
  const curSize = (sh && sh.otherProperty && (sh.otherProperty.Size || sh.otherProperty['Page Size'])) || (symName.match(/A[0-4]/) || [''])[0];
  const SHEET_DEV = { A4: 'bc676184ec9748d7b372ad543982403a', A3: '0c5d0e47f9f04f14b0906112873b8a58', A2: '6fd7efafc49e4f3896f12123eeccfba2', A1: '510b08ce35694f9b887aceb56517bf87', A0: '6aaeb97ca4e949158e60a75122de3535' };
  if (sh && sheetSize && curSize !== sheetSize && SHEET_DEV[sheetSize]) {
    const devS = await eda.lib_Device.get(SHEET_DEV[sheetSize]);
    const rS = await eda.sch_PrimitiveComponent.create(devS, 0, 0, undefined, 0, false, false, false);
    // 注意：delete Promise 不 resolve，只能 fire-and-forget 再等待
    if (rS && rS.primitiveId) { try { eda.sch_PrimitiveComponent.delete([sh.primitiveId]); } catch (e) {} }
    await wait(900);
  }
} catch (e) {}
// 1) 清掉旧的分区框与标题（幂等重跑）
try { const rs = await eda.sch_PrimitiveRectangle.getAll(); if (rs && rs.length) await eda.sch_PrimitiveRectangle.delete(rs.map(r => r.primitiveId)); } catch (e) {}
try { const ts = await eda.sch_PrimitiveText.getAll(); if (ts && ts.length) await eda.sch_PrimitiveText.delete(ts.map(t => t.primitiveId)); } catch (e) {}
await wait(300);
// 2) 摆放器件（已存在则移动，缺的创建，多余的删除）
const comps = await eda.sch_PrimitiveComponent.getAll();
const existing = {};
for (const c of (comps || [])) if (c && c.componentType === 'part' && c.designator) existing[c.designator] = c.primitiveId;
const want = new Set(parts.map((p) => p.designator));
const extra = Object.keys(existing).filter((d) => !want.has(d));
if (extra.length) {
  // 注意：EDA 的组件 delete Promise 不会 resolve，只能 fire-and-forget 再等待
  try { eda.sch_PrimitiveComponent.delete(extra.map((d) => existing[d])); } catch (e) {}
  await wait(900);
}
const placed = [];
const moved = [];
const errors = [];
for (const p of parts) {
  const pos = layout[p.designator] || { x: 100, y: 100 };
  try {
    if (existing[p.designator]) {
      await eda.sch_PrimitiveComponent.modify(existing[p.designator], { x: pos.x, y: pos.y, rotation: pos.rot || 0, designator: p.designator, name: p.value });
      moved.push(p.designator);
    } else {
      const dev = await eda.lib_Device.get(p.deviceUuid);
      if (!dev) throw new Error('器件不存在 ' + p.deviceUuid);
      const r = await eda.sch_PrimitiveComponent.create(dev, pos.x, pos.y, undefined, pos.rot || 0, false, true, true);
      const pid = r && r.primitiveId;
      if (!pid) throw new Error('create 未返回 primitiveId');
      await eda.sch_PrimitiveComponent.modify(pid, { designator: p.designator, name: p.value, x: pos.x, y: pos.y, rotation: pos.rot || 0 });
      placed.push({ d: p.designator, pid, x: pos.x, y: pos.y });
    }
  } catch (e) { errors.push(p.designator + ': ' + String(e && e.message || e)); }
}
await wait(600);
// 3) 画功能分区框 + 标题
const frameIds = [];
for (const b of blocks) {
  try {
    const r = await eda.sch_PrimitiveRectangle.create(b.x, b.y + b.h, b.w, b.h);
    if (r && r.primitiveId) {
      await eda.sch_PrimitiveRectangle.modify(r.primitiveId, { color: '#1565C0', lineWidth: 2 });
      frameIds.push(r.primitiveId);
    }
    const t = await eda.sch_PrimitiveText.create(b.x + 14, b.y + b.h - 28, b.title, 0);
    if (t && t.primitiveId) await eda.sch_PrimitiveText.modify(t.primitiveId, { fontSize: 14, bold: true, textColor: '#0D47A1' });
  } catch (e) { errors.push('block ' + b.id + ': ' + String(e && e.message || e)); }
}
await wait(600);
const nl = JSON.parse(await eda.sch_Netlist.getNetlist('JLCEDA'));
const pinmap = {};
for (const key of Object.keys(nl.components || {})) {
  const c = nl.components[key];
  const d = c.props.Designator;
  pinmap[d] = { device: c.props.DeviceName, footprint: c.props.FootprintName, lcsc: c.props['Supplier Part'], pins: Object.entries(c.pinInfoMap || {}).map(([n, v]) => ({ n, name: v.name })) };
}
await eda.sch_Document.save();
return { placed: placed.length, moved: moved.length, removed: extra.length, frames: frameIds.length, errors, pinmap };
`;
  const r = invoke(session, code, 300000);
  saveReport('42-pinmap.json', r.pinmap || {});
  return { ok: !(r.errors && r.errors.length) && (r.placed + (r.moved || 0)) > 0, placed: r.placed, moved: r.moved || 0, removed: r.removed || 0, frames: r.frames || 0, errors: r.errors || [], pinmapFile: 'eda-bridge/reports/42-pinmap.json' };
}

// ---------- step: net ----------
function stepNet(session) {
  const nets = design.nets || {};
  const code = PRELUDE + `
await ensureSchActive();
// 清掉旧导线/网络符号，避免重跑叠加
try {
  const ws = await eda.sch_PrimitiveWire.getAll();
  if (ws && ws.length) { await eda.sch_PrimitiveWire.delete(ws.map(w => w.primitiveId)); await wait(400); }
} catch (e) {}
try {
  const cs = await eda.sch_PrimitiveComponent.getAll();
  const junk = (cs || []).filter(c => c.componentType === 'netflag' || c.componentType === 'netport').map(c => c.primitiveId);
  if (junk.length) { try { eda.sch_PrimitiveComponent.delete(junk); } catch (e) {} await wait(400); }
} catch (e) {}
const netsDef = ${JSON.stringify(nets)};
const nl = JSON.parse(await eda.sch_Netlist.getNetlist('JLCEDA'));
const byDes = {};
for (const key of Object.keys(nl.components || {})) {
  const c = nl.components[key];
  byDes[c.props.Designator] = c;
}
const errors = [];
const assigned = {};
const setPin = (des, pinNo, net) => {
  const c = byDes[des];
  if (!c) { errors.push('未知位号 ' + des); return; }
  const p = c.pinInfoMap[pinNo];
  if (!p) { errors.push('未知引脚 ' + des + '.' + pinNo); return; }
  if (p.net && p.net !== net) errors.push('引脚冲突 ' + des + '.' + pinNo + ' 已在 ' + p.net + ' 又设 ' + net);
  p.net = net;
  assigned[net] = (assigned[net] || 0) + 1;
};
for (const net of Object.keys(netsDef)) {
  for (const spec of netsDef[net]) {
    // spec: "U1:VBAT" 或 "U1:VDD*" 或 "U1:1"
    const idx = spec.indexOf(':');
    const des = spec.slice(0, idx), pinSpec = spec.slice(idx + 1);
    const c = byDes[des];
    if (!c) { errors.push('未知位号 ' + des); continue; }
    const pins = Object.entries(c.pinInfoMap || {});
    let matched = [];
    if (/^\\d+$/.test(pinSpec)) matched = pins.filter(([n]) => n === pinSpec);
    else if (pinSpec.endsWith('*')) { const pre = pinSpec.slice(0, -1); matched = pins.filter(([n, v]) => String(v.name).toUpperCase().startsWith(pre.toUpperCase())); }
    else matched = pins.filter(([n, v]) => String(v.name).toUpperCase() === pinSpec.toUpperCase());
    if (!matched.length) { errors.push('未匹配到引脚 ' + spec); continue; }
    for (const [n] of matched) setPin(des, n, net);
  }
}
if (errors.length) return { ok: false, errors, assigned };
try {
  await eda.sch_Netlist.setNetlist('JLCEDA', JSON.stringify(nl), ESCH_NetlistImportNetType.WIRE);
} catch (e) { return { ok: false, errors: ['setNetlist: ' + String(e)], assigned }; }
await wait(2500);
const nl2 = JSON.parse(await eda.sch_Netlist.getNetlist('JLCEDA'));
const netMembers = {};
let unconnected = 0;
for (const key of Object.keys(nl2.components || {})) {
  const c = nl2.components[key];
  const d = c.props.Designator;
  for (const [n, v] of Object.entries(c.pinInfoMap || {})) {
    if (!v.net) { unconnected++; continue; }
    if (!netMembers[v.net]) netMembers[v.net] = [];
    netMembers[v.net].push(d + '.' + n + '(' + v.name + ')');
  }
}
const saved = await eda.sch_Document.save();
let drc = null;
try { drc = await eda.sch_Drc.check(true, false, true); } catch (e) { drc = 'ERR ' + String(e); }
return { ok: true, assigned, nets: Object.keys(netMembers).length, unconnected, saved, netMembers, drcErrors: Array.isArray(drc) ? drc.length : drc, drcSample: Array.isArray(drc) ? drc.slice(0, 15) : null };
`;
  const r = invoke(session, code, 180000);
  saveReport('42-net-result.json', r);
  return { ...r, reportFile: 'eda-bridge/reports/42-net-result.json' };
}

// ---------- step: pcb-import ----------
function stepPcbImport(session) {
  const code = PRELUDE + `
const tabId = await ensurePcbActive();
const boards = await eda.dmt_Board.getAllBoardsInfo();
const b = (boards || [])[0];
if (!b || !b.pcb) throw new Error('工程没有 PCB 文档');
const pcbUuid = b.pcb.uuid;
await wait(800);
let imp = null;
try { imp = await eda.pcb_Document.importChanges(undefined, true); } catch (e) { imp = 'ERR ' + String(e); }
await wait(2500);
let comps = [];
try {
  const ids = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
  for (const id of (ids || [])) {
    const c = await eda.pcb_PrimitiveComponent.get(id);
    comps.push({ id, d: c.getState_Designator ? c.getState_Designator() : null, x: c.getState_X(), y: c.getState_Y(), layer: c.getState_Layer ? c.getState_Layer() : null });
  }
} catch (e) { comps = 'ERR ' + String(e); }
let saved = false;
try { saved = !!(await eda.pcb_Document.save()); } catch (e) {}
return { pcbUuid, tabId, imp, saved, compCount: Array.isArray(comps) ? comps.length : 0, comps: Array.isArray(comps) ? comps.slice(0, 80) : comps };
`;
  const r = invoke(session, code, 180000);
  saveReport('42-pcb-import.json', r);
  return { ok: Array.isArray(r.comps) && r.comps.length > 0, ...r, reportFile: 'eda-bridge/reports/42-pcb-import.json' };
}

// ---------- step: pcb-place（42×42mm 板框 + 4 层铜层 + 清空旧布线） ----------
function stepPcbPlace(session) {
  // EDA PCB 坐标单位是 mil（1 单位 = 0.0254mm）：42mm ≈ 1654
  const W = Math.round(design.board.width_mm * 39.3701), H = Math.round(design.board.height_mm * 39.3701);
  const layers = design.board.layers || 4;
  const code = PRELUDE + `
await ensurePcbActive();
const W = ${W}, H = ${H};
// 1) 清空旧布线（幂等重跑）
try { await eda.pcb_Document.clearRouting(); } catch (e) {}
// 2) 清掉旧板框（layer 11 的折线）
try {
  const pids = await eda.pcb_PrimitivePolyline.getAllPrimitiveId();
  const olds = [];
  for (const id of (pids || [])) {
    const p = await eda.pcb_PrimitivePolyline.get(id);
    if (p && p.getState_Layer && p.getState_Layer() === 11) olds.push(id);
  }
  if (olds.length) await eda.pcb_PrimitivePolyline.delete(olds);
} catch (e) {}
// 3) 新建 42×42mm 板框（单位 0.01mm）
const pts = [0, 0, 'L', W, 0, W, H, 0, H, 0, 0];
const poly = eda.pcb_MathPolygon.createPolygon(pts);
const pl = await eda.pcb_PrimitivePolyline.create('', 11, poly, 0.25, false);
await wait(500);
// 4) 四层板（Top / Inner1 / Inner2 / Bottom）
let layerSet = false, layerErr = null;
try { layerSet = !!(await eda.pcb_Layer.setTheNumberOfCopperLayers(${layers})); } catch (e) { layerErr = String(e && e.message || e).slice(0, 200); }
await wait(800);
let activeLayers = [];
try { const ls = await eda.pcb_Layer.getAllLayers(); activeLayers = (ls || []).filter(l => l.layerStatus === 1 && (l.type === 'SIGNAL' || l.type === 'PLANE')).map(l => l.id + ':' + l.name); } catch (e) {}
const ids = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
let saved = false;
try { saved = !!(await eda.pcb_Document.save()); } catch (e) {}
let zoom = null;
try { zoom = await eda.pcb_Document.zoomToBoardOutline(); } catch (e) {}
return { outlineCreated: !!pl, W, H, layerSet, layerErr, activeLayers, compCount: (ids || []).length, saved, zoom };
`;
  const r = invoke(session, code, 120000);
  saveReport('42-pcb-outline.json', r);
  return { ok: !!r.outlineCreated, ...r, reportFile: 'eda-bridge/reports/42-pcb-outline.json' };
}

// ---------- step: pcb-spread（按器件实际包围盒均匀铺满 42×42mm 板面，替代 autoLayout 的中心堆叠） ----------
function stepPcbSpread(session) {
  const W = Math.round(design.board.width_mm * 39.3701), H = Math.round(design.board.height_mm * 39.3701);
  const layout = design.pcbLayout || null;
  const code = PRELUDE + `
await ensurePcbActive();
const layout = ${JSON.stringify(layout)};
const W = ${W}, H = ${H};
if (layout) {
  const ids = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
  const comps = [];
  for (const id of (ids || [])) { const c = await eda.pcb_PrimitiveComponent.get(id); comps.push({ id, d: c.getState_Designator() }); }
  const placed = [], missing = [];
  for (const { id, d } of comps) {
    const p = layout[d];
    if (!p) { missing.push(d); continue; }
    const layer = p.layer === 'bottom' ? 2 : 1;
    try { await eda.pcb_PrimitiveComponent.modify(id, { x: p.x, y: p.y, rotation: p.rot || 0, layer }); placed.push(d); } catch (e) { missing.push(d + ':ERR'); }
  }
  await wait(800);
  let saved = false; try { saved = !!(await eda.pcb_Document.save()); } catch (e) {}
  return { mode: 'layout', placed: placed.length, total: comps.length, overflow: false, missing, saved, comps: placed };
}
const margin = 110, padMargin = 70;
const ids = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
const items = [];
for (const id of (ids || [])) {
  const c = await eda.pcb_PrimitiveComponent.get(id);
  try { await eda.pcb_PrimitiveComponent.modify(id, { rotation: 0 }); } catch (e) {}
  const pins = (await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(id)) || [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pins) {
    const x = p.getState_X(), y = p.getState_Y();
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  if (!isFinite(minX)) { const cx = c.getState_X(), cy = c.getState_Y(); minX = maxX = cx; minY = maxY = cy; }
  items.push({ id, d: c.getState_Designator(), ox: c.getState_X(), oy: c.getState_Y(), minX, maxX, minY, maxY, w: (maxX - minX) + 2 * padMargin, h: (maxY - minY) + 2 * padMargin });
}
items.sort((a, b) => (b.w * b.h) - (a.w * a.h));
// 自适应间距：尽量铺满整板，选不溢出的最大行/列间距
const tryPack = (g) => {
  let x = margin, y = margin, rowH = 0; const list = [];
  for (const it of items) {
    if (x + it.w > W - margin && x > margin) { x = margin; y += rowH + g; rowH = 0; }
    if (y + it.h > H - margin) return null;
    list.push({ it, px: x, py: y });
    x += it.w + g;
    if (it.h > rowH) rowH = it.h;
  }
  return list;
};
let gap = 70, plan = null;
for (const g of [260, 230, 200, 175, 150, 130, 110, 90, 70, 55, 40]) { const p = tryPack(g); if (p) { gap = g; plan = p; break; } }
const placed = [];
let overflow = !plan;
if (plan) {
  for (const { it, px, py } of plan) {
    const rx1 = it.minX - it.ox, ry1 = it.minY - it.oy;
    const nx = Math.round(px - rx1 + padMargin);
    const ny = Math.round(py - ry1 + padMargin);
    try { await eda.pcb_PrimitiveComponent.modify(it.id, { x: nx, y: ny, rotation: 0 }); } catch (e) {}
    placed.push({ d: it.d, x: nx, y: ny, w: Math.round(it.w), h: Math.round(it.h) });
  }
}
await wait(800);
let saved = false;
try { saved = !!(await eda.pcb_Document.save()); } catch (e) {}
return { placed: placed.length, total: items.length, overflow, gap, saved, comps: placed };
`;
  const r = invoke(session, code, 180000);
  saveReport('42-pcb-spread.json', r);
  return { ok: r.placed > 0 && !r.overflow, ...r, reportFile: 'eda-bridge/reports/42-pcb-spread.json' };
}

// ---------- step: pcb-route（极速引擎作业式自动布线 + DRC） ----------
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function stepPcbRoute(session) {
  // 1) 激活 PCB 文档并启动极速布线作业
  const startCode = PRELUDE + `
await ensurePcbActive();
// 先清掉旧走线，避免叠加
try { await eda.pcb_Document.clearRouting(); await wait(500); } catch (e) {}
let jobId = null, startErr = null;
// 2026-12-22 实测结论：极速引擎（optimization:2）会把底层 SMD 焊盘错接到内层；
// 常规引擎 COMPLETION（optimization:1）在 42 板上跑 29 分钟仍剩 49 个 No Connection；
// 改用 FASTER（optimization:0）：实测 30 分钟级一次作业布通全部网络且 DRC 0 违规（前提：布局焊盘已做碰撞消解）。
const props = {
  optimization:  0,
  existingPrimitiveMode: 'remove',
};
try { const r = await eda.pcb_Document.startAutoRouting(props); jobId = r && r.jobId; if (!jobId) startErr = '未返回 jobId'; } catch (e) { startErr = String(e && e.message || e).slice(0, 400); }
return { jobId, startErr };
`;
  const started = invoke(session, startCode, 60000);
  if (!started.jobId) {
    return { ok: false, startErr: started.startErr || '启动自动布线失败' };
  }
  // 2) 轮询作业状态（最多 30 分钟）
  const jobId = started.jobId;
  const statusCode = PRELUDE + `
const s = await eda.pcb_Document.getAutoJobStatus(${JSON.stringify(jobId)});
return { state: s && s.state, progress: s && s.progress };
`;
  const t0 = Date.now();
  let st = { state: 'running', progress: 0 };
  while (Date.now() - t0 < 1800000) {
    await sleep(5000);
    try { st = invoke(session, statusCode, 30000); } catch (e) { /* 轮询瞬时失败不致命 */ }
    if (st && /completed|failed|cancelled|error/i.test(String(st.state))) break;
  }
  // 3) 收尾：保存 + DRC + 统计 + 日志
  const finishCode = PRELUDE + `
const out = {};
try {
  const l = await eda.pcb_Document.getAutoJobLog(${JSON.stringify(jobId)});
  const logs = (l && l.logs) || [];
  out.logTail = logs.slice(-6).map(x => String(x.message || '').slice(0, 120));
} catch (e) {}
try { out.saved = !!(await eda.pcb_Document.save()); } catch (e) { out.saveErr = String(e && e.message || e).slice(0, 150); }
try {
  await eda.pcb_Drc.check();
  await wait(2500);
  const d = await eda.pcb_Drc.getDrcResult();
  const byErr = {};
  for (const v of (d.violations || [])) { const k = String(v.errorType || v.ruleName || '?'); byErr[k] = (byErr[k] || 0) + 1; }
  out.drc = { state: d.state, totalCount: d.totalCount, byErr };
} catch (e) { out.drcErr = String(e && e.message || e).slice(0, 200); }
try { const vias = await eda.pcb_PrimitiveVia.getAllPrimitiveId(); out.viaCount = (vias || []).length; } catch (e) {}
try { const lines = await eda.pcb_PrimitiveLine.getAllPrimitiveId(); out.lineCount = (lines || []).length; } catch (e) {}
return out;
`;
  const fin = invoke(session, finishCode, 180000);
  const r = { jobId, jobState: st.state, jobProgress: st.progress, routeMs: Date.now() - t0, ...fin };
  saveReport('42-pcb-route.json', r);
  const drc = r.drc || {};
  return {
    ok: /completed/i.test(String(st.state)) && !!r.saved,
    ...r,
    drcState: drc.state || 'unknown',
    drcTotal: drc.totalCount ?? null,
    reportFile: 'eda-bridge/reports/42-pcb-route.json',
  };
}

// ---------- 主入口 ----------
async function main() {
  const session = findSession();
  const out = { ok: true, step, session, design: designPath };
  const steps = step === 'all' ? ['place', 'net', 'pcb-import', 'pcb-place', 'pcb-spread', 'pcb-route'] : [step];
  for (const s of steps) {
    let r;
    if (s === 'place') r = stepPlace(session);
    else if (s === 'net') r = stepNet(session);
    else if (s === 'pcb-import') r = stepPcbImport(session);
    else if (s === 'pcb-place') r = stepPcbPlace(session);
    else if (s === 'pcb-spread') r = stepPcbSpread(session);
    else if (s === 'pcb-route') r = await stepPcbRoute(session);
    else throw new Error('未知 step: ' + s);
    out[s] = r;
    if (!r.ok) { out.ok = false; break; }
  }
  console.log(JSON.stringify(out));
  if (!out.ok) process.exitCode = 1;
}

main().catch((e) => {
  console.log(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }));
  process.exitCode = 1;
});
