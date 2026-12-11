#!/usr/bin/env node
// 原理图只读校验器 —— 检查员会话专用，绝不修改工程
//
// 用法：
//   node eda-bridge/scripts/check_sch.mjs               # 校验当前 EDA 会话里的原理图
//   node eda-bridge/scripts/check_sch.mjs --save        # 报告写到 eda-bridge/reports/
//   node eda-bridge/scripts/check_sch.mjs --snap        # 原始快照写到 eda-bridge/reports/
//   node eda-bridge/scripts/check_sch.mjs --png         # 导出页面 PNG 到 eda-bridge/shots/
//   node eda-bridge/scripts/check_sch.mjs --session <id>
//
// 前置：嘉立创EDA 专业版已打开目标工程（任意会话），CLI 可用。
// 退出码：0=无 error，1=有 error，2=环境不通

import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { invoke, pickSession, findCli } from './cli.mjs';
import { SNAPSHOT_CODE } from './snapshot.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const REPORT_DIR = join(ROOT, 'reports');
const SHOT_DIR = join(ROOT, 'shots');
const EXPECT_FILE = join(ROOT, 'expect', 'nets.json');
const GRID = 5; // 50mil，本工程用 50/100mil 对齐

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : null;
};

function boxOf(c) {
  if (!c.pinGeo || c.pinGeo.length === 0) return null;
  const xs = c.pinGeo.map((p) => p.x);
  const ys = c.pinGeo.map((p) => p.y);
  return { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) };
}

function overlapArea(a, b) {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  return w > 0 && h > 0 ? w * h : 0;
}

