#!/usr/bin/env node
// 一键许愿 · 工位5 前置：确保本地 .eprj3 工程存在并已在 EDA 中打开
// 用法：node eda-bridge/scripts/ensure_project.mjs --name "42步进电机驱动控制板" [--desc "..."]
// 输出：最后一行 JSON { ok, action, projectName, projectPath, eprj3File, sessionId, boards, ... }
// 约束：
//  - 不关闭用户自己打开的工程（如 555 呼吸灯板）；只关闭本次创建的临时空会话
//  - 优先复用已打开的匹配工程 / 已存在的本地工程目录
//  - EDA 未启动时由 `lceda-pro open` 自动拉起客户端；失败则明确报错，不假绿

import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

function q(s) { return '"' + String(s).replace(/"/g, '\\"') + '"'; }
function cli(args, timeout = 60000) {
  const parts = args.map((a) => (String(a).startsWith('--') ? String(a) : q(a)));
  return execSync(['lceda-pro', ...parts].join(' ') + ' 2>&1', {
    encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function pickJson(raw) {
  const txt = String(raw || '').trim();
  try { return JSON.parse(txt); } catch {}
  const lines = txt.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.startsWith('{'));
  for (const l of lines.reverse()) { try { return JSON.parse(l); } catch {} }
  throw new Error('无 JSON 输出：' + txt.slice(0, 300));
}
function listSessions() {
  try { return (pickJson(cli(['session', 'list'], 30000)).value) || []; } catch { return []; }
}
function aliveSessionMatching(name) {
  const list = listSessions().filter((s) => s.status === 'alive');
  return list.find((s) => String(s.title || '').includes(name) || String(s.path || '').includes(name)) || null;
}
function invoke(sessionId, code, timeout = 60000) {
  const dir = mkdtempSync(join(tmpdir(), 'wishproj-'));
  const f = join(dir, 'c.js');
  writeFileSync(f, code, 'utf8');
  const j = pickJson(cli(['invoke', '--session', sessionId, '--code-file', f, '--timeout', String(timeout)], timeout + 15000));
  if (!j.ok) throw new Error(j.err || 'invoke 失败');
  return j.value;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function ensureBoard(sessionId) {
  const code = [
    'const wait = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer("w-" + Math.random(), ms, r));',
    'let boards = [];',
    'try { boards = await eda.dmt_Board.getAllBoardsInfo(); } catch (e) {}',
    'if (!boards || !boards.length) {',
    '  try { await eda.dmt_Board.createBoard(); } catch (e) {}',
    '  await wait(2000);',
    '  try { boards = await eda.dmt_Board.getAllBoardsInfo(); } catch (e) {}',
    '}',
    'return { boards: (boards || []).map((b) => ({ name: b.name, pcb: b.pcb && b.pcb.name, schematic: b.schematic && b.schematic.name, page: b.schematic && b.schematic.page && b.schematic.page[0] && b.schematic.page[0].name })) };',
  ].join('\n');
  const r = invoke(sessionId, code, 60000);
  return (r && r.boards) || [];
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const friendlyName = String(arg('--name') || '').trim();
  const desc = String(arg('--desc') || '一键许愿自动创建工程');
  if (!friendlyName) throw new Error('缺少 --name');

  // 1) 已有匹配的打开会话：直接复用（不打扰用户其它工程）
  let s = aliveSessionMatching(friendlyName);
  if (s) {
    const boards = await ensureBoard(s.sessionId);
    return {
      ok: true, action: 'reuse', projectName: friendlyName,
      projectPath: s.path || null, eprj3File: s.path && s.path.endsWith('.eprj3') ? s.path : null,
      sessionId: s.sessionId, boards, note: '已有打开的匹配工程，直接复用',
    };
  }

  // 2) 本地已存在同名工程目录：直接打开（不重复创建）
  const projectsDir = join(homedir(), 'Documents', 'LCEDA-Pro', 'projects');
  const folder = join(projectsDir, friendlyName);
  const eprj3File = join(folder, friendlyName + '.eprj3');
  let action = 'opened';
  if (!existsSync(eprj3File)) {
    // 3) 新建：先开一个临时空编辑器会话（EDA 未启动时此命令会自动拉起客户端）
    action = 'created';
    const bareRaw = pickJson(cli(['open'], 45000));
    const bare = bareRaw.value || {};
    if (!bare.sessionId) throw new Error('无法启动嘉立创EDA 编辑器会话');
    try {
      const safeName = 'wish-' + Date.now().toString(36);
      const code = [
        'const wait = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer("w-" + Math.random(), ms, r));',
        `const uuid = await eda.dmt_Project.createProject(${JSON.stringify(friendlyName)}, ${JSON.stringify(safeName)}, undefined, undefined, ${JSON.stringify(desc)}, undefined, 'eprj3');`,
        'await wait(1500);',
        'return { uuid: uuid || null };',
      ].join('\n');
      const r = invoke(bare.sessionId, code, 60000);
      if (!r || !r.uuid) throw new Error('createProject 未返回工程 UUID');
    } finally {
      // 只关闭本次创建的临时空会话，不影响用户已打开的工程
      try { cli(['session', 'close', bare.sessionId], 15000); } catch {}
    }
    // 等工程目录落盘
    for (let i = 0; i < 30 && !existsSync(eprj3File); i++) await sleep(200);
    if (!existsSync(eprj3File)) throw new Error('工程已创建但未找到本地 .eprj3 文件：' + eprj3File);
  }

  // 4) 打开本地 .eprj3（新窗口会话）
  const openRaw = pickJson(cli(['open', '--path', eprj3File], 45000));
  const opened = openRaw.value || {};
  if (!opened.sessionId) throw new Error('打开本地工程失败：' + JSON.stringify(openRaw).slice(0, 200));
  s = null;
  for (let i = 0; i < 30; i++) {
    s = listSessions().find((x) => x.sessionId === opened.sessionId && x.status === 'alive');
    if (s) break;
    await sleep(300);
  }
  if (!s) throw new Error('工程窗口未就绪（session 未 alive）');
  const boards = await ensureBoard(s.sessionId);
  return {
    ok: true, action, projectName: friendlyName,
    projectPath: folder, eprj3File, sessionId: s.sessionId, boards,
    note: action === 'created' ? '已自动新建本地 .eprj3 工程并打开（空工程，含原理图/PCB 文档）' : '已打开本地已有工程',
  };
}

main().then((res) => {
  console.log(JSON.stringify(res));
}).catch((e) => {
  console.log(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }));
  process.exitCode = 1;
});
