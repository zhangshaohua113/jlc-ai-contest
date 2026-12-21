// 规划：把简单网络从"短引线(30)+网络名"改成真实走线（保留网络名）
// 输入 sch_dump.json + design；输出 plan.json + 校验结果
// 原理图走线规划器：把 np<=4 且跨度<=800 的简单网络从「30单位短引线+网络名」改画为真实正交折线（保留网名）
// 用法：node sch_wire_plan.mjs [--dump sch_dump.json] [--design 42-stepper.json] [--out wire_plan.json]
// 说明：纯离线；输出 plan.json 后由 invoke 脚本在 EDA 内删除旧短引线并按折线 create 导线；分支（T 接）继承网名
import { readFileSync, writeFileSync } from 'node:fs';;

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const dumpPath = resolve(arg('--dump', resolve(HERE, '../designs/42-sch-dump.json')));
const designPath = resolve(arg('--design', resolve(HERE, '../designs/42-stepper.json')));
const outPath = resolve(arg('--out', resolve(HERE, '../designs/42-wire-plan.json')));
const dump = JSON.parse(readFileSync(dumpPath, 'utf8'));
const design = JSON.parse(readFileSync(designPath, 'utf8'));

const G = 5, X0 = 0, Y0 = 0, NX = 324, NY = 232; // x:0..1615 y:0..1155
const toI = (v) => Math.round(v / G);

// ---------- 引脚净表 ----------
const DIRV = { 0: [1, 0], 180: [-1, 0], 90: [0, 1], 270: [0, -1] };
const gl = (x, y) => (x - X0) / G + ((y - Y0) / G) * NX;
const cellOf = (ix, iy) => iy * NX + ix;

const pins = [];
const pinKey = new Map(); // d|n -> pin index
for (const p of dump.parts) {
  for (const q of p.pins) {
    const dv = DIRV[q.rot];
    if (!dv) { console.log('UNKNOWN ROT', p.d, q.n, q.rot); continue; }
    const pin = { d: p.d, n: q.n, name: q.name, x: q.x, y: q.y, rot: q.rot, dx: dv[0], dy: dv[1], sx: q.x + dv[0] * 30, sy: q.y + dv[1] * 30, net: null, si: -1, tip: q.x - dv[0] * 10, tiy: q.y - dv[1] * 10 };
    pinKey.set(p.d + '|' + q.n, pins.length);
    pins.push(pin);
  }
}
// 匹配 design.nets
let miss = [];
for (const [net, specs] of Object.entries(design.nets)) {
  for (const spec of specs) {
    const i = spec.indexOf(':'), d = spec.slice(0, i), tok = spec.slice(i + 1);
    let cand = pins.filter(p => p.d === d && p.n === tok);
    if (!cand.length) cand = pins.filter(p => p.d === d && p.name === tok);
    if (!cand.length && tok.endsWith('*')) { const pre = tok.slice(0, -1).toUpperCase(); cand = pins.filter(p => p.d === d && String(p.name).toUpperCase().startsWith(pre)); }
    if (cand.length !== 1 && !(tok.endsWith('*') && cand.length > 1)) { miss.push(`${net} ${spec} -> ${cand.length}`); continue; }
    for (const c of cand) {
      if (c.net && c.net !== net) { miss.push(`CONFLICT ${spec} ${c.net} vs ${net}`); continue; }
      c.net = net;
    }
  }
}
if (miss.length) { console.log('MISS/CONFLICT:', miss.slice(0, 20)); }
const ncPins = pins.filter(p => !p.net);
console.log('pins', pins.length, 'connected', pins.length - ncPins.length, 'nc', ncPins.length, ncPins.map(p => p.d + '.' + p.n).join(' '));

// ---------- 旧短线 ----------
const wires = dump.wires.map(w => ({ id: w.id, net: w.net, x1: w.line[0], y1: w.line[1], x2: w.line[2], y2: w.line[3] }));
// 给引脚找 stub wire
for (const p of pins) {
  const w = wires.find(w => w.net === p.net && ((w.x1 === p.sx && w.y1 === p.sy) || (w.x2 === p.sx && w.y2 === p.sy)));
  if (p.net && !w) { console.log('NO STUB for', p.d, p.n, p.net); continue; }
  if (w) p.si = wires.indexOf(w);
}
// 每条 stub 只属于一个 pin
const usedWires = new Set(pins.filter(p => p.si >= 0).map(p => p.si));
console.log('wires', wires.length, 'mapped stubs', usedWires.size);

