#!/usr/bin/env node
// 离线 PCB 布局几何检查 —— 只读，不依赖 EDA
// 检查项：
//   OUT_OF_BOARD   器件包围盒超出板框（含 0.2mm 边缘容差）
//   HOLE_KEEPOUT   器件包围盒侵入定位孔禁布圆（孔半径 + 环宽 2.0mm）
//   OVERLAP        同层两器件包围盒重叠面积 > 0.1mm²
//   BAD_LAYER      非 top/bottom 图层
//   BAD_ROT        rot 不在 {0,90,180,270}
// 说明：包围盒取实测焊盘外包络（2026-12-22 按 EDA pcb_PrimitiveComponent 焊盘实测校准，rot0 名义尺寸）；
//      仍不等价于 EDA DRC（不含网络/走线），最终以 EDA DRC 为准；
//      仅用于离线排布阶段拦截明显的压件/越界，最终以 EDA DRC 为准。
// 用法：
//   node eda-bridge/scripts/pcb_layout_check.mjs \
//     [--design eda-bridge/designs/42-stepper.json] \
//     [--pinmap eda-bridge/reports/42-pinmap.json] \
//     [--card schemas/examples/42-stepper-ctrl.requirement-card.json] \
//     [--json]
// 退出码：0=无违规，1=有违规，2=参数/文件错误

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const MM_PER_MIL = 0.0254;

// 封装名关键字 -> [宽mm(rot0, 沿x), 高mm(rot0, 沿y)]，取本体/焊盘外包络（保守）
const SIZE_RULES = [
  [/LQFP-48/i, [10.0, 10.0]],
  [/QFN-28/i, [5.9, 5.9]],
  [/SOT-223/i, [8.4, 5.7]],
  [/SOIC-8_L5\.0-W4\.0/i, [4.4, 7.4]],
  [/SOIC-8.*EP3\.3/i, [4.5, 8.2]],
  [/SOIC-8/i, [4.4, 7.0]],
  [/OPTO-SMD-4/i, [11.1, 4.0]],
  [/SOP-8/i, [4.4, 7.2]],
  [/SMB_/i, [6.6, 2.7]],
  [/SMA_/i, [6.9, 1.6]],
  [/SOT-23/i, [2.6, 3.3]],
  [/IND-SMD/i, [6.8, 2.5]],
  [/CAP-SMD/i, [9.1, 2.6]],
  [/LED-SMD/i, [2.3, 0.8]],
  [/C0805|R0805/i, [3.4, 1.3]],
  [/C0603|R0603/i, [2.3, 0.9]],
  [/R1206/i, [4.2, 1.7]],
  [/CRYSTAL-SMD/i, [3.6, 2.9]],
  [/FUSE-TH/i, [6.7, 3.8]],
  [/F1812/i, [5.2, 3.6]],
  [/SW-SMD/i, [7.0, 4.4]],
  [/CONN-TH_2P-P3\.50/i, [5.6, 2.1]],
  [/CONN-TH_15EGTRC/i, [13.2, 1.8]],
  [/HDR-TH_4P/i, [9.3, 1.7]],
  [/HDR-TH_2P/i, [4.3, 1.8]],
];

export function footprintSize(fp) {
  for (const [re, size] of SIZE_RULES) if (re.test(fp)) return size;
  return null;
}

function bboxAt(cx, cy, w, h, rot) {
  const r = ((rot % 360) + 360) % 360;
  const [bw, bh] = (r === 90 || r === 270) ? [h, w] : [w, h];
  return { x0: cx - bw / 2, y0: cy - bh / 2, x1: cx + bw / 2, y1: cy + bh / 2 };
}
function overlapArea(a, b) {
  const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return (ox > 0 && oy > 0) ? ox * oy : 0;
}
function rectCircleDist(r, cx, cy) {
  const nx = Math.max(r.x0, Math.min(cx, r.x1));
  const ny = Math.max(r.y0, Math.min(cy, r.y1));
  return Math.hypot(nx - cx, ny - cy);
}

