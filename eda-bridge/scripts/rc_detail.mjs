import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('D:/嘉立创比赛/eda-bridge/data');
const j = JSON.parse(fs.readFileSync(path.join(OUT, 'netlist.txt'), 'utf8'));

const R = {};       // 阻值 -> {count, packs:{}, descSample}
const C = {};       // 容值 -> {count, packs:{}, volt:{}, descSample}
const packR = {};   // 封装 -> count (电阻)
const packC = {};   // 封装 -> count (电容)
const voltDist = {}; // 电容耐压 -> count

function parseR(comp) {
  const props = comp.props || {};
  const des = props.Designator || '';
  if (!/^R/.test(des)) return;
  const val = props.Value || '';
  const mp = props['Manufacturer Part'] || '';
  const desc = props.Description || '';
  const fp = props.FootprintName || '';
  // 阻值从 Value 或 desc 里解析，优先 desc 的 "阻值:xxx"
  let rv = val;
  const dm = /阻值[:：]\s*([0-9.]+)\s*([KkMmR]?)/.exec(desc);
  if (dm) {
    rv = dm[1] + dm[2].toUpperCase();
  } else {
    // 从 Manufacturer Part 解析 3位/4位 EIA
    const m2 = /([0-9]+[RKM]?[0-9]*)/.exec(mp);
    if (m2) rv = m2[1];
  }
  const key = rv || '(none)';
  if (!R[key]) R[key] = { count: 0, packs: {}, descSample: desc.slice(0, 60) };
  R[key].count++;
  R[key].packs[fp] = (R[key].packs[fp] || 0) + 1;
  packR[fp] = (packR[fp] || 0) + 1;
}

function parseC(comp) {
  const props = comp.props || {};
  const des = props.Designator || '';
  if (!/^C/.test(des)) return;
  const val = props.Value || '';
  const desc = props.Description || '';
  const fp = props.FootprintName || '';
  const volt = props['Voltage Rating'] || '';
  const dm = /容值[:：]\s*([0-9.]+)\s*([uUnNpPmM]?F?)/.exec(desc);
  let cv = val;
  if (dm) cv = dm[1] + dm[2].toLowerCase();
  const key = cv || '(none)';
  if (!C[key]) C[key] = { count: 0, packs: {}, volt: {}, descSample: desc.slice(0, 60) };
  C[key].count++;
  C[key].packs[fp] = (C[key].packs[fp] || 0) + 1;
  if (volt) { C[key].volt[volt] = (C[key].volt[volt] || 0) + 1; voltDist[volt] = (voltDist[volt] || 0) + 1; }
  packC[fp] = (packC[fp] || 0) + 1;
}

for (const [uid, comp] of Object.entries(j.components)) {
  const des = comp.props?.Designator || '';
  if (/^R/.test(des)) parseR(comp);
  else if (/^C/.test(des)) parseC(comp);
}

const sortByCount = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1].count - a[1].count));

const result = {
  resistorValue: sortByCount(R),
  capValue: sortByCount(C),
  resistorPack: Object.fromEntries(Object.entries(packR).sort((a, b) => b[1] - a[1])),
  capPack: Object.fromEntries(Object.entries(packC).sort((a, b) => b[1] - a[1])),
  capVoltage: Object.fromEntries(Object.entries(voltDist).sort((a, b) => b[1] - a[1])),
};
fs.writeFileSync(path.join(OUT, '_rc_detail.json'), JSON.stringify(result, null, 2), 'utf8');

console.log('=== 电阻阻值分布 (top 30) ===');
for (const [k, v] of Object.entries(result.resistorValue).slice(0, 30)) {
  console.log(`${k.padEnd(10)} x${String(v.count).padStart(3)}  pack=${JSON.stringify(v.packs)}`);
}
console.log('\n=== 电阻封装 ===');
console.log(JSON.stringify(result.resistorPack));
console.log('\n=== 电容容值分布 (top 25) ===');
for (const [k, v] of Object.entries(result.capValue).slice(0, 25)) {
  console.log(`${k.padEnd(10)} x${String(v.count).padStart(3)}  pack=${JSON.stringify(v.packs)} volt=${JSON.stringify(v.volt)}`);
}
console.log('\n=== 电容封装 ===');
console.log(JSON.stringify(result.capPack));
console.log('\n=== 电容耐压 ===');
console.log(JSON.stringify(result.capVoltage));
