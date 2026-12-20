// 制造文件导出（Gerber / BOM / 坐标文件）——走 lceda-pro invoke 的官方 ManufactureData API
// 用法：node eda-bridge/scripts/export_manufacture.mjs [--out eda-bridge/pcb-out] [--session <id>]
// 输出：JSON 摘要 { ok, outDir, files:[{name,size,path}] }；退出码 0 成功 / 2 无会话或失败
// 说明：easyeda CLI 的 export-gerber 在 footprint hole 读回不完整时会拒绝导出（J1 槽孔），
//       这里直接调用官方 API getGerberFile/getBomFile/getPickAndPlaceFile，base64 回传后落盘。

import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { invoke, pickSession } from './cli.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');

const argv = process.argv.slice(2);
const flagVal = (name) => { const i = argv.indexOf(name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null; };
const outDir = resolve(ROOT, flagVal('--out') || 'eda-bridge/pcb-out');
const sessionArg = flagVal('--session');

const EXPORT_CODE = `
const out = {};
const grab = async function (fn, label) {
  const f = await fn(label);
  if (!f) throw new Error(label + ' 返回空');
  const ab = await f.arrayBuffer();
  const u = new Uint8Array(ab);
  let s = ''; const CH = 8192;
  for (let i = 0; i < u.length; i += CH) s += String.fromCharCode.apply(null, u.subarray(i, i + CH));
  return { name: f.name, size: u.length, b64: btoa(s) };
};
out.gerber = await grab(function (n) { return eda.pcb_ManufactureData.getGerberFile(n); }, 'gerber');
out.bom = await grab(function (n) { return eda.pcb_ManufactureData.getBomFile(n); }, 'bom');
out.pos = await grab(function (n) { return eda.pcb_ManufactureData.getPickAndPlaceFile(n); }, 'pos');
return out;
`;

try {
  const session = pickSession(sessionArg || undefined);
  const v = invoke(EXPORT_CODE, { session, timeout: 300000 });
  const map = { gerber: 'gerber.zip', bom: 'bom.xlsx', pos: 'pos.xlsx' };
  mkdirSync(outDir, { recursive: true });
  const files = [];
  for (const k of ['gerber', 'bom', 'pos']) {
    const f = v[k];
    if (!f || !f.b64) throw new Error(`缺少 ${k} 导出内容`);
    const buf = Buffer.from(f.b64, 'base64');
    const p = join(outDir, map[k]);
    writeFileSync(p, buf);
    files.push({ name: map[k], size: statSync(p).size, path: p });
  }
  console.log(JSON.stringify({ ok: true, session, outDir, files }, null, 2));
} catch (e) {
  console.log(JSON.stringify({ ok: false, outDir, files: [], error: String(e && e.message ? e.message : e) }, null, 2));
  process.exit(2);
}
