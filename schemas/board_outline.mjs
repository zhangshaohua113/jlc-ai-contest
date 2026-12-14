#!/usr/bin/env node
// 板框三选一决策 CLI —— 纯离线，不碰 EDA 工程（路线图 2B.1）
// 用法：
//   node schemas/board_outline.mjs --dxf <文件.dxf>              # 路1：解析矢量轮廓 → 板框 + 定位孔
//   node schemas/board_outline.mjs --width 15 --height 22        # 路2：手填长宽 → 矩形板框
//   node schemas/board_outline.mjs --none                        # 路3：无要求 → 面积最小化（占位结论，待布局反推）
//   node schemas/board_outline.mjs --card <需求卡.json> [--update-card]   # 按需求卡自动选路，可回写 resolution
// 退出码：0=成功（含 pending_layout 占位），1=解析/文件错误，2=参数错误
//
// PNG/JPG 不能变板框：只能当底图参考 + 提示手填（路线图 2B.2），本工具收到图片路径直接拒绝。

import { readFileSync, writeFileSync } from 'node:fs';

// ---------- 参数 ----------
const argv = process.argv.slice(2);
function argVal(name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}
const has = (name) => argv.includes(name);
const dxfFile = argVal('--dxf');
const cardFile = argVal('--card');
const width = argVal('--width') ? Number(argVal('--width')) : null;
const height = argVal('--height') ? Number(argVal('--height')) : null;
const none = has('--none');
const updateCard = has('--update-card');

if (Number.isNaN(width) || Number.isNaN(height)) {
  console.error('--width/--height 必须是数字'); process.exit(2);
}
const supplied = [dxfFile && 'dxf', width && height && 'manual', none && 'none'].filter(Boolean);
if (supplied.length > 1) {
  console.error('三条路互斥，一次只能给一个来源：--dxf / --width+--height / --none'); process.exit(2);
}
if (!supplied.length && !cardFile) {
  console.error('用法：--dxf <file> 或 --width W --height H 或 --none，或 --card <需求卡>'); process.exit(2);
}

