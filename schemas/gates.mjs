#!/usr/bin/env node
// 强制卡点清单 CLI —— 纯离线，不碰 EDA 工程（行程表 T4 · 强制卡点）
// 用法：
//   node schemas/gates.mjs <需求卡.json>
//   node schemas/gates.mjs <需求卡.json> --bom <bom.json>   # 叠加 BOM 封装/可手焊校验
//   node schemas/gates.mjs <需求卡.json> --update           # 回写 forced_gates（四项 + passed_at）
// 退出码：0=四项全过，1=有卡点未过，2=参数/文件错误
//
// 判定依据：
//   power_tree_ok  power_tree.rails 非空；每条 rail 有 rail/voltage/from/source；topology 若出现须在枚举内
//   levels_ok      interface_levels.interfaces 非空；每条有 name/level_v/source；level_shift_required=true 必须有 shift_device
//   package_ok     process_capability.min_package 在枚举内且有 source；给了 --bom 时片式封装不得低于 min_package，
//                  hand_solder=true 时所有物料 hand_solderable 必须为 true
//   outline_ok     board_outline.resolution.status==='resolved'，或 source==='manual' 且长宽>0 且 resolution 不是 pending_layout，
//                  或 forced_gates.outline_ok===true 且 resolution 不是 pending_layout

import { readFileSync, writeFileSync } from 'node:fs';

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const USAGE = '用法：node schemas/gates.mjs <需求卡.json> [--bom <bom.json>] [--update]';
const bomIdx = argv.indexOf('--bom');
let bomFile = null;
if (bomIdx >= 0) {
  if (bomIdx + 1 >= argv.length || argv[bomIdx + 1].startsWith('--')) {
    console.error(`--bom 缺少 BOM 文件路径\n${USAGE}`);
    process.exit(2);
  }
  bomFile = argv[bomIdx + 1];
}
const update = argv.includes('--update');
const positional = argv.filter((a, i) => !a.startsWith('--') && !(bomIdx >= 0 && i === bomIdx + 1));
if (positional.length !== 1) {
  console.error(USAGE);
  process.exit(2);
}
const cardFile = positional[0];

let card, bom = null;
try {
  card = JSON.parse(readFileSync(cardFile, 'utf8'));
  if (bomFile) bom = JSON.parse(readFileSync(bomFile, 'utf8'));
} catch (e) {
  console.error(`文件读取/解析失败：${e.message}`);
  process.exit(2);
}
if (card === null || typeof card !== 'object' || Array.isArray(card)) {
  console.error('需求卡内容必须是 JSON 对象');
  process.exit(2);
}

// ---------- 分析 ----------
const issues = [];
const blockers = [];
// 记录卡点失败：issues 给结构化明细，blockers 给「哪一项 + 哪条数据」的明确文案
function fail(gate, rule, detail) {
  issues.push({ level: 'error', rule, detail });
  blockers.push(`${gate}: ${detail}`);
}
const nonEmptyStr = (v) => typeof v === 'string' && v.trim().length > 0;
const finiteNum = (v) => typeof v === 'number' && Number.isFinite(v);

// 1) 电源树
const TOPOLOGIES = ['LDO', 'DCDC-buck', 'DCDC-boost', 'buck-boost', 'charge-pump', 'USB-in', 'battery'];
const pt = card.power_tree && typeof card.power_tree === 'object' ? card.power_tree : {};
const rails = Array.isArray(pt.rails) ? pt.rails : [];
let powerTreeOk = true;
if (!rails.length) {
  powerTreeOk = false;
  fail('power_tree_ok', 'POWER_TREE_RAILS_EMPTY', 'power_tree.rails 为空，至少需要 1 条带 source 的电源轨');
}
rails.forEach((r, i) => {
  const tag = r && nonEmptyStr(r.rail) ? `电源轨 ${r.rail}` : `power_tree.rails[${i}]`;
  const missing = [];
  if (!r || !nonEmptyStr(r.rail)) missing.push('rail');
  if (!r || !finiteNum(r.voltage)) missing.push('voltage');
  if (!r || !nonEmptyStr(r.from)) missing.push('from');
  if (!r || !nonEmptyStr(r.source)) missing.push('source');
  if (missing.length) {
    powerTreeOk = false;
    fail('power_tree_ok', 'POWER_TREE_RAIL_MISSING_FIELD', `${tag} 缺少/无效字段：${missing.join('、')}（无出处不入库）`);
  }
  if (r && r.topology !== undefined && !TOPOLOGIES.includes(r.topology)) {
    powerTreeOk = false;
    fail('power_tree_ok', 'POWER_TREE_TOPOLOGY_INVALID', `${tag} 的 topology=${JSON.stringify(r.topology)} 不在枚举 ${TOPOLOGIES.join('/')} 内`);
  }
});