// ---------- 器件本体矩形 ----------
const bodies = [];
for (const p of dump.parts) {
  const xs = p.pins.map(q => q.x), ys = p.pins.map(q => q.y);
  let x1 = Math.min(...xs), x2 = Math.max(...xs), y1 = Math.min(...ys), y2 = Math.max(...ys);
  const allUp = p.pins.every(q => q.rot === 90), allDn = p.pins.every(q => q.rot === 270);
  const allL = p.pins.every(q => q.rot === 180), allR = p.pins.every(q => q.rot === 0);
  if (x2 - x1 >= 12 && y2 - y1 >= 12) { x1 += 10; x2 -= 10; y1 += 10; y2 -= 10; } // 双列/矩阵
  else if (x2 - x1 >= 12) { // 单行
    if (allUp) { y2 = y1 - 5; y1 = y2 - 40; x1 -= 5; x2 += 5; }
    else if (allDn) { y1 = y2 + 5; y2 = y1 + 40; x1 -= 5; x2 += 5; }
    else { x1 += 10; x2 -= 10; y1 -= 8; y2 += 8; }
  } else { // 单列
    if (allL) { { const px = x1; x1 = px + 5; x2 = px + 45; } y1 -= 5; y2 += 5; }
    else if (allR) { const px = x2; x2 = px - 5; x1 = px - 45; y1 -= 5; y2 += 5; }
    else { x1 -= 10; x2 += 10; y1 += 5; y2 -= 5; }
  }
  if (x2 < x1) { const m = (x1 + x2) / 2; x1 = m - 4; x2 = m + 4; }
  if (y2 < y1) { const m = (y1 + y2) / 2; y1 = m - 4; y2 = m + 4; }
  bodies.push({ d: p.d, x1, y1, x2, y2 });
}
// ---------- 选网 ----------
const netPins = {};
for (const p of pins) if (p.net) (netPins[p.net] = netPins[p.net] || []).push(p);
const EXCLUDE = new Set(['GND', '3V3', '24V', '5V', 'VIN_F', 'VIN_RAW']);
const selected = [];
for (const [net, ps] of Object.entries(netPins)) {
  if (EXCLUDE.has(net)) continue;
  const n = ps.length; if (n > 4) continue;
  const xs = ps.map(p => p.x), ys = ps.map(p => p.y);
  const span = Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys);
  if (span > 800) continue;
  selected.push({ net, ps, span, n });
}
selected.sort((a, b) => a.n - b.n || a.span - b.span);
console.log('selected', selected.length, selected.map(s => s.net).join(','));

// ---------- A* ----------
class Heap {
  constructor() { this.a = []; }
  push(f, s) { const a = this.a; a.push([f, s]); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a; const top = a[0]; const last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { let l = i * 2 + 1, r = l + 1, m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } } return top; }
  get size() { return this.a.length; }
}

const NSTATE = NX * NY * 4;
const gArr = new Float32Array(NSTATE);
const parent = new Int32Array(NSTATE);
const DX = [1, -1, 0, 0], DY = [0, 0, 1, -1]; // E W N(+y) S(-y)
const dOfVec = (dx, dy) => dx === 1 ? 0 : dx === -1 ? 1 : dy === 1 ? 2 : 3;

let obstacles = null; // {pinsAt: Map cell->net (null for NC), segs: [], bodies}