// ---------- DXF 极简解析（ASCII DXF，LINE / LWPOLYLINE / POLYLINE / CIRCLE / ARC） ----------
function parseDxf(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) continue; // 容忍空行/杂项
    pairs.push([code, lines[i + 1].trim()]);
  }
  const out = { units: null, lines: [], polylines: [], circles: [], arcs: [], warnings: [] };
  let section = '';
  let ent = null;
  let pl = null; // 当前 POLYLINE 的顶点收集
  for (let i = 0; i < pairs.length; i++) {
    const [code, val] = pairs[i];
    if (code === 0) {
      // 收尾上一个实体
      if (ent === 'LWPOLYLINE' && pl) {
        if (pl.x !== null) pl.pts.push([pl.x, pl.y]);
        out.polylines.push(pl);
      }
      if (ent === 'VERTEX' && pl) { pl.pts.push([pl.x, pl.y]); pl.x = null; }
      if (val === 'SEQEND' && pl) { out.polylines.push(pl); pl = null; }
      if (val === 'SECTION') { section = ''; ent = 'SECTION'; }
      else if (val === 'ENDSEC') { section = ''; ent = null; }
      else if (['LINE', 'LWPOLYLINE', 'POLYLINE', 'CIRCLE', 'ARC', 'VERTEX'].includes(val)) ent = val;
      continue;
    }
    if (section === 'HEADER') {
      if (code === 9 && val === '$INSUNITS') {
        const [, nextVal] = pairs[i + 1] || [];
        out.units = parseInt(nextVal, 10) || null;
      }
      continue;
    }
    if (section !== 'ENTITIES') {
      if (code === 2 && ent === 'SECTION') section = val;
      continue;
    }
    switch (ent) {
      case 'LINE':
        if (code === 10) out.lines.push({ x1: +val, y1: null, x2: null, y2: null });
        else if (code === 20 && out.lines.length) out.lines[out.lines.length - 1].y1 = +val;
        else if (code === 11 && out.lines.length) out.lines[out.lines.length - 1].x2 = +val;
        else if (code === 21 && out.lines.length) out.lines[out.lines.length - 1].y2 = +val;
        break;
      case 'LWPOLYLINE':
        if (!pl) pl = { pts: [], closed: false, x: null, y: null };
        if (code === 10) { if (pl.x !== null) pl.pts.push([pl.x, pl.y]); pl.x = +val; }
        else if (code === 20) pl.y = +val;
        else if (code === 70) pl.closed = !!(parseInt(val, 10) & 1);
        break;
      case 'POLYLINE':
        if (!pl) pl = { pts: [], closed: false, x: null, y: null };
        if (code === 70) pl.closed = !!(parseInt(val, 10) & 1);
        break;
      case 'VERTEX':
        if (!pl) pl = { pts: [], closed: false, x: null, y: null };
        if (code === 10) pl.x = +val;
        else if (code === 20) pl.y = +val;
        break;
      case 'CIRCLE':
        if (code === 10) out.circles.push({ cx: +val, cy: null, r: null });
        else if (code === 20 && out.circles.length) out.circles[out.circles.length - 1].cy = +val;
        else if (code === 40 && out.circles.length) out.circles[out.circles.length - 1].r = +val;
        break;
      case 'ARC':
        if (code === 10) out.arcs.push({ cx: +val, cy: null, r: null, a0: null, a1: null });
        else if (code === 20 && out.arcs.length) out.arcs[out.arcs.length - 1].cy = +val;
        else if (code === 40 && out.arcs.length) out.arcs[out.arcs.length - 1].r = +val;
        else if (code === 50 && out.arcs.length) out.arcs[out.arcs.length - 1].a0 = +val;
        else if (code === 51 && out.arcs.length) out.arcs[out.arcs.length - 1].a1 = +val;
        break;
      default: break;
    }
  }
  if (ent === 'LWPOLYLINE' && pl) out.polylines.push(pl);
  if (pl && pl.pts.length) out.polylines.push(pl);
  // LINE 收尾校验
  out.lines = out.lines.filter((l) => l.y1 !== null && l.x2 !== null && l.y2 !== null);
  out.circles = out.circles.filter((c) => c.cy !== null && c.r !== null);
  out.arcs = out.arcs.filter((c) => c.cy !== null && c.r !== null);
  if (out.arcs.length) out.warnings.push(`ARC 圆弧 ${out.arcs.length} 处按外接范围并入外框，圆角轮廓是近似值`);
  if (out.units === 1) { out.warnings.push('DXF 单位是英寸($INSUNITS=1)，已换算 mm'); }
  return out;
}

const DXF_UNITS_TO_MM = { 4: 1, 1: 25.4, 2: 25.4, 5: 10, 0: 1 }; // 4=mm 1/2=inch 5=cm 0/缺省=按 mm 处理并告警

function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}
function polyBBox(pts) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
function holesInside(circles, bbox, pad) {
  return circles.filter((c) =>
    c.cx - c.r >= bbox.x0 - pad && c.cx + c.r <= bbox.x1 + pad &&
    c.cy - c.r >= bbox.y0 - pad && c.cy + c.r <= bbox.y1 + pad);
}
function fmt(n) { return Math.round(n * 100) / 100; }

function resolveDxf(file) {
  let dxf;
  try {
    dxf = parseDxf(readFileSync(file, 'utf8'));
  } catch (e) {
    return { error: `DXF 读取/解析失败：${e.message}` };
  }
  if (dxf.units === null || dxf.units === 0) dxf.warnings.push('DXF 未声明单位($INSUNITS)，按 mm 处理——请核对结构图出图单位');
  const k = DXF_UNITS_TO_MM[dxf.units] ?? 1;
  const closed = dxf.polylines.filter((p) => p.closed && p.pts.length >= 3);
  let polygon = null, bbox = null;
  if (closed.length) {
    closed.sort((a, b) => polyArea(b.pts) - polyArea(a.pts));
    polygon = closed[0].pts.map(([x, y]) => [x * k, y * k]);
    bbox = polyBBox(polygon);
  } else {
    const pts = [
      ...dxf.lines.flatMap((l) => [[l.x1, l.y1], [l.x2, l.y2]]),
      ...dxf.polylines.flatMap((p) => p.pts),
    ];
    if (!pts.length) return { error: 'DXF ENTITIES 里没有可用的线段/多段线轮廓' };
    bbox = polyBBox(pts.map(([x, y]) => [x * k, y * k]));
    polygon = [
      [bbox.x0, bbox.y0], [bbox.x1, bbox.y0], [bbox.x1, bbox.y1], [bbox.x0, bbox.y1],
    ];
    dxf.warnings.push('未找到闭合多段线，外框取全部线段的包围盒（矩形近似）');
  }
  const holes = holesInside(dxf.circles, bbox, 0.01).map((c) => ({
    diameter_mm: fmt(c.r * 2 * k),
    center_mm: [fmt(c.cx * k), fmt(c.cy * k)],
  }));
  return {
    mode: 'dxf', status: 'resolved',
    outline_mm: { width: fmt(bbox.x1 - bbox.x0), height: fmt(bbox.y1 - bbox.y0) },
    polygon_mm: polygon.map(([x, y]) => [fmt(x), fmt(y)]),
    mounting_holes: holes,
    entities: { lines: dxf.lines.length, polylines: dxf.polylines.length, circles: dxf.circles.length, arcs: dxf.arcs.length },
    warnings: dxf.warnings,
    dxf_file: file,
    resolved_by: 'board_outline.mjs --dxf',
    next: '板框+定位孔已解析；限高区与连接器对位仍需结构方确认（2B.3）',
  };
}

