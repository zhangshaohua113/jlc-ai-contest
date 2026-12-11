import fs from 'node:fs';
import path from 'node:path';

const BRIDGE = 'http://127.0.0.1:49620/execute';
const OUT = path.resolve('D:/嘉立创比赛/eda-bridge/data');

async function ex(code) {
  const r = await fetch(BRIDGE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  const j = await r.json();
  if (!j.success) throw new Error(j.error || 'bridge error');
  return j.result;
}

const pages = await ex(
  "const p=await eda.dmt_Schematic.getCurrentSchematicAllSchematicPagesInfo(); return p.map(x=>({uuid:x.uuid,name:x.name}));"
);

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'pages.json'), JSON.stringify(pages, null, 2), 'utf8');
console.error(`pages: ${pages.length}`);

const limit = process.argv[2] ? Number(process.argv[2]) : pages.length;
const rows = [];

for (let i = 0; i < Math.min(limit, pages.length); i++) {
  const pg = pages[i];
  const code =
    "const u='" + pg.uuid + "';" +
    "await eda.dmt_EditorControl.openDocument(u);" +
    "await new Promise(r=>setTimeout(r,900));" +
    "const cs=await eda.sch_PrimitiveComponent.getAll();" +
    "return cs.map(s=>[s.designator||'',s.componentType||'',s.name||'',s.x,s.y,s.rotation,s.mirror?1:0,s.subPartName||'',(s.component&&s.component.name)||'',(s.footprint&&s.footprint.uuid)||'',s.net||'',s.primitiveId||'']);";

  let comps = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      comps = await ex(code);
      break;
    } catch (e) {
      if (attempt === 2) console.error(`  [FAIL] page ${i} ${pg.name}: ${e.message}`);
      else await new Promise((r) => setTimeout(r, 800));
    }
  }

  const rec = {
    index: i + 1,
    uuid: pg.uuid,
    name: pg.name,
    count: comps.length,
    components: comps,
  };
  fs.writeFileSync(
    path.join(OUT, `page_${String(i + 1).padStart(2, '0')}.json`),
    JSON.stringify(rec),
    'utf8'
  );
  rows.push({ index: rec.index, uuid: pg.uuid, name: pg.name, count: rec.count });
  console.error(`[${i + 1}/${pages.length}] ${pg.name} -> ${comps.length}`);
}

fs.writeFileSync(path.join(OUT, '_summary.json'), JSON.stringify(rows, null, 2), 'utf8');
console.error('done');
