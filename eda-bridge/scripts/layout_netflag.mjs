import fs from 'node:fs';
import path from 'node:path';
const OUT = path.resolve('D:/嘉立创比赛/eda-bridge/data');

// 统计所有页的 componentType 分布 + netflag 坐标特征
const typeCount = {};
const netflagRows = []; // {page, name, x, y, rot, net}
const netportRows = [];

for (let i = 1; i <= 42; i++) {
  const f = path.join(OUT, `page_${String(i).padStart(2, '0')}.json`);
  if (!fs.existsSync(f)) continue;
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const c of d.components) {
    const [des, ctype, name, x, y, rot, mirror] = c;
    typeCount[ctype] = (typeCount[ctype] || 0) + 1;
    if (ctype === 'netflag') netflagRows.push({ page: i, pname: d.name, name, x, y, rot });
    if (ctype === 'netport') netportRows.push({ page: i, pname: d.name, name, x, y, rot });
  }
}

console.log('=== componentType 分布 ===');
console.log(JSON.stringify(typeCount, null, 1));

console.log('\n=== netflag(电源/GND标志) 总数 ===', netflagRows.length);
// 按页聚合，看每页 netflag 的 x/y 对齐特征
const byPage = {};
for (const r of netflagRows) {
  if (!byPage[r.pname]) byPage[r.pname] = { xs: [], ys: [], rots: {}, names: {} };
  byPage[r.pname].xs.push(r.x);
  byPage[r.pname].ys.push(r.y);
  byPage[r.pname].rots[r.rot] = (byPage[r.pname].rots[r.rot] || 0) + 1;
  byPage[r.pname].names[r.name] = (byPage[r.pname].names[r.name] || 0) + 1;
}
// 打印几个密集页的 netflag 特征
for (const [p, v] of Object.entries(byPage)) {
  if (v.xs.length < 8) continue;
  const uniqX = new Set(v.xs);
  const uniqY = new Set(v.ys);
  console.log(`\n[${p}] netflag=${v.xs.length}  uniqX=${uniqX.size} uniqY=${uniqY.size} rot=${JSON.stringify(v.rots)}`);
  console.log('  x值:', [...uniqX].sort((a,b)=>a-b).join(','));
  console.log('  names:', JSON.stringify(v.names));
}