function buildObstacleIndex(segs) {
  // segs: array of {net,x1,y1,x2,y2}
  const endMark = new Uint8Array(NX * NY);
  const covH = new Uint8Array(NX * NY), covV = new Uint8Array(NX * NY);
  const byH = new Map(), byV = new Map(); // coordinate -> intervals
  const addH = (y, x1, x2, n) => { const iy = toI(y); for (let ix = toI(x1); ix <= toI(x2); ix++) { const c = cellOf(ix, iy); covH[c] += n; } const k = iy; (byH.get(k) || byH.set(k, []).get(k)).push([x1, x2]); };
  const addV = (x, y1, y2, n) => { const ix = toI(x); for (let iy = toI(y1); iy <= toI(y2); iy++) { const c = cellOf(ix, iy); covV[c] += n; } const k = ix; (byV.get(k) || byV.set(k, []).get(k)).push([y1, y2]); };
  for (const s of segs) {
    if (s.y1 === s.y2) { addH(s.y1, Math.min(s.x1, s.x2), Math.max(s.x1, s.x2), 3); }
    else { addV(s.x1, Math.min(s.y1, s.y2), Math.max(s.y1, s.y2), 3); }
    // 端点标记（含 1 个网格容差：精确端点格 + 邻格？）只精确端点
    for (const [ex, ey] of [[s.x1, s.y1], [s.x2, s.y2]]) { if (ex % G === 0 && ey % G === 0) endMark[cellOf(toI(ex), toI(ey))] = 1; }
  }
  // 内部覆盖：水平段端点不算 interior，用端点已标记替代；covH 会把端点也算覆盖 => 修正：把端点格从 cov 中扣除会与端点标记重叠，直接规定 covH/covV 含端点但 endMark 优先阻止
  const bodyMark = new Uint8Array(NX * NY);
  for (const b of bodies) { for (let ix = Math.max(0, Math.ceil((b.x1) / G)); ix <= Math.min(NX - 1, Math.floor(b.x2 / G)); ix++) for (let iy = Math.max(0, Math.ceil(b.y1 / G)); iy <= Math.min(NY - 1, Math.floor(b.y2 / G)); iy++) bodyMark[cellOf(ix, iy)] = 1; }
  return { endMark, covH, covV, byH, byV, bodyMark };
}

