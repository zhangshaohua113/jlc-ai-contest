import fs from 'node:fs';
import path from 'node:path';

const OUT = 'D:/嘉立创比赛/eda-bridge/data';
const tally = { netflag: {}, netport: {} };
const gndSamples = [];
let totalFlags = 0;

for (let i = 1; i <= 42; i++) {
  const f = path.join(OUT, `page_${String(i).padStart(2, '0')}.json`);
  if (!fs.existsSync(f)) continue;
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const c of d.components) {
    const ctype = c[1];
    const name = String(c[2] || '');
    const rot = c[5];
    const mirror = c[6];
    if (ctype === 'netflag') {
      totalFlags++;
      const kind = /GND/i.test(name) ? 'GND' : (/^(VCC|VDD|5V|3V3|12V|VBAT|VSYS)/i.test(name) ? 'POWER' : 'OTHER:' + name);
      if (!tally.netflag[kind]) tally.netflag[kind] = {};
      const key = `rot=${rot},mirror=${mirror}`;
      tally.netflag[kind][key] = (tally.netflag[kind][key] || 0) + 1;
      if (kind === 'GND' && gndSamples.length < 8) gndSamples.push({ page: d.name, name, x: c[3], y: c[4], rot, mirror });
    }
  }
}

console.log('=== RK3588 参考工程 netflag 朝向统计（全 42 页）===');
console.log('netflag 总数:', totalFlags);
console.log(JSON.stringify(tally.netflag, null, 2));
console.log('\nGND 样本:');
for (const s of gndSamples) console.log(JSON.stringify(s));
