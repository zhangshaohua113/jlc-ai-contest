#!/usr/bin/env node
// 原理图布局规则检查 —— 只读
// 规则（来自用户经验）：
//   BENT_WIRE       导线折弯过多（两折 Z 形绕行记 info；无分叉 >=3 折才 warn）
//   NETFLAG_FACING  符号朝向背离导线：竖线须反向；横线须垂直（GND 朝下/电源朝上，倒置 warn；顺线压线 error）
//   PORT_AXIS       端口图形未顺着导线方向朝外（横向导线横放、竖向导线竖放）
//   SYMBOL_DANGLING 符号锚点未落在任何导线端点
//   DANGLING_WIRE   无网名的导线端点没接到任何引脚/符号/其它导线（废线）
//   LABELED_STUB    带可见网名的 stub 自由端（跨模块连接，合法，info）
//   PIN_NOT_WIRED   引脚没有导线经过（已标 No-Connect 的除外）
//   LABEL_FOLD      网络名标签折叠：压自己导线 / 压别的标签或名字（折返自压）
//   (GND 符号本身即接地标识，不计入 NO_NAME_NET)
// skipped 语义：算不出的检查项记入 skipped（附原因），不参与 error/warn 判定，不许假绿
// 用法：node eda-bridge/scripts/layout_lint.mjs [--save]
// 退出码：0=无 error，1=有 error，2=环境不通