// 2) 接口电平
const il = card.interface_levels && typeof card.interface_levels === 'object' ? card.interface_levels : {};
const interfaces = Array.isArray(il.interfaces) ? il.interfaces : [];
let levelsOk = true;
if (!interfaces.length) {
  levelsOk = false;
  fail('levels_ok', 'LEVELS_EMPTY', 'interface_levels.interfaces 为空，至少需要 1 条接口电平记录');
}
interfaces.forEach((it, i) => {
  const tag = it && nonEmptyStr(it.name) ? `接口「${it.name}」` : `interface_levels.interfaces[${i}]`;
  const missing = [];
  if (!it || !nonEmptyStr(it.name)) missing.push('name');
  if (!it || !finiteNum(it.level_v)) missing.push('level_v');
  if (!it || !nonEmptyStr(it.source)) missing.push('source');
  if (missing.length) {
    levelsOk = false;
    fail('levels_ok', 'LEVEL_MISSING_FIELD', `${tag} 缺少/无效字段：${missing.join('、')}（无出处不入库）`);
  }
  if (it && it.level_shift_required === true && !nonEmptyStr(it.shift_device)) {
    levelsOk = false;
    fail('levels_ok', 'LEVEL_SHIFT_MISSING', `${tag} level_shift_required=true 但未给 shift_device（电平不匹配会烧片）`);
  }
});

// 3) 封装下限 + 可手焊
const MIN_PACKAGES = ['0201', '0402', '0603', '0805'];
const CHIP_ORDER = ['0201', '0402', '0603', '0805', '1206']; // 片式封装尺寸序
const pc = card.process_capability && typeof card.process_capability === 'object' ? card.process_capability : {};
let packageOk = true;
if (!MIN_PACKAGES.includes(pc.min_package)) {
  packageOk = false;
  fail('package_ok', 'PACKAGE_MIN_INVALID', `process_capability.min_package=${JSON.stringify(pc.min_package)} 不在枚举 ${MIN_PACKAGES.join('/')} 内`);
}
if (!nonEmptyStr(pc.source)) {
  packageOk = false;
  fail('package_ok', 'PACKAGE_MIN_MISSING_SOURCE', 'process_capability 缺少 source（无出处不入库）');
}
if (bom) {
  const items = Array.isArray(bom.line_items) ? bom.line_items : null;
  if (!items) {
    packageOk = false;
    fail('package_ok', 'BOM_INVALID', `BOM 文件 ${bomFile} 缺少 line_items 数组`);
  } else {
    if (MIN_PACKAGES.includes(pc.min_package)) {
      const floor = CHIP_ORDER.indexOf(pc.min_package);
      items.forEach((it, i) => {
        const pkg = it && it.package;
        if (CHIP_ORDER.includes(pkg) && CHIP_ORDER.indexOf(pkg) < floor) {
          const tag = (it && Array.isArray(it.designators) && it.designators.join(',')) || `line_items[${i}]`;
          packageOk = false;
          fail('package_ok', 'PACKAGE_BELOW_FLOOR', `物料 ${tag} 封装 ${pkg} 小于工艺下限 ${pc.min_package}`);
        }
      });
    }
    if (pc.hand_solder === true) {
      items.forEach((it, i) => {
        if (!it || it.hand_solderable !== true) {
          const tag = (it && Array.isArray(it.designators) && it.designators.join(',')) || `line_items[${i}]`;
          packageOk = false;
          fail('package_ok', 'HAND_SOLDER_REQUIRED', `物料 ${tag} 不可手焊（hand_solderable≠true），但需求卡要求 hand_solder=true`);
        }
      });
    }
  }
}

// 4) 板框
const bo = card.board_outline && typeof card.board_outline === 'object' ? card.board_outline : {};
const res = bo.resolution && typeof bo.resolution === 'object' ? bo.resolution : null;
const resStatus = res ? res.status : undefined;
const notPending = resStatus !== 'pending_layout';
const outlineOk =
  resStatus === 'resolved' ||
  (bo.source === 'manual' && finiteNum(bo.width_mm) && bo.width_mm > 0 && finiteNum(bo.height_mm) && bo.height_mm > 0 && notPending) ||
  !!(card.forced_gates && card.forced_gates.outline_ok === true && notPending);
if (!outlineOk) {
  fail('outline_ok', 'OUTLINE_UNRESOLVED',
    `板框未定：board_outline.source=${JSON.stringify(bo.source)}，resolution.status=${JSON.stringify(resStatus)}，` +
    `width_mm/height_mm=${JSON.stringify(bo.width_mm)}×${JSON.stringify(bo.height_mm)}；需先走 board_outline.mjs 三选一（resolved 或 manual 正数长宽）`);
}

const gates = {
  power_tree_ok: powerTreeOk,
  levels_ok: levelsOk,
  package_ok: packageOk,
  outline_ok: outlineOk,
};
const ok = powerTreeOk && levelsOk && packageOk && outlineOk;

const result = {
  ok,
  card: cardFile,
  gates,
  issues,
  blockers,
};

if (update) {
  const today = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const dateStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  card.forced_gates = { ...(card.forced_gates || {}), ...gates, passed_at: dateStr };
  writeFileSync(cardFile, JSON.stringify(card, null, 2) + '\n', 'utf8');
  result.updated = cardFile;
}

console.log(JSON.stringify(result, null, 2));
process.exit(ok ? 0 : 1);
