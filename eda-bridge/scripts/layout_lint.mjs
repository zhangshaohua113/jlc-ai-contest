#!/usr/bin/env node
// 原理图布局规则检查 —— 只读
// 规则（来自用户经验）：
//   BENT_WIRE       导线折弯 > 1 处（七拐八拐）
//   SYMBOL_FACING   符号朝向未背离导线
//   SYMBOL_DANGLING 符号锚点未落在任何导线端点
//   PIN_NOT_WIRED   引脚没有导线经过
// 用法：node eda-bridge/scripts/layout_lint.mjs [--save]
// 退出码：0=无 error，1=有 error，2=环境不通

import { execSync } from 'node:child_process';
import { writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
  'const c = await eda.sch_PrimitiveComponent.getAll();',
  'const comps = [], syms = [];',
  'for (const k of Object.keys(c || {})) {',
  '  const v = c[k]; if (!v) continue;',
  '  const base = { x: Math.round(v.x), y: Math.round(v.y), r: v.rotation || 0 };',
  '  if (v.componentType === "netflag" || v.componentType === "netport") {',
  '    syms.push(Object.assign({ t: v.componentType, net: v.net || "" }, base));',
  '  } else if (v.componentType === "part") {',
  '    const o = Object.assign({ d: v.designator || "", t: "part" }, base, { pins: [] });',
  '    try { const ps = await v.getAllPins(); o.pins = (ps || []).map(function (p) { return { n: p.pinNumber, x: Math.round(p.x), y: Math.round(p.y) }; }); } catch (e) {}',
  '    comps.push(o);',
  '  }',
  '}',
  'const w = await eda.sch_PrimitiveWire.getAll();',
  'const wires = [];',
  'for (const k of Object.keys(w || {})) {',
  '  const v = w[k]; if (!v) continue;',
  '  wires.push({ net: v.net || "", line: v.line || [] });',
  '}',
  'return { comps: comps, syms: syms, wires: wires };',
].join('\n');

const GND_UP = 180, GND_DOWN = 0, GND_LEFT = 270, GND_RIGHT = 90;
const PWR_UP = 0, PWR_DOWN = 180, PWR_LEFT = 90, PWR_RIGHT = 270;

function analyze(snap) {
  const issues = [];
  const add = (lv, rule, d) => issues.push({ level: lv, rule, detail: d });

  // 1. 导线折弯
  for (const w of snap.wires) {
    const L = w.line || [];
    const verts = Math.floor(L.length / 2);
    if (verts >= 4) {
      add('warn', 'BENT_WIRE', `net=${w.net || '(无名)'} 有 ${verts - 2} 处折弯，顶点 ${verts} 个`);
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
    if (!dir) continue;
    const isGnd = /^(GND|AGND|PGND|DGND)/i.test(s.net);
    const want = isGnd
      ? { up: GND_DOWN, down: GND_UP, left: GND_RIGHT, right: GND_LEFT }[dir]
      : { up: PWR_DOWN, down: PWR_UP, left: PWR_RIGHT, right: PWR_LEFT }[dir];
    if (s.r % 360 !== want % 360) {
      add('warn', 'SYMBOL_FACING', `${s.net}@(${s.x},${s.y}) 导线朝${dir}，符号应 rot=${want}，实际 rot=${s.r}`);
    }
  }

  // 4. 引脚是否落在导线端点
  let pinDangling = 0;
  const pinList = [];
  for (const c of snap.comps) {
    for (const p of c.pins || []) {
      if (!nodeSet.has(p.x + ',' + p.y)) {
        pinDangling++;
        if (pinList.length < 20) pinList.push(`${c.d}.${p.n}@(${p.x},${p.y})`);
      }
    }
  }
  if (pinDangling) add('warn', 'PIN_NOT_WIRED', `${pinDangling} 个引脚无导线端点：${pinList.join(' ')}`);

  return {
    summary: {
      comps: snap.comps.length, syms: snap.syms.length, wires: snap.wires.length,
      errors: issues.filter((i) => i.level === 'error').length,
      warnings: issues.filter((i) => i.level === 'warn').length,
    },
    issues,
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
  console.log(`元件 ${r.summary.comps} · 符号 ${r.summary.syms} · 导线 ${r.summary.wires}`);
  console.log(`error ${r.summary.errors} · warn ${r.summary.warnings}\n`);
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
main();