function route(net, startPin, goalPinsOrTree, treeCellSet) {
  // obstacles: segs from global list excluding net's own
  const ownStubIdx = new Set(netPins[net].map(p => p.si));
  const segs = obstacles.segs.filter(s => s.net !== net && !(s.stubOf != null && netPins[net].some(p => p.si === s.stubOf)));
  const idx = buildObstacleIndex(segs);
  // pin points of other nets (including NC)
  const pinBlock = new Uint8Array(NX * NY); // 1=other pin
  const nearPin = new Uint8Array(NX * NY);
  for (const p of pins) {
    if (p.net === net) continue;
    const c = cellOf(toI(p.x), toI(p.y)); pinBlock[c] = 1;
  }
  for (const p of pins) {
    if (p.net === net) continue;
    const cx = toI(p.x), cy = toI(p.y);
    for (let ix = cx - 2; ix <= cx + 2; ix++) for (let iy = cy - 2; iy <= cy + 2; iy++) {
      if (ix < 0 || iy < 0 || ix >= NX || iy >= NY) continue;
      const cheb = Math.max(Math.abs(ix - cx), Math.abs(iy - cy));
      const c = cellOf(ix, iy);
      nearPin[c] = Math.max(nearPin[c], cheb === 1 ? 2 : 1);
    }
  }
  // 邻线光晕
  const halo = new Uint8Array(NX * NY);
  for (let iy = 1; iy < NY - 1; iy++) for (let ix = 1; ix < NX - 1; ix++) {
    const c = cellOf(ix, iy);
    if (idx.covH[c] > 0 || idx.covV[c] > 0) continue;
    let adj = false;
    for (let dx = -1; dx <= 1 && !adj; dx++) for (let dy = -1; dy <= 1; dy++) { const n = cellOf(ix + dx, iy + dy); if (idx.covH[n] > 0 || idx.covV[n] > 0) { adj = true; break; } }
    if (adj) halo[c] = 1;
  }
  // own-net pins allowed; goals:
  const goals = new Set();
  let goalCell = -1;
  if (treeCellSet) { for (const c of treeCellSet) goals.add(c); }
  else { goalCell = cellOf(toI(goalPinsOrTree[0].x), toI(goalPinsOrTree[0].y)); goals.add(goalCell); }
  // heuristic: multi-source BFS distance (Manhattan) to nearest goal
  const H = new Int16Array(NX * NY).fill(30000);
  for (const c of goals) H[c] = 0;
  for (let iy = 0; iy < NY; iy++) for (let ix = 0; ix < NX; ix++) { const c = cellOf(ix, iy); let v = H[c]; if (ix > 0) v = Math.min(v, H[c - 1] + 1); if (iy > 0) v = Math.min(v, H[c - NX] + 1); H[c] = v; }
  for (let iy = NY - 1; iy >= 0; iy--) for (let ix = NX - 1; ix >= 0; ix--) { const c = cellOf(ix, iy); let v = H[c]; if (ix < NX - 1) v = Math.min(v, H[c + 1] + 1); if (iy < NY - 1) v = Math.min(v, H[c + NX] + 1); H[c] = v; }

  const passThrough = (c) => (idx.covH[c] > 0 || idx.covV[c] > 0) && !idx.bodyMark[c];
  const cellBlocked = (c) => pinBlock[c] || idx.bodyMark[c] || idx.endMark[c] || (idx.covH[c] > 0 && idx.covV[c] > 0 && !passThroughExtra(c, idx));

  function passThroughExtra(c, idx) {
    // 同时被横竖覆盖：若两条线只是交叉经过此格，也是 pass-through（但必须直穿两个方向都不可行）→ 简化：视为不可进入
    return false;
  }

  gArr.fill(1e9); parent.fill(-1);
  const startCell = cellOf(toI(startPin.x), toI(startPin.y));
  const startDir = dOfVec(startPin.dx, startPin.dy);
  const goalDir = treeCellSet ? -1 : (startDir ^ 1); // 2-pin: 目标引脚逆向进入 = 出线方向取反 (E<->W idx0<->1; N<->S idx2<->3 需显式映射)
  const oppDir = (d) => d === 0 ? 1 : d === 1 ? 0 : d === 2 ? 3 : 2;
  const dst = treeCellSet ? null : goalPinsOrTree[0];
  const needDir = treeCellSet ? -1 : oppDir(dOfVec(dst.dx, dst.dy));
  const heap = new Heap();
  const sState = startCell * 4 + startDir;
  gArr[sState] = 0; parent[sState] = -2; heap.push(H[startCell], sState);
  let found = -1;
  while (heap.size) {
    const [f, st] = heap.pop();
    const c = st >> 2, dir = st & 3;
    const g = gArr[st];
    if (treeCellSet) { if (goals.has(c) && c !== startCell) { found = st; break; } }
    else if (c === goalCell && dir === needDir) { found = st; break; }
    if (g > f) continue;
    const ix = c % NX, iy = (c - ix) / NX;
    const isPass = passThrough(c) && c !== startCell;
    for (let nd = 0; nd < 4; nd++) {
      if (isPass && nd !== dir) continue;
      if (st === sState && nd !== startDir) continue; // 首步须沿引脚出线方向
      const nx = ix + DX[nd], ny = iy + DY[nd];
      if (nx < 0 || ny < 0 || nx >= NX || ny >= NY) continue;
      // 边界留白
      if (nx <= 1 || ny <= 1 || nx >= NX - 2 || ny >= NY - 2) continue;
      const nc = cellOf(nx, ny);
      if (pinBlock[nc] || idx.bodyMark[nc]) continue;
      if (nc === startCell && st !== sState) continue; // 不回穿起点引脚
      if (!treeCellSet && nc === goalCell && nd !== needDir) continue; // 目标引脚须从外侧进入
      if (idx.endMark[nc]) continue;
      // 穿过别网导线：必须垂直穿越（水平线只能竖直方向穿过）
      const ch = idx.covH[nc] > 0, cv = idx.covV[nc] > 0;
      let crossCost = 0;
      if (ch || cv) {
        const horizMove = DX[nd] !== 0;
        if (horizMove && ch) continue; // 沿水平线方向进入（含共线/垂直碰线格）禁止
        if (!horizMove && cv) continue;
        if (horizMove && cv) crossCost += 24; else if (!horizMove && ch) crossCost += 24;
        // 若同时被横竖覆盖，上面至少一条不满足 -> 已被 continue
      }
      // 共线重叠（沿别网线段方向）
      const horizMove = DX[nd] !== 0;
      if (horizMove) {
        const y = Y0 + iy * G; const xa = X0 + Math.min(ix, nx) * G, xb = X0 + Math.max(ix, nx) * G;
        const list = idx.byH.get(iy);
        if (list) { let bad = false; for (const [x1, x2] of list) { if (Math.max(x1, xa) < Math.min(x2, xb)) { bad = true; break; } } if (bad) continue; }
      } else {
        const x = X0 + ix * G; const ya = Y0 + Math.min(iy, ny) * G, yb = Y0 + Math.max(iy, ny) * G;
        const list = idx.byV.get(ix);
        if (list) { let bad = false; for (const [y1, y2] of list) { if (Math.max(y1, ya) < Math.min(y2, yb)) { bad = true; break; } } if (bad) continue; }
      }
      // 不能进入 own-net 其他未连接引脚? 允许（同网）。不处理。
      let step = 1;
      if (nd !== dir) step += 10;
      step += crossCost;
      if (nearPin[nc] === 2) step += 45; else if (nearPin[nc] === 1) step += 12;
      if (halo[nc] && !(ch || cv)) step += 14;
      // 禁止贴着器件矩形外侧 1 格内? 不加
      const ng = g + step;
      const ns = nc * 4 + nd;
      if (ng < gArr[ns]) { gArr[ns] = ng; parent[ns] = st; heap.push(ng + H[nc], ns); }
    }
  }
  if (found < 0) return null;
  // 回溯
  const cells = [];
  let cur = found;
  while (cur >= 0) { cells.push(cur >> 2); cur = parent[cur]; }
  cells.reverse();
  return cells; // 从 startCell 到 goalCell
}