import { execSync } from 'node:child_process';
import { writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT_DIR = join(HERE, '..', 'reports');

function run(args, timeout = 180000) {
  return execSync('lceda-pro ' + args.join(' ') + ' 2>&1', {
    encoding: 'utf8', timeout, maxBuffer: 50 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function pickJson(raw) {
  const line = raw.split(/\r?\n/).map((s) => s.trim()).find((s) => s.startsWith('{'));
  if (!line) throw new Error('无 JSON 输出: ' + raw.slice(0, 200));
  return JSON.parse(line);
}
function session() {
  const j = pickJson(run(['session', 'list'], 60000));
  const alive = (j.value || []).filter((s) => s.status === 'alive');
  if (!alive.length) throw new Error('没有 alive 会话');
  return alive[alive.length - 1].sessionId;
}
function invoke(sess, code) {
  const f = join(mkdtempSync(join(tmpdir(), 'lint-')), 'c.js');
  writeFileSync(f, code, 'utf8');
  const j = pickJson(run(['invoke', '--session', sess, '--code-file', f, '--timeout', '120000']));
  if (!j.ok) throw new Error(j.err || 'invoke 失败');
  return j.value;
}

const SNAP = [
  'const bb = async function (id) {',
  '  try { const r = await eda.sch_Primitive.getPrimitivesBBox([id]); const b = Array.isArray(r) ? r[0] : r;',
  '    if (!b || b.minX === undefined || (b.minX === 0 && b.maxX === 0)) return null;',
  '    return { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY }; } catch (e) { return null; }',
  '};',
  'const c = await eda.sch_PrimitiveComponent.getAll();',
  'const comps = [], syms = [];',
  'for (const k of Object.keys(c || {})) {',
  '  const v = c[k]; if (!v) continue;',
  '  if (v.componentType === "sheet") continue;',
  '  const base = { x: Math.round(v.x), y: Math.round(v.y), r: v.rotation || 0, id: v.primitiveId };',
  '  if (v.componentType === "netflag" || v.componentType === "netport") {',
  '    const s = Object.assign({ t: v.componentType, net: v.net || "" }, base);',
  '    s.bb = await bb(v.primitiveId);',
  '    syms.push(s);',
  '  } else if (v.componentType === "part") {',
  '    const o = Object.assign({ d: v.designator || "", t: "part" }, base, { pins: [] });',
  '    try { const ps = await v.getAllPins(); o.pins = (ps || []).map(function (p) { return { n: p.pinNumber, x: Math.round(p.x), y: Math.round(p.y), nc: !!p.noConnected }; }); } catch (e) {}',
  '    o.bb = await bb(v.primitiveId);',
  '    comps.push(o);',
  '  }',
  '}',
  'const w = await eda.sch_PrimitiveWire.getAll();',
  'const wires = [];',
  'const wireIds = new Set();',
  'for (const k of Object.keys(w || {})) {',
  '  const v = w[k]; if (!v) continue;',
  '  if (v.primitiveId) wireIds.add(v.primitiveId);',
  '  wires.push({ id: v.primitiveId, net: v.net || "", line: v.line || [] });',
  '}',
  '// 可见文字（位号/值/符号名），按父图元归属',
  'const txts = [];',
  'const wireLabels = [];',
  'const known = new Set([].concat(comps.map(function (o) { return o.id; }), syms.map(function (o) { return o.id; })));',
  'const a = await eda.sch_PrimitiveAttribute.getAll();',
  'for (const k of Object.keys(a || {})) {',
  '  const v = a[k]; if (!v || !v.valueVisible) continue;',
  '  if (wireIds.has(v.parentPrimitiveId)) { const wb = await bb(v.primitiveId); wireLabels.push({ parent: v.parentPrimitiveId, txt: String(v.value || ""), bb: wb }); continue; }',
  '  if (!known.has(v.parentPrimitiveId)) continue;',
  '  const b = await bb(v.primitiveId); if (!b) continue;',
  '  txts.push({ parent: v.parentPrimitiveId, key: v.key, rot: ((v.rotation || 0) % 360 + 360) % 360, txt: (v.key === "Name" || v.key === "Designator") ? String(v.value) : v.key, bb: b });',
  '}',
  '// 独立文字（模块标题）',
  'const texts = [];',
  'const tp = await eda.sch_PrimitiveText.getAll();',
  'for (const k of Object.keys(tp || {})) {',
  '  const v = tp[k]; if (!v || !v.primitiveId) continue;',
  '  const b = await bb(v.primitiveId); if (!b) continue;',
  '  texts.push({ txt: String(v.text || v.content || v.value || ""), bb: b });',
  '}',
  '// 模块虚线框',
  'const rects = [];',
  'const rc = await eda.sch_PrimitiveRectangle.getAll();',
  'for (const k of Object.keys(rc || {})) {',
  '  const v = rc[k]; if (!v) continue;',
  '  rects.push({ L: v.topLeftX, B: v.topLeftY - v.height, R: v.topLeftX + v.width, T: v.topLeftY });',
  '}',
  'return { comps: comps, syms: syms, wires: wires, txts: txts, texts: texts, wireLabels: wireLabels, rects: rects };',
].join('\n');

const GND_UP = 180, GND_DOWN = 0, GND_LEFT = 270, GND_RIGHT = 90;
const PWR_UP = 0, PWR_DOWN = 180, PWR_LEFT = 90, PWR_RIGHT = 270;

// EDA 存储折线时会闭合（末点=首点）并可能把同网络多段合并成一棵"树"。
// 结果就是数组里混进斜线段（纯伪影，真实导线都是横平竖直的）。
// 所以先把斜线段丢掉，只留横/竖段，再按图统计真正的折弯。
// 同一段出现两次（原路返回）是用户画"真三分叉"的既定手法，不算重复。
function wireSegments(L) {
  const segs = [];
  let foldbacks = 0;
  const seen = new Set();
  for (let i = 0; i + 3 < L.length; i += 2) {
    const x1 = Math.round(L[i]), y1 = Math.round(L[i + 1]);
    const x2 = Math.round(L[i + 2]), y2 = Math.round(L[i + 3]);
    if (x1 !== x2 && y1 !== y2) continue;
    if (x1 === x2 && y1 === y2) continue;
    const k = [x1, y1, x2, y2].join(',');
    const kr = [x2, y2, x1, y1].join(',');
    if (seen.has(k) || seen.has(kr)) { foldbacks++; continue; }
    seen.add(k);
    segs.push([x1, y1, x2, y2]);
  }
  return { segs, foldbacks };
}

function countBends(segs) {
  const deg = new Map(), dirs = new Map();
  const touch = (x, y, h) => {
    const k = x + ',' + y;
    deg.set(k, (deg.get(k) || 0) + 1);
    if (!dirs.has(k)) dirs.set(k, { h: false, v: false });
    const d = dirs.get(k);
    if (h) d.h = true; else d.v = true;
  };
  for (const [x1, y1, x2, y2] of segs) {
    if (y1 === y2) { touch(x1, y1, true); touch(x2, y2, true); }
    else { touch(x1, y1, false); touch(x2, y2, false); }
  }
  let corners = 0, junctions = 0;
  for (const [k, d] of deg) {
    if (d >= 3) junctions++;
    else if (d === 2 && dirs.get(k).h && dirs.get(k).v) corners++;
  }
  return { corners, junctions };
}

function analyze(snap) {
  const issues = [];
  const add = (lv, rule, d) => issues.push({ level: lv, rule, detail: d });
  const skipped = [];
  const skip = (rule, d) => skipped.push({ rule, detail: d });

  // 1. 导线折弯（按横竖段重建后统计真正的折角）
  for (const w of snap.wires) {
    const { segs, foldbacks } = wireSegments(w.line || []);
    const { corners, junctions } = countBends(segs);
    if (corners < 2) continue;
    if (junctions || foldbacks) {
      // 有 T 型分叉点或"原路返回"分叉时，折弯是拓扑结构带来的，不算"七拐八拐"
      add('info', 'BENT_WIRE', `net=${w.net || '(无名)'} 折弯 ${corners} 处，含 ${junctions ? junctions + ' 个分叉点' : ''}${junctions && foldbacks ? ' + ' : ''}${foldbacks ? '原路返回分叉' : ''}（结构性折弯）`);
    } else if (corners <= 2) {
      // 2026-12-23 样板修订：两点错位用 Z 形两折绕行是正常走法，不告警
      add('info', 'BENT_WIRE', `net=${w.net || '(无名)'} 折弯 ${corners} 处（Z 形两折绕行，允许）`);
    } else {
      add('warn', 'BENT_WIRE', `net=${w.net || '(无名)'} 折弯 ${corners} 处（无分叉，属可优化）`);
    }
  }

  // 2. 符号悬空 + 3. 朝向
  const nodeSet = new Set();
  for (const w of snap.wires) {
    const L = w.line || [];
    for (let i = 0; i + 1 < L.length; i += 2) nodeSet.add(Math.round(L[i]) + ',' + Math.round(L[i + 1]));
  }
  for (const s of snap.syms) {
    const key = s.x + ',' + s.y;
    if (!nodeSet.has(key)) {
      add('error', 'SYMBOL_DANGLING', `${s.net}@(${s.x},${s.y}) 没有接在导线端点`);
      continue;
    }
    // 找该符号发出的第一段导线，判断出线方向
    let dir = null;
    for (const w of snap.wires) {
      const L = w.line || [];
      for (let i = 0; i + 3 < L.length; i += 2) {
        // 跳过斜线段：那是 EDA 存储折线时闭合产生的伪影，会误导出线方向
        if ((L[i] !== L[i + 2]) && (L[i + 1] !== L[i + 3])) continue;
        if (Math.round(L[i]) === s.x && Math.round(L[i + 1]) === s.y) {
          const dx = L[i + 2] - L[i], dy = L[i + 3] - L[i + 1];
          if (dx !== 0 || dy !== 0) { dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'up' : 'down'); break; }
        }
        if (Math.round(L[i + 2]) === s.x && Math.round(L[i + 3]) === s.y) {
          const dx = L[i] - L[i + 2], dy = L[i + 1] - L[i + 3];
          if (dx !== 0 || dy !== 0) { dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'up' : 'down'); break; }
        }
      }
      if (dir) break;
    }
    if (!dir) {
      // skipped 语义：算不出出线方向就明说，不参与判定，也不再默认通过
      skip('FACING', `${s.t}:${s.net}@(${s.x},${s.y}) 锚点在导线上但找不到横/竖出线段，朝向无法判定`);
      continue;
    }
    // 端口（netport）：图形要顺着导线"往外长"，背离电路。实测存储角度↔图形方向：
    //   r0=向右  r180=向左  r90=向上  r270=向下
    // 所以导线朝哪边，图形就朝反方向，角度是唯一确定的。
    if (s.t === 'netport') {
      const want = { left: 0, right: 180, down: 90, up: 270 }[dir];
      if (s.r % 360 !== want) {
        add('error', 'PORT_AXIS', `${s.net}@(${s.x},${s.y}) 导线朝${dir}，端口图形应朝反向 → rot=${want}，实际 rot=${s.r}`);
      }
      continue;
    }
    // 轴向匹配（2026-12-13 用包围盒实测确定，stored rotation → 图形朝向）：
    //   GND  r0=下 r90=右 r180=上 r270=左
    //   电源 r0=上 r90=左 r180=下 r270=右
    // 2026-12-23 修订（用户 v4.4 样板确认为经验指南）：
    //   竖线：旗标须朝导线反方向（背离导线），横躺/顺线 = error
    //   横线：旗标垂直挂最规范（GND 朝下 r0 / 电源朝上 r0）；倒置（GND 朝上/电源朝下）只 warn
    //         （空间受限时允许）；顺着导线方向伸出 = 压线 error；反向水平伸出 = 允许
    const isGnd = /^(GND|AGND|PGND|DGND)/i.test(s.net);
    const rNorm = ((s.r % 360) + 360) % 360;
    const gdir = isGnd
      ? { 0: 'down', 90: 'right', 180: 'up', 270: 'left' }[rNorm]
      : { 0: 'up', 90: 'left', 180: 'down', 270: 'right' }[rNorm];
    if (dir === 'up' || dir === 'down') {
      const want = isGnd ? { up: 0, down: 180 }[dir] : { up: 180, down: 0 }[dir];
      if (rNorm !== want) {
        add('error', 'NETFLAG_FACING', `${s.net}@(${s.x},${s.y}) 竖线朝${dir}，符号应 rot=${want}（图形背离导线），实际 rot=${s.r}`);
      }
    } else {
      if (gdir === dir) {
        add('error', 'NETFLAG_FACING', `${s.net}@(${s.x},${s.y}) 横线朝${dir}，符号图形却朝${gdir}（顺线压线），应垂直背离导线`);
      } else if (gdir === 'left' || gdir === 'right') {
        // 反向水平伸出（横躺）：不压线但不规范，能竖直就竖直
        const pref = isGnd ? 'down' : 'up';
        add('warn', 'NETFLAG_FACING', `${s.net}@(${s.x},${s.y}) 横线旗标横躺（图形朝${gdir}）；规范首选竖直朝${pref}`);
      } else {
        const pref = isGnd ? 'down' : 'up';
        const flipped = isGnd ? gdir === 'up' : gdir === 'down';
        if (flipped) {
          add('warn', 'NETFLAG_FACING', `${s.net}@(${s.x},${s.y}) 横线挂旗标但图形朝${gdir}（倒置；规范首选朝${pref}，空间受限可保留）`);
        }
      }
    }
    continue;
  }

  // 4. 废线：导线端点没接到任何引脚 / 符号 / 其它导线
  //    带可见网名的自由端 = 跨模块连接用的 stub（读图靠网名对接），合法记 info
  const labeledWires = new Map();
  for (const wl of (snap.wireLabels || [])) if (wl && wl.txt && wl.parent) labeledWires.set(wl.parent, wl.txt);
  const pinSet = new Set();
  for (const c of snap.comps) for (const p of c.pins || []) pinSet.add(p.x + ',' + p.y);
  const symSet = new Set(snap.syms.map((s) => s.x + ',' + s.y));
  const segs = [];
  snap.wires.forEach((w, wi) => {
    const L = w.line || [];
    for (let i = 0; i + 3 < L.length; i += 2) {
      segs.push({ wi, x1: Math.round(L[i]), y1: Math.round(L[i + 1]), x2: Math.round(L[i + 2]), y2: Math.round(L[i + 3]) });
    }
  });
  const onSeg = (px, py, s) => {
    if (s.x1 === s.x2) return px === s.x1 && py >= Math.min(s.y1, s.y2) && py <= Math.max(s.y1, s.y2);
    if (s.y1 === s.y2) return py === s.y1 && px >= Math.min(s.x1, s.x2) && px <= Math.max(s.x1, s.x2);
    return false;
  };
  snap.wires.forEach((w, wi) => {
    const L = w.line || [];
    if (L.length < 4) return;
    // EDA 存储折线时会闭合（末点=首点），真正的线头是"只出现一次"的顶点
    const cnt = new Map();
    const order = [];
    for (let i = 0; i + 1 < L.length; i += 2) {
      const k = Math.round(L[i]) + ',' + Math.round(L[i + 1]);
      if (!cnt.has(k)) { cnt.set(k, 0); order.push(k); }
      cnt.set(k, cnt.get(k) + 1);
    }
    let ends = order.filter((k) => cnt.get(k) === 1);
    if (!ends.length) ends = [order[0], order[order.length - 1]];
    const dead = [];
    for (const key of ends) {
      const px = Number(key.split(',')[0]), py = Number(key.split(',')[1]);
      if (px === 0 && py === 0) continue;
      if (pinSet.has(key) || symSet.has(key)) continue;
      if (segs.some((s) => s.wi !== wi && onSeg(px, py, s))) continue;
      dead.push(key);
    }
    if (dead.length) {
      const lbl = w.id ? labeledWires.get(w.id) : null;
      if (lbl) add('info', 'LABELED_STUB', `net=${w.net || lbl} 带网名 stub 端点 ${dead.join(' ')}（跨模块连接，合法）`);
      else add('error', 'DANGLING_WIRE', `net=${w.net || '(无名)'} 端点悬空 ${dead.join(' ')}`);
    }
  });

  // 5. 引脚是否落在导线端点
  let pinDangling = 0;
  const pinList = [];
  for (const c of snap.comps) {
    for (const p of c.pins || []) {
      if (p.nc) continue;
      if (!nodeSet.has(p.x + ',' + p.y)) {
        pinDangling++;
        if (pinList.length < 20) pinList.push(`${c.d}.${p.n}@(${p.x},${p.y})`);
      }
    }
  }
  if (pinDangling) add('warn', 'PIN_NOT_WIRED', `${pinDangling} 个引脚无导线端点：${pinList.join(' ')}`);

  // 6. 模块框留白：框内元件/符号/文字/导线端点必须整体在框内，且四边留白 >= FRAME_PAD
  const FRAME_PAD = 10;
  const inside = (x, y, r) => x > r.L && x < r.R && y > r.B && y < r.T;
  const items = [];
  for (const c of snap.comps) if (c.bb) items.push({ tag: c.d || 'part', bb: c.bb, id: c.id });
  for (const s of snap.syms) if (s.bb) items.push({ tag: s.net, bb: s.bb, id: s.id });
  for (const t of snap.txts) items.push({ tag: `文字「${t.txt}」`, bb: t.bb, id: t.parent });
  for (const t of (snap.texts || [])) items.push({ tag: `标题「${t.txt}」`, bb: t.bb, id: null });
  for (const w of snap.wires) {
    const L = w.line || [];
    for (let i = 0; i + 1 < L.length; i += 2) {
      const x = Math.round(L[i]), y = Math.round(L[i + 1]);
      if (x === 0 && y === 0) continue;
      items.push({ tag: '导线端点', bb: { minX: x, minY: y, maxX: x, maxY: y }, id: null, wire: true });
    }
  }
  for (const r of snap.rects || []) {
    const mine = items.filter((it) => inside((it.bb.minX + it.bb.maxX) / 2, (it.bb.minY + it.bb.maxY) / 2, r));
    const label = `框[${Math.round(r.L)},${Math.round(r.B)}~${Math.round(r.R)},${Math.round(r.T)}]`;
    for (const it of mine) {
      const dx = Math.min(it.bb.minX - r.L, r.R - it.bb.maxX);
      const dy = Math.min(it.bb.minY - r.B, r.T - it.bb.maxY);
      const gap = Math.min(dx, dy);
      if (gap < 0) {
        add('error', 'FRAME_MARGIN', `${label} 出框：${it.tag} 探出 ${Math.round(-gap)} 单位`);
      } else if (Math.round(gap) < FRAME_PAD) {
        add('warn', 'FRAME_MARGIN', `${label} 留白不足：${it.tag} 距边仅 ${Math.round(gap)} 单位（应 >=${FRAME_PAD}）`);
      }
    }
  }

  // 7. 网络名只留一份：符号上已经有名字，导线上就不要重复显示
  const wireNet = new Map();
  for (const w of snap.wires) if (w.id) wireNet.set(w.id, w.net || '');
  const namedNets = new Set(snap.syms.map((s) => s.net).filter(Boolean));
  for (const wl of (snap.wireLabels || [])) {
    const net = wireNet.get(wl.parent) || wl.txt;
    if (net && namedNets.has(net)) {
      add('warn', 'DUP_NETNAME', `net=${net} 导线上又标了一次名字（符号上已有），应隐藏线上那份`);
    }
  }

  // 8. 符号名字不要压到其它网络的导线
  const symNet = new Map();
  for (const s of snap.syms) symNet.set(s.id, s.net || '');
  const segList = [];
  for (const w of snap.wires) {
    const L = w.line || [];
    for (let i = 0; i + 3 < L.length; i += 2) {
      const x1 = Math.round(L[i]), y1 = Math.round(L[i + 1]), x2 = Math.round(L[i + 2]), y2 = Math.round(L[i + 3]);
      if (x1 !== x2 && y1 !== y2) continue; // 斜线段是 EDA 存储伪影
      if (x1 === x2 && y1 === y2) continue;
      segList.push({ net: w.net || '', x1, y1, x2, y2 });
    }
  }
  for (const t of snap.txts) {
    const selfNet = symNet.get(t.parent);
    if (selfNet === undefined) continue; // 只看符号名字（位号/引脚名不算）
    for (const s of segList) {
      if (s.net && selfNet && s.net === selfNet) continue; // 本网络自己的线不管
      const bx1 = Math.min(s.x1, s.x2), bx2 = Math.max(s.x1, s.x2);
      const by1 = Math.min(s.y1, s.y2), by2 = Math.max(s.y1, s.y2);
      if (t.bb.maxX <= bx1 || t.bb.minX >= bx2 || t.bb.maxY <= by1 || t.bb.minY >= by2) continue;
      add('warn', 'TEXT_ON_WIRE', `${selfNet} 名字「${t.txt}」压到了 ${s.net || '(无名)'} 的导线`);
      break;
    }
  }

  // 8b. 线上的网络名也不能压在导线上
  for (const wl of (snap.wireLabels || [])) {
    if (!wl.bb) continue;
    for (const s of segList) {
      const bx1 = Math.min(s.x1, s.x2), bx2 = Math.max(s.x1, s.x2);
      const by1 = Math.min(s.y1, s.y2), by2 = Math.max(s.y1, s.y2);
      if (wl.bb.maxX <= bx1 || wl.bb.minX >= bx2 || wl.bb.maxY <= by1 || wl.bb.minY >= by2) continue;
      add('warn', 'TEXT_ON_WIRE', `网络名「${wl.txt}」压到了 ${s.net || '(无名)'} 的导线`);
      break;
    }
  }

  // 9. 每个网络至少要有且只有一处可见名字（零份 = 读图时网络无法识别）
  const nameShown = new Set();
  for (const t of snap.txts) {
    if (t.key !== 'Name') continue;
    const n = symNet.get(t.parent);
    if (n) nameShown.add(n);
  }
  for (const wl of (snap.wireLabels || [])) {
    const n = wireNet.get(wl.parent) || wl.txt;
    if (n) nameShown.add(n);
  }
  const allNets = new Set();
  for (const s of snap.syms) if (s.net) allNets.add(s.net);
  for (const w of snap.wires) if (w.net) allNets.add(w.net);
  // GND/AGND/PGND 符号本身就是读图标识，不靠文字；不计入"无可见名"
  const nameless = [...allNets].filter((n) => !nameShown.has(n) && !/^\$/.test(n) && !/^(A|P|D)?GND$/i.test(n));
  if (nameless.length) {
    add('warn', 'NO_NAME_NET', `${nameless.length} 个网络全页没有任何可见名字：${nameless.join(' ')}`);
  }

  // 10. 名字文字角度：旗标一律横排正向；端口横放配横排、竖放配竖排
  const symMap = new Map();
  for (const s of snap.syms) symMap.set(s.id, s);
  for (const t of snap.txts) {
    if (t.key !== 'Name') continue;
    const s = symMap.get(t.parent);
    if (!s) continue;
    const r = ((s.r % 360) + 360) % 360;
    let want = 0;
    if (s.t === 'netport') want = (r === 90 || r === 270) ? 90 : 0;
    if (t.rot !== want) {
      add('warn', 'TEXT_ROT', `${s.net} 名字朝向 rot=${t.rot}，应为 ${want}（${s.t === 'netport' ? (want ? '竖放端口配竖排' : '横放端口配横排') : '旗标一律横排正向'}）`);
    }
  }

  // 11. 网络名标签折叠：标签不许压在本网络自己的导线上（自压），也不许和别的名字块互相压叠（折返）
  // 空文本标签不渲染任何内容，无折叠可言，直接跳过（不算 skipped）
  const labelItems = [];
  for (const wl of (snap.wireLabels || [])) {
    if (!wl.txt) continue;
    if (!wl.bb) { skip('LABEL_FOLD', `网络名「${wl.txt}」拿不到包围盒，折叠无法判定`); continue; }
    labelItems.push({ kind: 'label', txt: wl.txt, net: wireNet.get(wl.parent) || wl.txt, bb: wl.bb });
  }
  for (const t of snap.txts) {
    if (t.key !== 'Name' || !t.bb) continue;
    labelItems.push({ kind: 'name', txt: t.txt, net: symNet.get(t.parent) || '', bb: t.bb });
  }
  for (const li of labelItems) {
    if (li.kind !== 'label' || !li.net) continue;
    for (const s of segList) {
      if (s.net !== li.net) continue;
      const b = li.bb;
      if (b.maxX <= Math.min(s.x1, s.x2) || b.minX >= Math.max(s.x1, s.x2) ||
          b.maxY <= Math.min(s.y1, s.y2) || b.minY >= Math.max(s.y1, s.y2)) continue;
      add('warn', 'LABEL_FOLD', `网络名「${li.txt}」压在本网络自己的导线上（自压，应挪到导线侧面留白处）`);
      break;
    }
  }
  for (let i = 0; i < labelItems.length; i++) {
    for (let j = i + 1; j < labelItems.length; j++) {
      const a = labelItems[i].bb, b = labelItems[j].bb;
      if (a.maxX <= b.minX || a.minX >= b.maxX || a.maxY <= b.minY || a.minY >= b.maxY) continue;
      add('warn', 'LABEL_FOLD', `名字「${labelItems[i].txt}」与「${labelItems[j].txt}」互相压叠（折返）`);
    }
  }

  return {
    summary: {
      comps: snap.comps.length, syms: snap.syms.length, wires: snap.wires.length,
      rects: (snap.rects || []).length, txts: (snap.txts || []).length,
      errors: issues.filter((i) => i.level === 'error').length,
      warnings: issues.filter((i) => i.level === 'warn').length,
      infos: issues.filter((i) => i.level === 'info').length,
      skipped: skipped.length,
    },
    issues,
    skipped,
  };
}

function main() {
  const save = process.argv.includes('--save');
  let snap;
  try {
    snap = invoke(session(), SNAP);
  } catch (e) {
    console.error('❌ ' + e.message);
    process.exitCode = 2; return;
  }
  const r = analyze(snap);
  console.log('\n=== 布局规则检查 ===');
  console.log(`元件 ${r.summary.comps} · 符号 ${r.summary.syms} · 导线 ${r.summary.wires} · 框 ${r.summary.rects} · 文字 ${r.summary.txts}`);
  console.log(`error ${r.summary.errors} · warn ${r.summary.warnings} · info ${r.summary.infos} · skipped ${r.summary.skipped}\n`);
  if (r.skipped.length) {
    for (const s of r.skipped) console.log(`[SKIPPED] ${s.rule}: ${s.detail}`);
    console.log('');
  }
  if (!r.issues.length) console.log('✅ 未发现问题');
  else for (const i of r.issues) console.log(`[${i.level.toUpperCase()}] ${i.rule}: ${i.detail}`);
  if (save) {
    mkdirSync(REPORT_DIR, { recursive: true });
    const p = join(REPORT_DIR, 'layout_lint_' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
    writeFileSync(p, JSON.stringify(r, null, 2), 'utf8');
    console.log('\n报告：' + p);
  }
  process.exitCode = r.summary.errors > 0 ? 1 : 0;
}

// 支持被测试脚本 import 复用 analyze；只有直接运行本文件时才采集快照
export { analyze };
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