function resolveManual(w, h) {
  if (!(w > 0) || !(h > 0)) return { error: '长宽必须为正数' };
  return {
    mode: 'manual', status: 'resolved',
    outline_mm: { width: w, height: h },
    polygon_mm: [[0, 0], [w, 0], [w, h], [0, h]],
    mounting_holes: [],
    warnings: ['手填矩形：定位孔/限高区/连接器对位如有结构要求请补录（2B.3）'],
    resolved_by: 'board_outline.mjs --width/--height',
    next: '矩形板框就绪，可进入布局',
  };
}

function resolveNone() {
  return {
    mode: 'none', status: 'pending_layout',
    outline_mm: null, polygon_mm: null, mounting_holes: [],
    warnings: [],
    resolved_by: 'board_outline.mjs --none',
    next: '无要求→面积最小化：先布局（器件占位+可布线），再由布局结果反推最小板框；本条为占位结论，布局算法落地前不得把尺寸写进 PCB',
  };
}

// ---------- 主流程 ----------
let result, card = null;
if (cardFile) {
  try { card = JSON.parse(readFileSync(cardFile, 'utf8')); }
  catch (e) { console.error(`需求卡读取失败：${e.message}`); process.exit(1); }
  const bo = card.board_outline || {};
  const src = bo.source || (bo.dxf_file ? 'dxf' : (bo.width_mm && bo.height_mm ? 'manual' : 'none'));
  if (src === 'dxf') result = bo.dxf_file ? resolveDxf(bo.dxf_file) : { error: '需求卡 source=dxf 但缺 dxf_file' };
  else if (src === 'manual') result = (bo.width_mm && bo.height_mm) ? resolveManual(bo.width_mm, bo.height_mm) : { error: '需求卡 source=manual 但缺 width_mm/height_mm' };
  else result = resolveNone();
} else if (dxfFile) result = resolveDxf(dxfFile);
else if (width && height) result = resolveManual(width, height);
else result = resolveNone();

// 图片直接拒绝（2B.2：图片不能变板框）
const imgHint = card && card.board_outline && card.board_outline.reference_image;
if (imgHint && result.mode === 'none') {
  result.warnings.push(`存在底图 ${imgHint}：仅作参考，不能转板框——请手填长宽或提供 DXF`);
}

if (result.error) { console.error(result.error); process.exit(1); }

if (updateCard && card) {
  card.board_outline.resolution = {
    status: result.status,
    outline_mm: result.outline_mm || undefined,
    polygon_mm: result.polygon_mm || undefined,
    mounting_holes: result.mounting_holes,
    warnings: result.warnings,
    resolved_by: result.resolved_by,
  };
  if (result.status === 'resolved' && result.outline_mm) {
    // 强制卡点：板框不过不许进原理图
    card.forced_gates = { ...(card.forced_gates || {}), outline_ok: true };
  }
  writeFileSync(cardFile, JSON.stringify(card, null, 2) + '\n', 'utf8');
  result.card_updated = cardFile;
}

console.log(JSON.stringify(result, null, 2));
