import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('D:/嘉立创比赛/eda-bridge/data');
const pages = JSON.parse(fs.readFileSync(path.join(OUT, 'pages.json'), 'utf8'));

function gcd(a, b) { while (b) { [a, b] = [b, a % b]; } return a; }

function prefixOf(des) {
  const m = /^([A-Za-z]+)/.exec(des || '');
  return m ? m[1].toUpperCase() : '(none)';
}

const result = { pages: [], total: 0, prefixAll: {}, deviceTop: {}, rotation: {}, mirror: 0, alignment: {} };

for (let i = 0; i < pages.length; i++) {
  const f = path.join(OUT, `page_${String(i + 1).padStart(2, '0')}.json`);
  if (!fs.existsSync(f)) continue;
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  const comps = d.components;

  const parts = comps.filter((c) => c[1] === 'part');
  const prefix = {};
  const rot = {};
  let mirror = 0;
  const xs = [], ys = [];

  for (const c of parts) {
    const [des, , , x, y, r, m] = c;
    prefix[prefixOf(des)] = (prefix[prefixOf(des)] || 0) + 1;
    result.prefixAll[prefixOf(des)] = (result.prefixAll[prefixOf(des)] || 0) + 1;
    rot[r] = (rot[r] || 0) + 1;
    result.rotation[r] = (result.rotation[r] || 0) + 1;
    if (m) { mirror++; result.mirror++; }
    xs.push(x); ys.push(y);
    const dev = c[8] || '(unnamed)';
    result.deviceTop[dev] = (result.deviceTop[dev] || 0) + 1;
  }

  const uniqX = [...new Set(xs)].sort((a, b) => a - b);
  const uniqY = [...new Set(ys)].sort((a, b) => a - b);
  let gx = 0, gy = 0;
  for (let k = 1; k < uniqX.length; k++) gx = gcd(gx, Math.round(uniqX[k] - uniqX[k - 1]));
  for (let k = 1; k < uniqY.length; k++) gy = gcd(gy, Math.round(uniqY[k] - uniqY[k - 1]));

  const alignRate = (arr, step) => arr.length ? arr.filter((v) => v % step === 0).length / arr.length : 0;

  result.pages.push({
    index: i + 1,
    name: d.name,
    all: comps.length,
    parts: parts.length,
    nonPart: comps.length - parts.length,
    prefix,
    xRange: xs.length ? [Math.min(...xs), Math.max(...xs)] : null,
    yRange: ys.length ? [Math.min(...ys), Math.max(...ys)] : null,
    gcdX: gx,
    gcdY: gy,
    align10: +alignRate(xs, 10).toFixed(3),
    align5: +alignRate(xs, 5).toFixed(3),
  });
  result.total += comps.length;
}

result.deviceTop = Object.fromEntries(Object.entries(result.deviceTop).sort((a, b) => b[1] - a[1]).slice(0, 40));
result.prefixAll = Object.fromEntries(Object.entries(result.prefixAll).sort((a, b) => b[1] - a[1]));

fs.writeFileSync(path.join(OUT, '_stats.json'), JSON.stringify(result, null, 2), 'utf8');

console.log('total primitives:', result.total);
console.log('prefix:', JSON.stringify(result.prefixAll));
console.log('rotation:', JSON.stringify(result.rotation), 'mirror:', result.mirror);
console.log('--- per page ---');
for (const p of result.pages) {
  console.log(
    `${String(p.index).padStart(2)} ${p.name.padEnd(32)} all=${String(p.all).padStart(4)} part=${String(p.parts).padStart(4)} gcdX=${String(p.gcdX).padStart(3)} gcdY=${String(p.gcdY).padStart(3)} align10=${p.align10}`
  );
}
