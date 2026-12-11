#!/usr/bin/env node
// 原理图只读校验器 —— 检查员会话专用，绝不修改工程
// 用法：
//   node eda-bridge/scripts/check_sch.mjs            # 读当前 EDA 活动窗口的原理图并校验
//   node eda-bridge/scripts/check_sch.mjs --save     # 同时把报告写到 eda-bridge/reports/
// 前置：EDA 已打开目标工程 + bridge-server 已启动（端口 49620-49629）
// 退出码：0=无 error，1=有 error，2=环境不通

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT_DIR = join(HERE, '..', 'reports');
const GRID = 5; // 50mil = 5 单位（1 单位 = 10mil）

async function findBridge() {
  for (let p = 49620; p <= 49629; p++) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/health`, { signal: AbortSignal.timeout(2000) });
      if (!r.ok) continue;
      const j = await r.json();
      if (j.service === 'easyeda-bridge') return { port: p, health: j };
    } catch {}
  }
  return null;
}

async function execute(port, code) {
  const r = await fetch(`http://127.0.0.1:${port}/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
    signal: AbortSignal.timeout(30000),
  });
  const j = await r.json();
  if (!j.success) throw new Error(`execute 失败: ${j.error || JSON.stringify(j)}`);
  return j.result;
}

// 快照代码：只读，单行无注释（桥接侧限制）
const SNAPSHOT_CODE = [
  'var out={components:[],wires:[],flags:[]};',
  'try{var c=sch_PrimitiveComponent.getAll();var ks=Object.keys(c||{});',
  'for(var i=0;i<ks.length;i++){var v=c[ks[i]];if(!v)continue;',
  'var pins=[];try{var ps=v.getAllPins();for(var j=0;j<ps.length;j++){pins.push({x:ps[j].x,y:ps[j].y,n:ps[j].pinNumber,r:ps[j].rotation});}}catch(e){}',
  'out.components.push({id:v.primitiveId||ks[i],t:v.componentType,d:v.designator||"",n:v.name||"",x:v.x,y:v.y,r:v.rotation,m:!!v.mirror,pins:pins});}}catch(e){out.errC=String(e);}',
  'try{var w=sch_PrimitiveWire.getAll();var wk=Object.keys(w||{});',
  'for(var i=0;i<wk.length;i++){var v=w[wk[i]];if(!v)continue;out.wires.push({id:v.primitiveId||wk[i],net:v.net||"",line:v.line||[]});}}catch(e){out.errW=String(e);}',
  'try{var f=sch_PrimitiveNetFlag.getAll();var fk=Object.keys(f||{});',
  'for(var i=0;i<fk.length;i++){var v=f[fk[i]];if(!v)continue;out.flags.push({id:v.primitiveId||fk[i],net:v.net||"",x:v.x,y:v.y,r:v.rotation,kind:v.netFlagType||v.flagType||""});}}catch(e){out.errF=String(e);}',
  'return out;',
].join('');

function boxOf(comp) {
  if (!comp.pins || comp.pins.length === 0) return null;
  const xs = comp.pins.map((p) => p.x);
  const ys = comp.pins.map((p) => p.y);
  return { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) };
}

function overlap(a, b) {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  return w > 0 && h > 0 ? w * h : 0;
}