export function checkLayout({ design, pinmap, card }) {
  const board = design.board;
  const W = board.width_mm, H = board.height_mm;
  // pinmap 支持两种形态：{designator:{footprint,lcsc}} 或 {parts:[{designator,footprint,lcsc}]}
  const pinEntries = Array.isArray(pinmap) ? pinmap
    : (pinmap && Array.isArray(pinmap.parts)) ? pinmap.parts
    : Object.entries(pinmap || {}).map(([designator, v]) => ({ designator, ...(v || {}) }));
  // lcsc -> footprint（按料号复用 pinmap；OLED1 已换成 4P 排针料号，可自动匹配）
  const fpByLcsc = {};
  for (const p of pinEntries) if (p.lcsc && p.footprint) fpByLcsc[p.lcsc] = p.footprint;
  const fpByDes = {};
  for (const p of pinEntries) if (p.designator) fpByDes[p.designator] = p.footprint;

  const holes = (card?.board_outline?.mounting_holes || []).flatMap((h) =>
    (h.positions_mm || []).map(([x, y]) => ({ x, y, r: h.diameter_mm / 2 + 2.0 })));

  const parts = Object.entries(design.pcbLayout || {});
  const boxes = [], missing = [], issues = [], layerCount = { top: 0, bottom: 0 };
  for (const [des, loc] of parts) {
    const dp = (design.parts || []).find((p) => p.designator === des);
    const fp = (dp && fpByLcsc[dp.lcsc]) || fpByDes[des] || '';
    const size = footprintSize(fp);
    const layer = loc.layer;
    if (layer !== 'top' && layer !== 'bottom') issues.push({ rule: 'BAD_LAYER', ref: des, detail: String(layer) });
    else layerCount[layer]++;
    if (![0, 90, 180, 270].includes(((loc.rot || 0) % 360 + 360) % 360))
      issues.push({ rule: 'BAD_ROT', ref: des, detail: String(loc.rot) });
    if (!size) { missing.push({ ref: des, footprint: fp }); continue; }
    const cx = loc.x * MM_PER_MIL, cy = loc.y * MM_PER_MIL;
    const b = bboxAt(cx, cy, size[0], size[1], loc.rot || 0);
    boxes.push({ des, layer, b, fp });
    // 越界（0.2mm 容差，连接器端子允许贴边但不得出板）
    const t = 0.2;
    if (b.x0 < -t || b.y0 < -t || b.x1 > W + t || b.y1 > H + t)
      issues.push({ rule: 'OUT_OF_BOARD', ref: des, layer, detail: `bbox=[${b.x0.toFixed(1)},${b.y0.toFixed(1)}]-[${b.x1.toFixed(1)},${b.y1.toFixed(1)}]` });
    for (const h of holes) {
      const d = rectCircleDist(b, h.x, h.y);
      if (d < h.r - 0.01)
        issues.push({ rule: 'HOLE_KEEPOUT', ref: des, layer, detail: `距孔(${h.x},${h.y}) ${d.toFixed(2)}mm < ${h.r.toFixed(1)}mm` });
    }
  }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], c = boxes[j];
    if (a.layer !== c.layer) continue;
    const area = overlapArea(a.b, c.b);
    if (area > 0.1) issues.push({ rule: 'OVERLAP', ref: `${a.des}+${c.des}`, layer: a.layer, detail: `${area.toFixed(2)}mm²` });
  }
  return {
    ok: issues.length === 0 && missing.length === 0,
    board_mm: [W, H],
    layers: { layersInDesign: board.layers, copperLayers: board.layers },
    partCount: parts.length,
    layerCount,
    missingSize: missing,
    issues,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name, def) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : def;
  };
  const designPath = resolve(ROOT, opt('--design', 'eda-bridge/designs/42-stepper.json'));
  const pinmapPath = resolve(ROOT, opt('--pinmap', 'eda-bridge/reports/42-pinmap.json'));
  const cardPath = resolve(ROOT, opt('--card', 'schemas/examples/42-stepper-ctrl.requirement-card.json'));
  try {
    const design = JSON.parse(readFileSync(designPath, 'utf8'));
    const pinmap = JSON.parse(readFileSync(pinmapPath, 'utf8'));
    const card = JSON.parse(readFileSync(cardPath, 'utf8'));
    const r = checkLayout({ design, pinmap, card });
    if (args.includes('--json')) console.log(JSON.stringify(r, null, 2));
    else {
      console.log(`板 ${r.board_mm[0]}×${r.board_mm[1]}mm · 器件 ${r.partCount}（top ${r.layerCount.top} / bottom ${r.layerCount.bottom}）`);
      if (r.missingSize.length) console.log('缺尺寸定义:', r.missingSize.map((m) => `${m.ref}(${m.footprint})`).join(', '));
      for (const it of r.issues) console.log(`  [${it.rule}] ${it.ref} ${it.layer || ''} ${it.detail}`);
      console.log(r.ok ? '结论：OK（离线几何检查通过；最终以 EDA DRC 为准）' : `结论：${r.issues.length} 项违规 / ${r.missingSize.length} 项缺尺寸`);
    }
    process.exit(r.ok ? 0 : 1);
  } catch (e) {
    console.error('检查失败：' + e.message);
    process.exit(2);
  }
}