// ---------- 主流程 ----------
// 障碍线集合：所有非选定网的 stub + 已布新线（同时把选定网尚未处理的 stub 也算作保护，避免别的网占位）
const selectedNets = new Set(selected.map(s => s.net));
const newSegs = [];
const doneNets = new Set();
const plan = [];
let fails = [];

function currentSegs(net) {
  const out = [];
  for (const w of wires) {
    if (w.net === net) continue; // 本网 stub 将被删
    if (selectedNets.has(w.net)) {
      if (doneNets.has(w.net)) continue; // 已删 stub（已被新线替代）
    }
    out.push({ net: w.net, x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2 });
  }
  for (const s of newSegs) if (s.net !== net) out.push(s);
  return out;
}

function simplify(pts) {
  const p = [];
  for (const [x, y] of pts) { if (p.length && p[p.length - 1][0] === x && p[p.length - 1][1] === y) continue; p.push([x, y]); }
  const out = [];
  for (const pt of p) {
    while (out.length >= 2) {
      const a = out[out.length - 2], b = out[out.length - 1], c = pt;
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
      if (cross === 0 && dot > 0) out.pop(); else break;
    }
    out.push(pt);
  }
  return out;
}
const cellsToPts = (cells) => cells.map(c => { const ix = c % NX, iy = (c - ix) / NX; return [X0 + ix * G, Y0 + iy * G]; });

for (const sel of selected) {
  const net = sel.net, ps = sel.ps;
  obstacles = { segs: currentSegs(net) };
  // 顺序：从第一个引脚开始，先连最近的一对
  let order = ps.slice();
  // 找最近对做首两引脚
  let best = [0, 1], bd = 1e9;
  for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) { const dd = Math.abs(order[i].x - order[j].x) + Math.abs(order[i].y - order[j].y); if (dd < bd) { bd = dd; best = [i, j]; } }
  const first = order[best[0]], second = order[best[1]];
  const rest = order.filter((p, i) => i !== best[0] && i !== best[1]);
  // 首对（不行就反向）
  let cells = route(net, first, [second], null);
  let src = first, dst = second;
  if (!cells) { cells = route(net, second, [first], null); src = second; dst = first; }
  if (!cells) { fails.push(net + ' (pair)'); continue; }
  const pts0 = simplify(cellsToPts(cells));
  const polys = [pts0];
  const trees = [{ cells: new Set(cells), pts: pts0 }];
  let okNet = true;
  for (const p of rest) {
    const treeCells = new Set(); for (const t of trees) for (const c of t.cells) treeCells.add(c);
    const cells2 = route(net, p, null, treeCells);
    if (!cells2) { okNet = false; fails.push(net + ' (branch ' + p.d + '.' + p.n + ')'); break; }
    const pts = simplify(cellsToPts(cells2));
    if (pts.length < 2) { okNet = false; fails.push(net + ' empty branch'); break; }
    polys.push(pts);
    trees.push({ cells: new Set(cells2), pts });
  }
  if (!okNet) {
    // 失败网络整体保留 stub（plan 里只加入完整成功的）
    continue;
  }
  // 输出 plan（删除本网所有 stub）
  const del = ps.map(p => wires[p.si].id);
  for (const pts of polys) {
    for (let i = 0; i + 1 < pts.length; i++) newSegs.push({ net, x1: pts[i][0], y1: pts[i][1], x2: pts[i + 1][0], y2: pts[i + 1][1] });
  }
  plan.push({ net, del, polys });
  doneNets.add(net);
}

