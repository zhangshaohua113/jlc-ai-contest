#!/usr/bin/env node
// T2 链路固化：原理图 → PCB → 板框 → 自动布局 → 自动布线 → DRC → 制造文件
// 用法：
//   node eda-bridge/scripts/t2_pipeline.mjs --pcb <pcbUuid> [--width 15] [--height 22]
//   可选：--no-import 跳过原理图导入、--session <id> 指定会话、--out <dir> 导出目录
//
// 前置：
//   1. 嘉立创EDA专业版已打开目标工程，且该工程有 PCB 页
//   2. CLI 可用（lceda-pro session list 能看到 alive 会话）
//
// 退出码：0=全链路成功且 DRC 通过；1=有违规或某步失败；2=环境不通

import { execSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT_DIR = join(HERE, '..', 'reports');
const DEFAULT_OUT = join(HERE, '..', 'pcb-out');

// ---------- 参数 ----------
function parseArgs(argv) {
  const a = { width: 15, height: 22, doImport: true, pcb: null, session: null, out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--pcb') a.pcb = argv[++i];
    else if (k === '--width') a.width = Number(argv[++i]);
    else if (k === '--height') a.height = Number(argv[++i]);
    else if (k === '--no-import') a.doImport = false;
    else if (k === '--session') a.session = argv[++i];
    else if (k === '--out') a.out = argv[++i];
  }
  return a;
}

// ---------- CLI 封装 ----------
function runLceda(args, timeoutMs = 900000) {
  const parts = args.map((x) => (/\s/.test(x) ? `"${x}"` : x));
  // lceda-pro 把结果写到 stderr，必须合并，否则 execSync 只拿到空 stdout
  const cmd = ['lceda-pro', ...parts].join(' ') + ' 2>&1';
  return execSync(cmd, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 200 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function findSession() {
  const raw = runLceda(['session', 'list'], 60000);
  const line = raw.split(/\r?\n/).map((s) => s.trim()).find((s) => s.startsWith('{'));
  if (!line) return null;
  const j = JSON.parse(line);
  const alive = (j.value || []).filter((s) => s.status === 'alive');
  if (!alive.length) return null;
  const s = alive[alive.length - 1];
  return s.sessionId;
}

function invoke(session, code, timeoutMs = 900000) {
  const dir = mkdtempSync(join(tmpdir(), 't2-'));
  const file = join(dir, 'code.js');
  writeFileSync(file, code, 'utf8');
  const raw = runLceda(['invoke', '--session', session, '--code-file', file, '--timeout', String(timeoutMs)], timeoutMs + 60000);
  const line = raw.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
  if (!line) throw new Error(`invoke 无 JSON 输出：${raw.slice(0, 300)}`);
  const j = JSON.parse(line);
  if (!j.ok) throw new Error(`invoke 失败：${j.err || JSON.stringify(j).slice(0, 300)}`);
  return j.value;
}

// ---------- EDA 侧代码 ----------
function buildCode(a) {
  // PCB 坐标单位 = 1 mil = 0.0254mm（实测核对：PH2.0 2.0mm 焊盘间距 = 78.8 单位）
  const W = Math.round(a.width / 0.0254);
  const H = Math.round(a.height / 0.0254);
  const lines = [
    'const out = {};',
    `const PCB = '${a.pcb}';`,
    'const tab = await eda.dmt_EditorControl.openDocument(PCB);',
    'out.ready = await eda.dmt_EditorControl.waitForDocumentReady(tab);',
  ];
  if (a.doImport) {
    lines.push(
      'await eda.pcb_Document.importChanges(undefined, true);',
      "await new Promise(function (r) { eda.sys_Timer.setTimeoutTimer('i' + Date.now(), 1500, r); });"
    );
  }
  lines.push(
    // 器件数
    'try { out.components = (await eda.pcb_PrimitiveComponent.getAllPrimitiveId()).length; } catch (e) { out.components = -1; }',
    // 清布线
    'try { await eda.pcb_Document.clearRouting(); } catch (e) {}',
    // 删旧板框
    'try {',
    '  const pids = await eda.pcb_PrimitivePolyline.getAllPrimitiveId();',
    '  const pa = await eda.pcb_PrimitivePolyline.get(pids);',
    '  const parr = Array.isArray(pa) ? pa : Object.values(pa || {});',
    '  const del = [];',
    '  parr.forEach(function (p) { try { if (p.getState_Layer() === 11) del.push(p.getState_PrimitiveId()); } catch (e) {} });',
    '  if (del.length) await eda.pcb_PrimitivePolyline.delete(del);',
    '  out.removedOutlines = del.length;',
    '} catch (e) { out.removedOutlines = -1; }',
    // 建新板框
    `const poly = eda.pcb_MathPolygon.createPolygon([0, 0, 'L', ${W}, 0, ${W}, ${H}, 0, ${H}, 0, 0]);`,
    "const pl = await eda.pcb_PrimitivePolyline.create('', 11, poly, 10, false);",
    'out.outline = pl.getState_PrimitiveId();',
    // 布局
    'try { out.layout = await eda.pcb_Document.autoLayout(); } catch (e) { out.layout = { err: String(e) }; }',
    "await new Promise(function (r) { eda.sys_Timer.setTimeoutTimer('l' + Date.now(), 1000, r); });",
    // 布线
    'try { out.route = await eda.pcb_Document.autoRouting(); } catch (e) { out.route = { err: String(e) }; }',
    // DRC
    'try {',
    '  await eda.pcb_Drc.check();',
    '  const d = await eda.pcb_Drc.getDrcResult();',
    '  out.drc = { state: d.state, totalCount: d.totalCount, violations: (d.violations || []).slice(0, 20) };',
    '} catch (e) { out.drc = { err: String(e) }; }',
    // 实际占用
    'try {',
    '  const ids2 = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();',
    '  const a2 = await eda.pcb_PrimitiveComponent.get(ids2);',
    '  const arr2 = Array.isArray(a2) ? a2 : Object.values(a2 || {});',
    '  let mnX = 1e9, mxX = -1e9, mnY = 1e9, mxY = -1e9;',
    '  arr2.forEach(function (c) { try { const x = c.getState_X(), y = c.getState_Y();',
    '    if (x < mnX) mnX = x; if (x > mxX) mxX = x;',
    '    if (y < mnY) mnY = y; if (y > mxY) mxY = y; } catch (e) {} });',
    '  out.extent = { x: [Math.round(mnX), Math.round(mxX)], y: [Math.round(mnY), Math.round(mxY)] };',
    '} catch (e) {}',
    'return out;'
  );
  return lines.join('\n');
}

function buildExportCode() {
  return [
    'const out = {};',
    // CLI 下 saveFile 会弹对话框不可用，改为 base64 回传给 Node 落盘
    'const grab = async function (fn, label) {',
    '  const f = await fn(label);',
    '  const ab = await f.arrayBuffer();',
    '  const u = new Uint8Array(ab);',
    '  if (u.length > 8 * 1024 * 1024) return { name: f.name, size: u.length, skipped: true };',
    "  let s = ''; const CH = 8192;",
    '  for (let i = 0; i < u.length; i += CH) s += String.fromCharCode.apply(null, u.subarray(i, i + CH));',
    '  return { name: f.name, size: u.length, b64: btoa(s) };',
    '};',
    "out.gerber = await grab(function (n) { return eda.pcb_ManufactureData.getGerberFile(n); }, 'gerber');",
    "out.bom = await grab(function (n) { return eda.pcb_ManufactureData.getBomFile(n); }, 'bom');",
    "out.pos = await grab(function (n) { return eda.pcb_ManufactureData.getPickAndPlaceFile(n); }, 'pos');",
    'return out;'
  ].join('\n');
}

// ---------- 主流程 ----------
const log = (s) => console.log(s);
const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : n);

function main() {
  const a = parseArgs(process.argv.slice(2));
  if (!a.pcb) {
    console.error('缺少 --pcb <pcbUuid>。可用 lceda-pro doc api 或先读 getCurrentPcbInfo 获取。');
    process.exitCode = 2;
    return;
  }

  let session = a.session;
  if (!session) {
    try { session = findSession(); } catch (e) {
      console.error(`❌ 无法获取会话：${e.message}`);
      process.exitCode = 2; return;
    }
  }
  if (!session) {
    console.error('❌ 没有 alive 会话。请先打开嘉立创EDA专业版并打开目标工程。');
    process.exitCode = 2; return;
  }

  log(`会话 ${session}`);
  log(`板框 ${a.width} × ${a.height} mm`);

  log('[1/3] 导入 → 板框 → 布局 → 布线 → DRC ...');
  let r;
  try { r = invoke(session, buildCode(a)); }
  catch (e) {
    console.error(`❌ 主流程失败：${e.message}`);
    process.exitCode = 2; return;
  }

  log(`  器件 ${r.components} 个，删除旧板框 ${r.removedOutlines} 条`);
  log(`  布局 ${r.layout && r.layout.successComponentsCount}/${r.components}，耗时 ${r.layout && r.layout.duration} ms`);
  log(`  布线 ${r.route && r.route.successNetsCount}/${r.route && r.route.totalNetsCount}，耗时 ${r.route && r.route.duration} ms`);
  if (r.route && r.route.failedNets && r.route.failedNets.length) {
    log(`  未布通网络：${r.route.failedNets.join(', ')}`);
  }
  log(`  DRC ${r.drc && r.drc.state}，违规 ${r.drc && r.drc.totalCount}`);
  if (r.extent) log(`  实际占用 X[${r.extent.x}] Y[${r.extent.y}]（单位 mil，÷39.37=mm）`);

  log('[2/3] 导出制造文件 ...');
  let exp = null;
  try { exp = invoke(session, buildExportCode(), 300000); }
  catch (e) { console.error(`  ⚠️ 导出失败：${e.message}`); }

  mkdirSync(a.out, { recursive: true });
  const saved = {};
  if (exp) {
    for (const k of ['gerber', 'bom', 'pos']) {
      const f = exp[k];
      if (!f || !f.b64) { saved[k] = f ? `${f.name} (${fmt(f.size)} 字节，未回传)` : 'null'; continue; }
      const ext = k === 'gerber' ? '.zip' : '.xlsx';
      const safe = String(f.name || k).replace(/[^\w.-]/g, '_');
      const p = join(a.out, safe.endsWith(ext) ? safe : safe + ext);
      writeFileSync(p, Buffer.from(f.b64, 'base64'));
      saved[k] = p;
      log(`  ${k}: ${fmt(f.size)} 字节 → ${p}`);
    }
  }

  log('[3/3] 写报告 ...');
  const report = {
    time: new Date().toISOString(),
    session,
    board: { width: a.width, height: a.height, unit: 'mm' },
    ...r,
    exported: saved,
  };
  mkdirSync(REPORT_DIR, { recursive: true });
  const rp = join(REPORT_DIR, `t2_${report.time.replace(/[:.]/g, '-')}.json`);
  writeFileSync(rp, JSON.stringify(report, null, 2), 'utf8');
  log(`  报告 → ${rp}`);

  const ok = r.drc && r.drc.state === 'passed' && r.drc.totalCount === 0;
  log('');
  log(ok ? '✅ 全链路通过，DRC 零违规' : `❌ DRC 未通过（${r.drc && r.drc.totalCount} 条违规）`);
  process.exitCode = ok ? 0 : 1;
}

main();
