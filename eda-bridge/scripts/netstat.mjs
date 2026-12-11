import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('D:/嘉立创比赛/eda-bridge/data');
const j = JSON.parse(fs.readFileSync(path.join(OUT, 'netlist.txt'), 'utf8'));

const netPins = {};
const devCount = {};
let pinTotal = 0;

for (const [uid, comp] of Object.entries(j.components)) {
  const des = comp.props?.Designator || '';
  const prefix = (/^[A-Za-z]+/.exec(des) || [''])[0].toUpperCase();
  if (prefix) devCount[prefix] = (devCount[prefix] || 0) + 1;
  for (const p of Object.values(comp.pinInfoMap || {})) {
    const n = p.net || '';
    pinTotal++;
    if (!n) continue;
    if (!netPins[n]) netPins[n] = { pins: 0, devs: new Set() };
    netPins[n].pins++;
    if (des) netPins[n].devs.add(des);
  }
}

const nets = Object.entries(netPins)
  .map(([n, v]) => ({ net: n, pins: v.pins, devs: v.devs.size }))
  .sort((a, b) => b.pins - a.pins);

const cls = { gnd: [], power: [], diff: [], ctrl: [], local: [], other: [] };
const isGnd = (n) => /^(A?GND|GND_?.*|.*_GND|PGND|DGND)$/i.test(n);
const isPower = (n) => /^(VCC|VDD|VDDA|VCCA|VBAT|VSYS|VBUS|VIN|[0-9]V[0-9]|VREF|AVDD|PVDD|DVDD)/i.test(n);
const isDiff = (n) => /(_P$|_N$|_DP$|_DM$|TX[0-9]?P|TX[0-9]?N|RX[0-9]?P|RX[0-9]?N|D[PN]$)/i.test(n);

for (const n of nets) {
  if (isGnd(n.net)) cls.gnd.push(n);
  else if (isPower(n.net)) cls.power.push(n);
  else if (isDiff(n.net)) cls.diff.push(n);
  else if (/^(PMIC|PWR|RESET|RST|INT|EN|CS|CLK|SDA|SCL|GPIO|KEY|LED|BOOT|DEBUG|JTAG|SWD)/i.test(n.net)) cls.ctrl.push(n);
  else if (/^\$/.test(n.net)) cls.local.push(n);
  else cls.other.push(n);
}

const out = {
  totalPins: pinTotal,
  netCount: nets.length,
  autoNetCount: cls.local.length,
  namedNetCount: nets.length - cls.local.length,
  devByPrefix: devCount,
  classSummary: Object.fromEntries(Object.entries(cls).map(([k, v]) => [k, v.length])),
  topNets: nets.slice(0, 30),
  powerNets: cls.power.map((n) => n.net),
  diffNets: cls.diff.map((n) => n.net),
  ctrlNets: cls.ctrl.map((n) => n.net).slice(0, 120),
};

fs.writeFileSync(path.join(OUT, '_netstat.json'), JSON.stringify(out, null, 2), 'utf8');
console.log('pins', pinTotal, 'nets', nets.length, 'auto', cls.local.length);
console.log('class', JSON.stringify(out.classSummary));
console.log('power', cls.power.length, JSON.stringify(cls.power.map((n) => n.net).slice(0, 40)));
console.log('diff', cls.diff.length);
console.log('top', JSON.stringify(nets.slice(0, 12)));