function analyze(snap) {
  const issues = [];
  const add = (level, rule, detail) => issues.push({ level, rule, detail });

  const comps = snap.components || [];
  const nets = snap.nets || {};

  // ---- 规则 1：引脚断网（有引脚图形但网络名为空）----
  const ncMap = {};
  let expect = null;
  if (existsSync(EXPECT_FILE)) {
    expect = JSON.parse(readFileSync(EXPECT_FILE, 'utf8'));
    for (const d of Object.keys(expect.nc || {})) ncMap[d] = new Set(expect.nc[d].map(String));
  }
  const openPins = [];
  for (const c of comps) {
    for (const pn of Object.keys(c.pinNets || {})) {
      const p = c.pinNets[pn];
      if (p.net) continue;
      if (ncMap[c.designator] && ncMap[c.designator].has(String(pn))) continue;
      openPins.push(`${c.designator}.${pn}(${p.name})`);
    }
  }
  if (openPins.length) {
    add('error', 'NET_OPEN', `${openPins.length} 个引脚没有网络（未接也未标 NC）：${openPins.join(' ')}`);
  }

  // ---- 规则 2：期望网表比对 ----
  if (expect && expect.nets) {
    for (const n of Object.keys(expect.nets)) {
      const want = expect.nets[n].map(String).sort();
      const got = (nets[n] || []).map(String).sort();
      const missing = want.filter((m) => !got.includes(m));
      const extra = got.filter((m) => !want.includes(m));
      if (missing.length) add('error', 'NET_MISSING', `网络 ${n} 缺少成员：${missing.join(' ')}（实际：${got.join(' ') || '空'}）`);
      if (extra.length) add('warn', 'NET_EXTRA', `网络 ${n} 多出成员：${extra.join(' ')}`);
    }
  }

  // ---- 规则 3：单引脚网络（疑似残留飞线/孤立符号）----
  for (const n of Object.keys(nets)) {
    if (nets[n].length === 1) add('warn', 'SINGLE_PIN', `网络 ${n} 只连了 1 个引脚：${nets[n][0]}`);
  }

  // ---- 规则 4：元件引脚包围盒重叠 ----
  const boxes = comps.map((c) => ({ c, b: boxOf(c) })).filter((o) => o.b);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const area = overlapArea(boxes[i].b, boxes[j].b);
      if (area > 0) {
        add('error', 'OVERLAP', `${boxes[i].c.designator} 与 ${boxes[j].c.designator} 引脚包围盒相交，重叠面积 ${Math.round(area)}`);
      }
    }
  }

  // ---- 规则 4b：编辑器内置的元件本体级重叠（比引脚包围盒准）----
  if (snap.builtinOverlaps && snap.builtinOverlaps.list && snap.builtinOverlaps.list.length) {
    for (const o of snap.builtinOverlaps.list) {
      const names = (o.primitives || o.components || []).map((p) => p.name || p.primitiveId).join(' × ');
      add('error', 'OVERLAP_BODY', `元件本体重叠：${names || JSON.stringify(o)}`);
    }
  }

  // ---- 规则 5：两个元件的引脚落在同一坐标但网络不同（隐性短路）----
  const pinAt = new Map();
  for (const c of comps) {
    for (const p of c.pinGeo || []) {
      const key = `${Math.round(p.x)},${Math.round(p.y)}`;
      if (!pinAt.has(key)) pinAt.set(key, []);
      pinAt.get(key).push({ d: c.designator, pn: p.n, net: (c.pinNets[p.n] || {}).net || '' });
    }
  }
  for (const [key, list] of pinAt) {
    if (list.length < 2) continue;
    const netSet = new Set(list.map((o) => o.net));
    if (netSet.size > 1) {
      add('error', 'PIN_COLLIDE', `坐标 (${key}) 上多个引脚网络不一致：${list.map((o) => `${o.d}.${o.pn}=${o.net || '空'}`).join(' ')}`);
    }
  }

  // ---- 规则 6：栅格对齐 ----
  for (const c of comps) {
    if (c.x == null || c.y == null) continue;
    if (c.x % GRID !== 0 || c.y % GRID !== 0) {
      add('warn', 'GRID', `${c.designator} 坐标 (${c.x}, ${c.y}) 不在 ${GRID * 10}mil 栅格上`);
    }
  }

  // ---- 规则 8：网络符号朝向（GND 朝下、电源朝上 = rotation 0）----
  const GND_RE = /^(A?GND|P?GND|D?GND)$/i;
  const PWR_RE = /^(VCC|VDD|5V|3V3|3\.3V|12V|VBAT|VSYS|VIN|\+5V|\+3V3)$/i;
  const flagList = snap.netFlags || [];
  for (const f of flagList) {
    const isGnd = GND_RE.test(f.net);
    const isPwr = PWR_RE.test(f.net);
    if (!isGnd && !isPwr) continue;
    const rot = ((f.rotation % 360) + 360) % 360;
    if (rot !== 0) {
      add('error', 'NETFLAG_ROT', `${f.net} 符号 @(${f.x},${f.y}) rotation=${rot}，${isGnd ? '接地应朝下' : '电源应朝上'}即 rotation=0`);
    }
  }

  // ---- 规则 9：网络符号必须落在导线顶点或元件引脚上（否则是悬空符号）----
  const anchorSet = new Set();
  for (const w of snap.wires || []) {
    for (const p of w.line || []) anchorSet.add(`${Math.round(p[0])},${Math.round(p[1])}`);
  }
  for (const c of comps) {
    for (const p of c.pinGeo || []) anchorSet.add(`${Math.round(p.x)},${Math.round(p.y)}`);
  }
  for (const f of flagList) {
    if (!anchorSet.has(`${Math.round(f.x)},${Math.round(f.y)}`)) {
      add('error', 'NETFLAG_FLOAT', `${f.net} 符号 @(${f.x},${f.y}) 没有接到任何导线端点或引脚上（悬空符号）`);
    }
  }

  // ---- 规则 10：DRC 明细（error/warn 分开报，warning 不再一票否决）----
  const drc = snap.drc || {};
  if (drc.error) {
    add('warn', 'DRC', `DRC 接口异常：${drc.error}`);
  } else {
    for (const v of drc.items || []) {
      const who = (v.primitives || []).map((p) => p.name || p.primitiveId).join(' ');
      const level = v.type === 'warn' ? 'warn' : 'error';
      add(level, `DRC_${v.rule || 'UNKNOWN'}`, `${who || '（无图元信息）'}${v.description ? ' — ' + v.description : ''}`);
    }
  }

  const summary = {
    project: snap.identity ? snap.identity.projectName : '',
    page: snap.pageName,
    components: comps.length,
    nets: Object.keys(nets).length,
    errors: issues.filter((i) => i.level === 'error').length,
    warnings: issues.filter((i) => i.level === 'warn').length,
  };
  return { summary, issues };
}