console.log('planned nets', plan.length, '/', selected.length, 'fails', fails);
writeFileSync(outPath, JSON.stringify({ generatedFor: '42-stepper', nets: plan.length, fails, plan }, null, 1));

// ---------- 离线校验 ----------
const finalWires = [];
for (const w of wires) { if (selectedNets.has(w.net) && doneNets.has(w.net)) continue; finalWires.push({ net: w.net, x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2, old: true }); }
for (const p of plan) for (const pts of p.polys) for (let i = 0; i + 1 < pts.length; i++) finalWires.push({ net: p.net, x1: pts[i][0], y1: pts[i][1], x2: pts[i + 1][0], y2: pts[i + 1][1], old: false });

const bad = [];
const warn = [];
let crossings = 0;
const onSeg = (x, y, w, interior) => {
  if (w.y1 === w.y2 && y === w.y1) { const x1 = Math.min(w.x1, w.x2), x2 = Math.max(w.x1, w.x2); return interior ? (x > x1 && x < x2) : (x >= x1 && x <= x2); }
  if (w.x1 === w.x2 && x === w.x1) { const y1 = Math.min(w.y1, w.y2), y2 = Math.max(w.y1, w.y2); return interior ? (y > y1 && y < y2) : (y >= y1 && y <= y2); }
  return false;
};
// 1) 新线全为横竖线、端点在网格
for (const w of finalWires) {
  if (!w.old && !(w.x1 === w.x2 || w.y1 === w.y2)) bad.push('diag seg ' + JSON.stringify(w));
}
// 2) 线段两两：不同网的端点触碰/共线重叠 => 短路；同网重复线也报
for (let i = 0; i < finalWires.length; i++) {
  const a = finalWires[i];
  for (let j = i + 1; j < finalWires.length; j++) {
    const b = finalWires[j];
    if (a.net === b.net) {
      // 同网共线重叠也提示
      if (a.y1 === a.y2 && b.y1 === b.y2 && a.y1 === b.y1) { const ax = [Math.min(a.x1, a.x2), Math.max(a.x1, a.x2)], bx = [Math.min(b.x1, b.x2), Math.max(b.x1, b.x2)]; if (Math.max(ax[0], bx[0]) < Math.min(ax[1], bx[1])) warn.push('same-net overlap ' + a.net); }
      if (a.x1 === a.x2 && b.x1 === b.x2 && a.x1 === b.x1) { const ay = [Math.min(a.y1, a.y2), Math.max(a.y1, a.y2)], by = [Math.min(b.y1, b.y2), Math.max(b.y1, b.y2)]; if (Math.max(ay[0], by[0]) < Math.min(ay[1], by[1])) warn.push('same-net overlap ' + a.net); }
      continue;
    }
    const touch = onSeg(b.x1, b.y1, a, false) || onSeg(b.x2, b.y2, a, false) || onSeg(a.x1, a.y1, b, false) || onSeg(a.x2, a.y2, b, false);
    let overlap = false;
    if (a.y1 === a.y2 && b.y1 === b.y2 && a.y1 === b.y1) { const ax = [Math.min(a.x1, a.x2), Math.max(a.x1, a.x2)], bx = [Math.min(b.x1, b.x2), Math.max(b.x1, b.x2)]; if (Math.max(ax[0], bx[0]) < Math.min(ax[1], bx[1])) overlap = true; }
    if (a.x1 === a.x2 && b.x1 === b.x2 && a.x1 === b.x1) { const ay = [Math.min(a.y1, a.y2), Math.max(a.y1, a.y2)], by = [Math.min(b.y1, b.y2), Math.max(b.y1, b.y2)]; if (Math.max(ay[0], by[0]) < Math.min(ay[1], by[1])) overlap = true; }
    if (touch || overlap) bad.push(`SHORT ${a.net}(${a.x1},${a.y1})-(${a.x2},${a.y2}) x ${b.net}(${b.x1},${b.y1})-(${b.x2},${b.y2})`);
    // 十字交叉（中段互穿）
    if ((a.old || b.old) && !touch && !overlap) {
      if (a.y1 === a.y2 && b.x1 === b.x2) { const x = b.x1, y = a.y1; if (x > Math.min(a.x1, a.x2) && x < Math.max(a.x1, a.x2) && y > Math.min(b.y1, b.y2) && y < Math.max(b.y1, b.y2)) crossings++; }
      if (b.y1 === b.y2 && a.x1 === a.x2) { const x = a.x1, y = b.y1; if (x > Math.min(b.x1, b.x2) && x < Math.max(b.x1, b.x2) && y > Math.min(a.y1, a.y2) && y < Math.max(a.y1, a.y2)) crossings++; }
    }
  }
}
// 3) 引脚与线段：其他网/NC 接触 => 短路
for (const p of pins) {
  for (const w of finalWires) {
    if (onSeg(p.x, p.y, w, false)) {
      if (p.net !== w.net) bad.push(`PIN TOUCH ${p.d}.${p.n}(${p.net}) by wire ${w.net} old=${!!w.old}`);
    }
  }
}
// 4) 新线端点在器件本体矩形内（美观检查）
for (const w of finalWires) {
  if (w.old) continue;
  for (const b of bodies) {
    if (b.x1 < w.x2 && b.x2 > w.x1 && b.y1 < w.y2 && b.y2 > w.y1) { /* 粗筛，精确略 */ }
  }
}
// 5) 选定网络：仅靠新线几何连通所有引脚
for (const p of plan) {
  const ps = netPins[p.net];
  const segs = [];
  for (const pts of p.polys) for (let i = 0; i + 1 < pts.length; i++) segs.push({ x1: pts[i][0], y1: pts[i][1], x2: pts[i + 1][0], y2: pts[i + 1][1] });
  const n = ps.length, sz = segs.length, par = Array.from({ length: n + sz }, (_, i) => i);
  const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  const uni = (a, b) => { a = find(a); b = find(b); if (a !== b) par[a] = b; };
  for (let i = 0; i < sz; i++) for (let j = i + 1; j < sz; j++) if (onSeg(segs[j].x1, segs[j].y1, segs[i], false) || onSeg(segs[j].x2, segs[j].y2, segs[i], false) || onSeg(segs[i].x1, segs[i].y1, segs[j], false) || onSeg(segs[i].x2, segs[i].y2, segs[j], false)) uni(n + i, n + j);
  for (let i = 0; i < n; i++) for (let k = 0; k < sz; k++) if (onSeg(ps[i].x, ps[i].y, segs[k], false)) uni(i, n + k);
  const roots = new Set(ps.map((_, i) => find(i)));
  if (roots.size !== 1) bad.push('NET NOT TIED ' + p.net + ' roots=' + roots.size);
  // 分支端点应落在已有线/引脚上
  for (let pi = 1; pi < p.polys.length; pi++) {
    const pts = p.polys[pi]; const last = pts[pts.length - 1];
    let hit = false;
    for (const q of p.polys.slice(0, pi)) for (let i = 0; i + 1 < q.length; i++) if (onSeg(last[0], last[1], { x1: q[i][0], y1: q[i][1], x2: q[i + 1][0], y2: q[i + 1][1] }, false)) hit = true;
    if (!hit) bad.push('BRANCH DANGLING ' + p.net + ' at ' + last);
  }
}
console.log('final wires', finalWires.length, 'new', finalWires.filter(w => !w.old).length);
console.log('bad', bad.length, bad.slice(0, 25));
console.log('warn', [...new Set(warn)].slice(0, 10), 'crossings with old stubs', crossings);
console.log(bad.length === 0 ? 'SIM OK' : 'SIM FAIL');
