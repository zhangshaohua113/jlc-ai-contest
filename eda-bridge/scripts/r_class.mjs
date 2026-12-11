import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('D:/嘉立创比赛/eda-bridge/data');
const j = JSON.parse(fs.readFileSync(path.join(OUT, 'netlist.txt'), 'utf8'));

const isGnd = (n) => /^(A?GND|GND_?.*|.*_GND|PGND|DGND|AGND)$/i.test(n);
const isPower = (n) => /^(VCC|VDD|VDDA|VCCA|VBAT|VSYS|VBUS|VIN|AVDD|PVDD|DVDD|[0-9]V[0-9]|VREF)/i.test(n);
const isLed = (n) => /LED/i.test(n);

const R = []; // {des, val, pack, nets[]}
for (const [uid, comp] of Object.entries(j.components)) {
  const props = comp.props || {};
  const des = props.Designator || '';
  if (!/^R/.test(des)) continue;
  const val = props.Value || props['Manufacturer Part'] || '';
  const desc = props.Description || '';
  const dm = /阻值[:：]\s*([0-9.]+)\s*([KkMmR]?)/.exec(desc);
  const v = dm ? dm[1] + dm[2].toUpperCase() : val;
  const nets = Object.values(comp.pinInfoMap || {}).map((p) => p.net || '').filter(Boolean);
  R.push({ des, val: v, pack: props.FootprintName || '', nets: [...new Set(nets)] });
}

const cls = { pullUp: [], pullDown: [], series: [], led: [], powerPath: [], other: [], term: [] };
for (const r of R) {
  const g = r.nets.filter(isGnd).length;
  const p = r.nets.filter(isPower).length;
  const l = r.nets.filter(isLed).length;
  const all = r.nets.length;
  // 端接电阻：低阻值 22/33/49.9 且两端非电源地
  const low = /^(22|33|49\.9|100|120)$/.test(r.val);
  if (l > 0) cls.led.push(r);
  else if (g > 0 && p > 0) cls.powerPath.push(r);   // 电源与地之间（分压/采样/负载）
  else if (g > 0 && !p) cls.pullDown.push(r);
  else if (p > 0 && !g) cls.pullUp.push(r);
  else if (low) cls.term.push(r);                    // 串联端接
  else cls.series.push(r);
}

function summarize(list) {
  const m = {};
  for (const r of list) {
    const k = r.val;
    if (!m[k]) m[k] = { count: 0, packs: {} };
    m[k].count++;
    m[k].packs[r.pack] = (m[k].packs[r.pack] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1].count - a[1].count));
}

const out = {
  total: R.length,
  pullUp: { count: cls.pullUp.length, values: summarize(cls.pullUp) },
  pullDown: { count: cls.pullDown.length, values: summarize(cls.pullDown) },
  term: { count: cls.term.length, values: summarize(cls.term) },
  led: { count: cls.led.length, values: summarize(cls.led) },
  powerPath: { count: cls.powerPath.length, values: summarize(cls.powerPath) },
  series: { count: cls.series.length, values: summarize(cls.series) },
};
fs.writeFileSync(path.join(OUT, '_r_class.json'), JSON.stringify(out, null, 2), 'utf8');

for (const [k, v] of Object.entries(out)) {
  if (typeof v === 'number') continue;
  console.log(`\n=== ${k} (${v.count}) ===`);
  for (const [val, info] of Object.entries(v.values)) {
    console.log(`  ${val.padEnd(8)} x${String(info.count).padStart(3)}  ${JSON.stringify(info.packs)}`);
  }
}
