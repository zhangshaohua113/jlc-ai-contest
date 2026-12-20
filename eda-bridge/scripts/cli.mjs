// 统一 CLI 调用封装 —— 供校验器/检查员脚本复用
// 用 lceda-pro / easyeda-pro 内置 CLI 的 invoke 通道执行 JS，比 WebSocket 桥接更稳
// （桥接需要手工在 EDA 里点「重新连接」，CLI 直接读运行中的会话）

import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const CANDIDATES = [
  process.env.LCEDA_CLI,
  process.env.EASYEDA_CLI,
  'C:/Users/Administrator/AppData/Local/Programs/lceda-pro/lceda-pro.exe',
  'C:/Program Files/lceda-pro/lceda-pro.exe',
  'C:/Program Files/easyeda-pro/easyeda-pro.exe',
].filter(Boolean);

export function findCli() {
  for (const p of CANDIDATES) {
    if (existsSync(p)) return p;
  }
  throw new Error('找不到 lceda-pro / easyeda-pro 可执行文件，请设置环境变量 LCEDA_CLI 指向它');
}

function run(args, timeout = 180000) {
  const cli = findCli();
  const buf = execFileSync(cli, args, {
    timeout,
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  return JSON.parse(buf.toString('utf8'));
}

/** 列出所有会话；返回 { sessionId, title, path, origin }[] */
export function listSessions() {
  const r = run(['session', 'list'], 60000);
  if (!r.ok) throw new Error(`session list 失败：${JSON.stringify(r.error)}`);
  return r.value || [];
}

/** 选一个可用的会话：优先用户打开的窗口，其次任意 alive 会话 */
export function pickSession(sessionId) {
  if (sessionId) return sessionId;
  const all = listSessions();
  const alive = all.filter((s) => s.status === 'alive');
  const user = alive.find((s) => s.origin === 'user');
  const chosen = user || alive[alive.length - 1];
  if (!chosen) throw new Error('没有可用的 EDA 会话：请先打开目标工程');
  return chosen.sessionId;
}

/**
 * 在指定会话里执行一段 **async 函数体**（记得 return）。
 * 返回 invoke 的 value；业务失败请在代码里 throw。
 */
export function invoke(code, { session, timeout = 180000 } = {}) {
  const sid = pickSession(session);
  const dir = mkdtempSync(join(tmpdir(), 'eda-cli-'));
  const file = join(dir, 'code.js');
  writeFileSync(file, code, 'utf8');
  try {
    const r = run(['invoke', '--session', sid, '--code-file', file, '--timeout', String(timeout)], timeout + 30000);
    if (!r.ok) {
      const err = r.error || {};
      throw new Error(`invoke 失败 [${err.code || '?'}] ${err.message || JSON.stringify(err)}`);
    }
    return r.value;
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

/** 读当前工程身份三元组（projectId / schematicName / pageName） */
export const IDENTITY_CODE = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
let sch = null, page = null;
for (const b of (proj.data || [])) {
  if (b.schematic) { sch = b.schematic; page = (b.schematic.page || [])[0]; break; }
}
if (!sch || !page) throw new Error('当前工程没有原理图页');
return { projectId: proj.uuid, projectName: proj.friendlyName || proj.name, schematicName: sch.name, pageName: page.name };
`;

/** 会话基本信息（命令行自检用） */
export function describeSession(sessionId) {
  const all = listSessions();
  return all.find((s) => s.sessionId === sessionId) || null;
}
