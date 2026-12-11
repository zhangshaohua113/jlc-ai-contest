import fs from 'node:fs';
import path from 'node:path';
const OUT = path.resolve('D:/嘉立创比赛/eda-bridge/data');
const j = JSON.parse(fs.readFileSync(path.join(OUT, 'netlist.txt'), 'utf8'));

// 提取所有 U 器件（芯片），按型号去重，记录每颗的引脚网络
const byModel = {};   // model -> { count, packs, instances: [{des, nets:{pin:net}}] }
const byDes = {};     // 位号 -> 信息，用于后续精确查

for (const [uid, comp] of Object.entries(j.components)) {
  const props = comp.props || {};
  const des = props.Designator || '';
  if (!/^U/.test(des)) continue;
  const model = props['Manufacturer Part'] || props.DeviceName || props.Value || '(unknown)';
  const fp = props.FootprintName || '';
  const val = props.Value || '';
  const desc = props.Description || '';
  const nets = {};
  for (const [pn, p] of Object.entries(comp.pinInfoMap || {})) {
    nets[p.number || pn] = p.net || '';
  }
  if (!byModel[model]) byModel[model] = { model, count: 0, packs: {}, val, desc: desc.slice(0,80), instances: [] };
  byModel[model].count++;
  byModel[model].packs[fp] = (byModel[model].packs[fp] || 0) + 1;
  byModel[model].instances.push({ des, nets });
}

const sorted = Object.values(byModel).sort((a, b) => b.count - a.count);
fs.writeFileSync(path.join(OUT, '_chips.json'), JSON.stringify(sorted, null, 2), 'utf8');

console.log('芯片型号总数(去重):', sorted.length);
console.log('芯片实例总数:', sorted.reduce((s, c) => s + c.count, 0));
console.log('');
for (const c of sorted) {
  console.log(`\n### ${c.model}  x${c.count}  ${JSON.stringify(c.packs)}`);
  console.log('  描述:', c.desc);
  // 打印第一个实例的引脚网络（最多 20 引脚）
  const inst = c.instances[0];
  const pins = Object.entries(inst.nets).slice(0, 20);
  console.log('  引脚网络:', pins.map(([p, n]) => `${p}:${n}`).join('  '));
  if (Object.keys(inst.nets).length > 20) console.log('  ... 共', Object.keys(inst.nets).length, '引脚');
}