function analyze(snap) {
  const issues = [];
  const add = (level, rule, detail) => issues.push({ level, rule, detail });

  const comps = (snap.components || []).filter((c) => c.t === 'part' || c.d);
  const wires = snap.wires || [];
  const flags = snap.flags || [];

  // 规则 1：元件包围盒重叠（同一元件多子部件除外）
  const boxes = comps.filter((c) => c.t === 'part').map((c) => ({ c, b: boxOf(c) })).filter((o) => o.b);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const area = overlap(boxes[i].b, boxes[j].b);
      if (area > 0) {
        add('error', 'OVERLAP', `${boxes[i].c.d || boxes[i].c.id} 与 ${boxes[j].c.d || boxes[j].c.id} 包围盒相交，重叠面积 ${Math.round(area)}`);
      }
    }
  }

  // 规则 2：栅格对齐（50mil）
  for (const c of comps) {
    if (c.x % GRID !== 0 || c.y % GRID !== 0) {
      add('warn', 'GRID', `${c.d || c.id} 坐标 (${c.x}, ${c.y}) 不在 ${GRID * 10}mil 栅格上`);
    }
  }

  // 规则 3：GND 朝下、电源朝上（rotation 语义：0=地朝下/电源朝上，180=反向）
  for (const f of flags) {
    const isGnd = /^(GND|AGND|PGND|DGND)/i.test(f.net || '');
    if (isGnd && f.r % 360 !== 0) {
      add('error', 'GND_ROT', `接地符号 ${f.net} @(${f.x},${f.y}) rotation=${f.r}，应为 0（朝下）`);
    }
    if (!isGnd && f.r % 360 === 180) {
      add('warn', 'PWR_ROT', `电源符号 ${f.net} @(${f.x},${f.y}) rotation=180，可能朝向反了`);
    }
  }

  // 规则 4：引脚是否落在某根线的端点/折点上
  const nodeSet = new Set();
  for (const w of wires) {
    const L = w.line || [];
    for (let i = 0; i + 1 < L.length; i += 2) {
      nodeSet.add(`${Math.round(L[i])},${Math.round(L[i + 1])}`);
    }
  }
  let dangling = 0;
  const danglingList = [];
  for (const c of comps) {
    for (const p of c.pins || []) {
      const key = `${Math.round(p.x)},${Math.round(p.y)}`;
      if (!nodeSet.has(key)) {
        dangling++;
        if (danglingList.length < 30) danglingList.push(`${c.d || c.id}.${p.n}@(${p.x},${p.y})`);
      }
    }
  }
  if (dangling > 0) {
    add('warn', 'DANGLING_PIN', `${dangling} 个引脚没有连线（可能已标 NC，需人工确认）：${danglingList.join(' ')}${dangling > 30 ? ' …' : ''}`);
  }

  // 规则 5：网络名是否为空
  const noNet = wires.filter((w) => !w.net);
  if (noNet.length) {
    add('info', 'NO_NET', `${noNet.length} 根导线没有网络名（未必是问题）`);
  }

  const summary = {
    components: comps.length,
    parts: boxes.length,
    wires: wires.length,
    flags: flags.length,
    errors: issues.filter((i) => i.level === 'error').length,
    warnings: issues.filter((i) => i.level === 'warn').length,
  };
  return { summary, issues };
}

const main = async () => {
  const bridge = await findBridge();
  if (!bridge) {
    console.error('❌ 找不到 bridge-server（49620-49629 无响应）。先启动：node scripts/bridge-server.mjs');
    process.exitCode = 2;
    return;
  }
  if (!bridge.health.edaConnected) {
    console.error('❌ 桥接已启动但 EDA 未连接：在 EDA 里点「API 网关 → 重新连接」（顺序：先起服务再点 EDA）');
    process.exitCode = 2;
    return;
  }

  let snap;
  try {
    snap = await execute(bridge.port, SNAPSHOT_CODE);
  } catch (e) {
    console.error(`❌ 读取失败：${e.message}`);
    process.exitCode = 2;
    return;
  }

  if (!snap || !snap.components || (snap.components.length === 0 && (!snap.wires || snap.wires.length === 0))) {
    console.error('❌ 读到的原理图为空。请在 EDA 里打开目标工程并激活其窗口。');
    process.exitCode = 2;
    return;
  }

  const report = analyze(snap);
  const out = {
    time: new Date().toISOString(),
    port: bridge.port,
    ...report,
    rawErrors: { components: snap.errC || null, wires: snap.errW || null, flags: snap.errF || null },
  };

  console.log(`\n=== 原理图校验报告 ===`);
  console.log(`元件 ${report.summary.components} / 导线 ${report.summary.wires} / 符号 ${report.summary.flags}`);
  console.log(`error ${report.summary.errors} · warn ${report.summary.warnings}\n`);
  if (report.issues.length === 0) {
    console.log('✅ 未发现问题');
  } else {
    for (const i of report.issues) console.log(`[${i.level.toUpperCase()}] ${i.rule}: ${i.detail}`);
  }

  if (process.argv.includes('--save')) {
    mkdirSync(REPORT_DIR, { recursive: true });
    const name = `check_${out.time.replace(/[:.]/g, '-')}.json`;
    const path = join(REPORT_DIR, name);
    writeFileSync(path, JSON.stringify(out, null, 2), 'utf8');
    console.log(`\n报告已保存：${path}`);
  }

  process.exitCode = report.summary.errors > 0 ? 1 : 0;
};

main();
