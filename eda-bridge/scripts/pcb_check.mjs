#!/usr/bin/env node
// PCB 布局规则检查 —— 只读，不修改任何图元
// 用法：
//   node eda-bridge/scripts/pcb_check.mjs            # 检查当前打开的 PCB
//   node eda-bridge/scripts/pcb_check.mjs --pcb <uuid>
//   node eda-bridge/scripts/pcb_check.mjs --save     # 报告落盘到 eda-bridge/reports/
// 退出码：0=无 error，1=有 error，2=环境不通

import { execSync } from 'node:child_process';
import { writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT_DIR = join(HERE, '..', 'reports');

// 单位：嘉立创 EDA 专业版 PCB 坐标 1 unit = 1 mil = 0.0254mm（实测：42mm 板框 = 1654 单位）
const MM_PER_UNIT = 0.0254;
const EDGE_MIN = 0.3;      // 器件中心距板边最小 0.3mm
const CONNECTOR_EDGE = 2;  // 连接器距板边应 < 2mm
const DECOUP_MAX = 5;      // 去耦电容距最近 IC 应 ≤ 5mm

function runLceda(args, timeoutMs = 180000) {
  const parts = args.map((x) => (/\s/.test(x) ? `"${x}"` : x));
  return execSync([ 'lceda-pro', ...parts ].join(' ') + ' 2>&1', {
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
function invoke(session, code) {
  const dir = mkdtempSync(join(tmpdir(), 'pcbchk-'));
  const f = join(dir, 'c.js');
  writeFileSync(f, code, 'utf8');
  const j = pickJson(runLceda(['invoke', '--session', session, '--code-file', f, '--timeout', '120000']));
  if (!j.ok) throw new Error(j.err || 'invoke 失败');
  return j.value;
}

const SNAPSHOT = [
  'const out = { lines: [], components: [], drc: null };',
  'try {',
  '  const pids = await eda.pcb_PrimitivePolyline.getAllPrimitiveId();',
  '  const pa = await eda.pcb_PrimitivePolyline.get(pids);',
  '  const parr = Array.isArray(pa) ? pa : Object.values(pa || {});',
  '  parr.forEach(function (p) {',
  '    try {',
  '      if (p.getState_Layer() !== 11) return;',
  '      out.lines.push(p.getState_Polygon().getSource());',
  '    } catch (e) {}',
  '  });',
  '} catch (e) { out.errLines = String(e); }',
  'try {',
  '  const ids = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();',
  '  const ca = await eda.pcb_PrimitiveComponent.get(ids);',
  '  const carr = Array.isArray(ca) ? ca : Object.values(ca || {});',
  '  carr.forEach(function (c) {',
  '    try { out.components.push({ d: c.getState_Designator(), x: c.getState_X(), y: c.getState_Y() }); } catch (e) {}',
  '  });',
  '} catch (e) { out.errComps = String(e); }',
  'try {',
  '  await eda.pcb_Drc.check();',
  '  await new Promise(function (r) { setTimeout(r, 2500); });',
  '  const d = await eda.pcb_Drc.getDrcResult();',
  '  out.drc = { state: d.state, totalCount: d.totalCount };',
  '} catch (e) { out.drc = { err: String(e) }; }',
  'return out;',
].join('\n');

function boardBounds(lines) {
  let x1 = Infinity, x2 = -Infinity, y1 = Infinity, y2 = -Infinity;
  let count = 0;
  // 点串格式：[x1,y1,'L',x2,y2,...] —— 数字按顺序两两成点，'L' 等指令字符跳过
  for (const src of lines) {
    if (!Array.isArray(src)) continue;
    let px = null;
    for (const v of src) {
      if (typeof v !== 'number') continue;
      if (px === null) { px = v; continue; }
      const py = v;
      count++;
      x1 = Math.min(x1, px); x2 = Math.max(x2, px);
      y1 = Math.min(y1, py); y2 = Math.max(y2, py);
      px = null;
    }
  }
  return { x1, x2, y1, y2, has: count > 0 };
}

function analyze(snap) {
  const issues = [];
  const add = (level, rule, detail) => issues.push({ level, rule, detail });
  const b = boardBounds(snap.lines || []);
  const comps = snap.components || [];

  if (!b.has) add('error', 'NO_OUTLINE', '板框层(11)没有闭合折线，无法判定越界');
  if (comps.length === 0) add('warn', 'NO_COMPONENT', 'PCB 上没有器件');

  if (b.has) {
    const edgeMin = EDGE_MIN / MM_PER_UNIT;
    const connEdge = CONNECTOR_EDGE / MM_PER_UNIT;
    for (const c of comps) {
      const outside = c.x < b.x1 || c.x > b.x2 || c.y < b.y1 || c.y > b.y2;
      if (outside) {
        add('error', 'OUT_OF_BOARD', `${c.d} @(${Math.round(c.x)},${Math.round(c.y)}) 在板框外`);
        continue;
      }
      const dEdge = Math.min(c.x - b.x1, b.x2 - c.x, c.y - b.y1, b.y2 - c.y);
      if (dEdge < edgeMin) {
        add('warn', 'EDGE_CLEARANCE', `${c.d} 距板边 ${(dEdge * MM_PER_UNIT).toFixed(2)}mm，小于 ${EDGE_MIN}mm`);
      }
      if (/^J\d/i.test(c.d || '') && dEdge > connEdge) {
        add('warn', 'CONNECTOR_NOT_EDGE', `${c.d} 连接器距板边 ${(dEdge * MM_PER_UNIT).toFixed(2)}mm，应 < ${CONNECTOR_EDGE}mm 便于对壳`);
      }
    }
  }

  // 去耦电容到最近 IC 的距离
  const ics = comps.filter((c) => /^U\d/i.test(c.d || ''));
  const caps = comps.filter((c) => /^C\d/i.test(c.d || ''));
  for (const cap of caps) {
    let best = null;
    for (const u of ics) {
      const d = Math.hypot(cap.x - u.x, cap.y - u.y);
      if (!best || d < best.d) best = { d, u: u.d };
    }
    if (best && best.d > DECOUP_MAX / MM_PER_UNIT) {
      add('warn', 'DECOUPLING_FAR', `${cap.d} 距最近 IC ${best.u} ${(best.d * MM_PER_UNIT).toFixed(2)}mm，超过 ${DECOUP_MAX}mm`);
    }
  }

  if (snap.drc && snap.drc.err) add('error', 'DRC_UNKNOWN', `DRC 读取失败：${snap.drc.err}`);
  else if (snap.drc && snap.drc.totalCount > 0) {
    add('error', 'DRC_FAIL', `DRC 有 ${snap.drc.totalCount} 条违规（state=${snap.drc.state}）`);
  }

  const summary = {
    components: comps.length,
    board: b.has ? {
      w: ((b.x2 - b.x1) * MM_PER_UNIT).toFixed(2) + 'mm',
      h: ((b.y2 - b.y1) * MM_PER_UNIT).toFixed(2) + 'mm',
    } : null,
    drc: snap.drc ? snap.drc.state : 'unknown',
    errors: issues.filter((i) => i.level === 'error').length,
    warnings: issues.filter((i) => i.level === 'warn').length,
  };
  return { summary, issues };
}

function main() {
  const argv = process.argv.slice(2);
  const pcbArgIdx = argv.indexOf('--pcb');
  const wantPcb = pcbArgIdx >= 0 ? argv[pcbArgIdx + 1] : null;
  const save = argv.includes('--save');
  const sessArgIdx = argv.indexOf('--session');
  const session = sessArgIdx >= 0 ? argv[sessArgIdx + 1] : findSession();

  if (!session) {
    console.error('❌ 没有 alive 会话。请先打开嘉立创EDA专业版并打开目标工程。');
    process.exitCode = 2; return;
  }

  let snap;
  try {
    const code = wantPcb
      ? `const PCB='${wantPcb}'; const tab=await eda.dmt_EditorControl.openDocument(PCB);` +
        `await eda.dmt_EditorControl.waitForDocumentReady(tab);\n` + SNAPSHOT
      : SNAPSHOT;
    snap = invoke(session, code);
  } catch (e) {
    console.error(`❌ 读取失败：${e.message}`);
    process.exitCode = 2; return;
  }

  const report = analyze(snap);
  console.log('\n=== PCB 布局检查报告 ===');
  console.log(`器件 ${report.summary.components} · 板框 ${report.summary.board ? report.summary.board.w + ' × ' + report.summary.board.h : '无'} · DRC ${report.summary.drc}`);
  console.log(`error ${report.summary.errors} · warn ${report.summary.warnings}\n`);
  if (report.issues.length === 0) console.log('✅ 未发现问题');
  else for (const i of report.issues) console.log(`[${i.level.toUpperCase()}] ${i.rule}: ${i.detail}`);

  const out = { time: new Date().toISOString(), session, ...report };
  if (save) {
    mkdirSync(REPORT_DIR, { recursive: true });
    const p = join(REPORT_DIR, `pcb_check_${out.time.replace(/[:.]/g, '-')}.json`);
    writeFileSync(p, JSON.stringify(out, null, 2), 'utf8');
    console.log(`\n报告已保存：${p}`);
  }
  process.exitCode = report.summary.errors > 0 ? 1 : 0;
}

main();
