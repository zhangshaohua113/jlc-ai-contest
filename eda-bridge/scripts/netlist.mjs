import fs from 'node:fs';
import path from 'node:path';

const BRIDGE = 'http://127.0.0.1:49620/execute';
const OUT = path.resolve('D:/嘉立创比赛/eda-bridge/data');

const code =
  "const s=await eda.sch_Netlist.getNetlist(); return {len:s.length, head:s.slice(0,400), txt:s};";

const r = await fetch(BRIDGE, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ code }),
});
const j = await r.json();
if (!j.success) {
  console.error('netlist failed:', j.error);
  process.exit(1);
}
const txt = j.result.txt || '';
fs.writeFileSync(path.join(OUT, 'netlist.txt'), txt, 'utf8');
console.log('netlist length:', j.result.len);
console.log('head:\n' + j.result.head);
