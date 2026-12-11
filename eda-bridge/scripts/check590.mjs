import fs from 'node:fs';
import path from 'node:path';
const OUT = path.resolve('D:/嘉立创比赛/eda-bridge/data');
const j = JSON.parse(fs.readFileSync(path.join(OUT, 'netlist.txt'), 'utf8'));

const targets = ['5900', '3R6', '3.6', 'HR911130A'];
for (const [uid, comp] of Object.entries(j.components)) {
  const props = comp.props || {};
  const des = props.Designator || '';
  if (!/^R/.test(des)) continue;
  const mp = props['Manufacturer Part'] || '';
  const val = props.Value || '';
  const desc = props.Description || '';
  const hit = targets.some((t) => mp.includes(t) || val.includes(t) || desc.includes(t));
  if (!hit) continue;
  const nets = Object.values(comp.pinInfoMap || {}).map((p) => p.net || '').filter(Boolean);
  const dm = /阻值[:：]\s*([0-9.]+)\s*([KkMmR]?)/.exec(desc);
  const v = dm ? dm[1] + dm[2].toUpperCase() : val;
  console.log(`${des.padEnd(6)} val=${v.padEnd(6)} mp=${mp.padEnd(24)} nets=${JSON.stringify([...new Set(nets)])}`);
}
