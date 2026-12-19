#!/usr/bin/env node
// BOM 表 schema + 校验 CLI 离线测试 —— 不依赖 EDA / 网络，纯本地
// 用法：node schemas/test_bom.mjs
// 退出码：0=全过，1=有失败

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'bom_check.mjs');
const BOM = join(HERE, 'examples', '555-breath-led.bom.json');
const CARD = join(HERE, 'examples', '555-breath-led.requirement-card.json');
const TMP = mkdtempSync(join(tmpdir(), 'bom-'));
let pass = 0, fail = 0;

function run(args, expectCode = 0) {
  let code = 0, out = '';
  try {
    out = execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    code = e.status ?? 1;
    out = e.stdout || '';
  }
  if (code !== expectCode) throw new Error(`退出码 ${code}（期望 ${expectCode}）：${args.join(' ')}\n${out}`);
  return out;
}
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${detail}`); }
}
function clone(obj) { return JSON.parse(JSON.stringify(obj)); }
let tmpSeq = 0;
function tmpBom(obj) {
  const p = join(TMP, `bom-${++tmpSeq}.json`);
  writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
  return p;
}
function tmpCard(obj) {
  const p = join(TMP, `card-${++tmpSeq}.json`);
  writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
  return p;
}
const baseBom = JSON.parse(readFileSync(BOM, 'utf8'));
const baseCard = JSON.parse(readFileSync(CARD, 'utf8'));

// ---- schema 自检 ----
console.log('schema 自检');
const schema = JSON.parse(readFileSync(join(HERE, 'bom.schema.json'), 'utf8'));
check('顶层必备段含 schema_version/project/currency/line_items',
  ['schema_version', 'project', 'currency', 'line_items'].every((k) => schema.required.includes(k)));
const itemReq = schema.properties.line_items.items.required;
check('行必备字段含替代料 alternates', itemReq.includes('alternates'));
check('行必备字段含封装 package/footprint', itemReq.includes('package') && itemReq.includes('footprint'));
check('行必备字段含可手焊 hand_solderable', itemReq.includes('hand_solderable'));
check('行必备字段含单价区间 unit_price_range', itemReq.includes('unit_price_range'));
check('单价区间含起订量 moq 字段', !!schema.properties.line_items.items.properties.unit_price_range.properties.moq);
check('替代料含 source 强制出处', schema.properties.line_items.items.properties.alternates.items.required.includes('source'));
check('$defs.source 存在', !!schema.$defs && !!schema.$defs.source);

// ---- 样例 BOM 正向 ----
console.log('样例 BOM · 555 呼吸灯板');
let r = JSON.parse(run([BOM]));
check('exit 0 / ok=true', r.ok === true);
check('12 行 / 14 器件', r.summary.line_items === 12 && r.summary.components === 14, JSON.stringify(r.summary));
check('成本区间 2.58~6.92 CNY', r.summary.estimated_cost.min === 2.58 && r.summary.estimated_cost.max === 6.92, JSON.stringify(r.summary.estimated_cost));
check('无 error', r.issues.every((i) => i.level !== 'error'), JSON.stringify(r.issues));
check('两条 IC 无替代料 warn', r.issues.filter((i) => i.rule === 'IC_NO_ALTERNATE').length === 2);

// ---- 样例 BOM + 需求卡交叉校验 ----
console.log('样例 BOM + 需求卡');
r = JSON.parse(run([BOM, '--card', CARD]));
check('exit 0 / ok=true', r.ok === true);
check('cost_ok / package_ok / hand_solder_ok 全过',
  r.card_checks.cost_ok === true && r.card_checks.package_ok === true && r.card_checks.hand_solder_ok === true,
  JSON.stringify(r.card_checks));

// ---- 替代料正向：IC 带替代料后 warn 消失 ----
console.log('替代料 · 正向');
let b = clone(baseBom);
const u1 = b.line_items.find((x) => x.designators.includes('U1'));
u1.alternates = [{ supplier_part: 'C999999', manufacturer_part: 'NE555DR', footprint: 'SOP-8_L5.0-W4.0-P1.27-LS6.0-BL', package: 'SOP-8', hand_solderable: true, note: '同规格替代（示例）', source: '测试夹具' }];
r = JSON.parse(run([tmpBom(b)]));
check('U1 带替代料不再报 IC_NO_ALTERNATE', r.issues.filter((i) => i.rule === 'IC_NO_ALTERNATE' && i.detail.includes('U1')).length === 0);

// ---- 结构类反向 ----
console.log('反向 · 结构');
b = clone(baseBom);
delete b.line_items[0].source;
r = JSON.parse(run([tmpBom(b)], 1));
check('缺 source → SCHEMA error', r.ok === false && r.issues.some((i) => i.rule === 'SCHEMA' && i.detail.includes('source')));

b = clone(baseBom);
b.line_items[0].hack_field = 1;
r = JSON.parse(run([tmpBom(b)], 1));
check('多余字段 → SCHEMA error', r.issues.some((i) => i.rule === 'SCHEMA' && i.detail.includes('hack_field')));

b = clone(baseBom);
b.line_items[0].supplier_part = '12345';
r = JSON.parse(run([tmpBom(b)], 1));
check('料号非 C 编号 → SCHEMA error', r.issues.some((i) => i.rule === 'SCHEMA' && i.detail.includes('supplier_part')));

b = clone(baseBom);
b.line_items[0].alternates = [{ manufacturer_part: 'X' }];
r = JSON.parse(run([tmpBom(b)], 1));
check('替代料缺 supplier_part/source → SCHEMA error', r.issues.some((i) => i.rule === 'SCHEMA' && i.detail.includes('alternates')));

b = clone(baseBom);
b.line_items[0].hand_solderable = 'yes';
r = JSON.parse(run([tmpBom(b)], 1));
check('hand_solderable 非布尔 → SCHEMA error', r.issues.some((i) => i.rule === 'SCHEMA'));

// ---- 语义类反向 ----
console.log('反向 · 语义');
b = clone(baseBom);
b.line_items.find((x) => x.designators.includes('R4')).qty = 2;
r = JSON.parse(run([tmpBom(b)], 1));
check('qty 与位号数不一致 → QTY_MISMATCH', r.issues.some((i) => i.rule === 'QTY_MISMATCH'));

b = clone(baseBom);
b.line_items.find((x) => x.designators.includes('C2')).designators.push('R1');
b.line_items.find((x) => x.designators.includes('C2')).qty = 2;
r = JSON.parse(run([tmpBom(b)], 1));
check('位号重复 → DUPLICATE_DESIGNATOR', r.issues.some((i) => i.rule === 'DUPLICATE_DESIGNATOR' && i.detail.includes('R1')));

b = clone(baseBom);
b.line_items[0].unit_price_range.min = 0.9;
b.line_items[0].unit_price_range.max = 0.1;
r = JSON.parse(run([tmpBom(b)], 1));
check('min>max → PRICE_RANGE_INVALID', r.issues.some((i) => i.rule === 'PRICE_RANGE_INVALID'));

// ---- 需求卡交叉反向 ----
console.log('反向 · 需求卡交叉');
b = clone(baseBom);
b.line_items.find((x) => x.designators.includes('C2')).package = '0402';
r = JSON.parse(run([tmpBom(b), '--card', CARD], 1));
check('封装低于工艺下限 0402<0603 → PACKAGE_BELOW_FLOOR', r.issues.some((i) => i.rule === 'PACKAGE_BELOW_FLOOR'));

b = clone(baseBom);
b.line_items.find((x) => x.designators.includes('U1')).hand_solderable = false;
r = JSON.parse(run([tmpBom(b), '--card', CARD], 1));
check('要求可手焊但 U1=false → HAND_SOLDER_REQUIRED', r.issues.some((i) => i.rule === 'HAND_SOLDER_REQUIRED'));

let c = clone(baseCard);
c.target_cost.bom_ceiling = 1;
r = JSON.parse(run([BOM, '--card', tmpCard(c)], 1));
check('成本下限 2.58>1 → COST_OVER_CEILING', r.issues.some((i) => i.rule === 'COST_OVER_CEILING'));

c = clone(baseCard);
c.target_cost.bom_ceiling = 4;
r = JSON.parse(run([BOM, '--card', tmpCard(c)]));
check('上限 6.92>4 但下限 2.58<=4 → 仅 COST_MAY_EXCEED warn', r.ok === true && r.issues.some((i) => i.rule === 'COST_MAY_EXCEED'));

b = clone(baseBom);
b.currency = 'USD';
r = JSON.parse(run([tmpBom(b), '--card', CARD], 1));
check('币种不一致 → CURRENCY_MISMATCH', r.issues.some((i) => i.rule === 'CURRENCY_MISMATCH'));

// ---- --update 回写 ----
console.log('--update 回写 totals + gates');
const upd = tmpBom(baseBom);
r = JSON.parse(run([upd, '--card', CARD, '--update']));
const written = JSON.parse(readFileSync(upd, 'utf8'));
check('totals 回写 12 行 / 14 器件', written.totals.line_count === 12 && written.totals.component_count === 14);
check('totals 成本区间回写', written.totals.estimated_cost.min === 2.58 && written.totals.estimated_cost.max === 6.92);
check('gates 四项全 true', written.gates.schema_ok && written.gates.cost_ok && written.gates.package_ok && written.gates.hand_solder_ok);
check('checked_at 为日期', /^\d{4}-\d{2}-\d{2}$/.test(written.gates.checked_at));

// ---- 参数/文件错误 ----
console.log('参数防线');
run([], 2);
check('缺参数 → exit 2', true);
run([join(TMP, '不存在.json')], 2);
check('文件不存在 → exit 2', true);
writeFileSync(join(TMP, 'bad.json'), '{ not json', 'utf8');
run([join(TMP, 'bad.json')], 2);
check('JSON 损坏 → exit 2', true);

console.log(`\n结果：${pass} 过 / ${fail} 挂`);
process.exit(fail ? 1 : 0);