const PNG_CODE = `
const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
const f = await eda.sch_ManufactureData.getPngFile('page.png', { width: 1600 });
if (!f) throw new Error('getPngFile 返回空');
const b64 = await new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
  fr.onerror = () => reject(new Error('读取 PNG 失败'));
  fr.readAsDataURL(f);
});
return { name: f.name, size: f.size, pages: pages.map(p => p.name), b64 };
`;

const main = async () => {
  try {
    findCli();
  } catch (e) {
    console.error(`❌ ${e.message}`);
    process.exitCode = 2;
    return;
  }

  let session;
  try {
    session = pickSession(opt('--session'));
  } catch (e) {
    console.error(`❌ ${e.message}`);
    process.exitCode = 2;
    return;
  }

  let snap;
  try {
    snap = await invoke(SNAPSHOT_CODE, { session, timeout: 120000 });
  } catch (e) {
    console.error(`❌ 读取快照失败：${e.message}`);
    process.exitCode = 2;
    return;
  }
  if (!snap || !snap.components || snap.components.length === 0) {
    console.error('❌ 快照为空：请确认 EDA 里已打开目标工程（且该工程有原理图页）');
    process.exitCode = 2;
    return;
  }

  const report = analyze(snap);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  console.log(`\n=== 原理图校验报告 ===`);
  console.log(`工程 ${report.summary.project} / 图页 ${report.summary.page}`);
  const drcItems = (snap.drc && snap.drc.items) || [];
  const drcErr = drcItems.filter((v) => v.type !== 'warn').length;
  const drcWarn = drcItems.filter((v) => v.type === 'warn').length;
  const gate = snap.drc ? snap.drc.gate : null;
  console.log(`元件 ${report.summary.components} · 网络 ${report.summary.nets} · DRC error ${drcErr} / warn ${drcWarn} · 门禁 ${gate === true ? '通过' : gate === false ? '不通过（strict 含 warning）' : '未知'}`);
  console.log(`error ${report.summary.errors} · warn ${report.summary.warnings}\n`);
  if (report.issues.length === 0) console.log('✅ 未发现问题');
  else for (const i of report.issues) console.log(`[${i.level.toUpperCase()}] ${i.rule}: ${i.detail}`);
  if (snap.errors && snap.errors.length) console.log(`\n⚠️ 读取告警：${snap.errors.join(' | ')}`);

  if (flag('--save') || flag('--snap')) {
    mkdirSync(REPORT_DIR, { recursive: true });
    const out = { time: new Date().toISOString(), session, ...report };
    if (flag('--snap')) out.snapshot = snap;
    const path = join(REPORT_DIR, `check_${stamp}.json`);
    writeFileSync(path, JSON.stringify(out, null, 2), 'utf8');
    console.log(`\n报告已保存：${path}`);
  }

  if (flag('--png')) {
    try {
      const png = await invoke(PNG_CODE, { session, timeout: 120000 });
      mkdirSync(SHOT_DIR, { recursive: true });
      const path = join(SHOT_DIR, `page_${stamp}.png`);
      writeFileSync(path, Buffer.from(png.b64, 'base64'));
      console.log(`页面图片已保存：${path}（${Math.round(png.size / 1024)} KB，图页 ${png.pages.join(',')}）`);
    } catch (e) {
      console.log(`⚠️ 导出图片失败：${e.message}`);
    }
  }

  process.exitCode = report.summary.errors > 0 ? 1 : 0;
};

main();
