#!/usr/bin/env node
// 强制卡点清单 CLI 离线测试 —— 不依赖 EDA / 网络，纯本地
// 用法：node schemas/test_gates.mjs
// 退出码：0=全过，1=有失败

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'gates.mjs');
const CARD = join(HERE, 'examples', '555-breath-led.requirement-card.json');
const BOM = join(HERE, 'examples', '555-breath-led.bom.json');
const TMP = mkdtempSync(join(tmpdir(), 'gates-'));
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
function tmpCard(obj) {
  const p = join(TMP, `card-${++tmpSeq}.json`);
  writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
  return p;
}
function tmpBom(obj) {
  const p = join(TMP, `bom-${++tmpSeq}.json`);
  writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
  return p;
}
const baseCard = JSON.parse(readFileSync(CARD, 'utf8'));
const baseBom = JSON.parse(readFileSync(BOM, 'utf8'));
const allTrue = (g) => g.power_tree_ok === true && g.levels_ok === true && g.package_ok === true && g.outline_ok === true;

// ---- 555 样例需求卡正向 ----
console.log('555 样例需求卡 · 正向');
let r = JSON.parse(run([CARD]));
check('exit 0 / ok=true', r.ok === true);
check('四项 gates 全 true', allTrue(r.gates), JSON.stringify(r.gates));
check('无 error issue', r.issues.filter((i) => i.level === 'error').length === 0, JSON.stringify(r.issues));
check('blockers 为空', Array.isArray(r.blockers) && r.blockers.length === 0, JSON.stringify(r.blockers));
check('card 字段回显输入路径', r.card === CARD);

// ---- 555 样例需求卡 + 样例 BOM ----
console.log('555 样例需求卡 + 样例 BOM');
r = JSON.parse(run([CARD, '--bom', BOM]));
check('exit 0 / ok=true', r.ok === true);
check('package_ok=true（封装不低于 0603 且全部可手焊）', r.gates.package_ok === true, JSON.stringify(r.gates));

// ---- 反向：电源树 ----
console.log('反向 · 电源树');
let c = clone(baseCard);
c.power_tree.rails = [];
r = JSON.parse(run([tmpCard(c)], 1));
check('rails 为空 → exit 1 + power_tree_ok=false', r.ok === false && r.gates.power_tree_ok === false, JSON.stringify(r.gates));
check('rails 为空 → blocker 指明 power_tree_ok 与 rails',
  r.blockers.some((b) => b.includes('power_tree_ok') && b.includes('rails')), JSON.stringify(r.blockers));
check('仅电源树失败，其余三项 true', r.gates.levels_ok && r.gates.package_ok && r.gates.outline_ok);

c = clone(baseCard);
delete c.power_tree.rails[0].source;
r = JSON.parse(run([tmpCard(c)], 1));
check('rail 缺 source → exit 1 + power_tree_ok=false', r.ok === false && r.gates.power_tree_ok === false);
check('rail 缺 source → blocker 指明 VBUS 与 source',
  r.blockers.some((b) => b.includes('VBUS') && b.includes('source')), JSON.stringify(r.blockers));

c = clone(baseCard);
c.power_tree.rails[0].topology = 'flyback';
r = JSON.parse(run([tmpCard(c)], 1));
check('topology 非枚举 → exit 1 + power_tree_ok=false', r.ok === false && r.gates.power_tree_ok === false);
check('topology 非枚举 → blocker 指明 topology',
  r.blockers.some((b) => b.includes('topology') && b.includes('flyback')), JSON.stringify(r.blockers));

// ---- 反向：接口电平 ----
console.log('反向 · 接口电平');
c = clone(baseCard);
c.interface_levels.interfaces[0].level_shift_required = true;
delete c.interface_levels.interfaces[0].shift_device;
r = JSON.parse(run([tmpCard(c)], 1));
check('level_shift_required 无 shift_device → exit 1 + levels_ok=false', r.ok === false && r.gates.levels_ok === false, JSON.stringify(r.gates));
check('缺 shift_device → blocker 指明接口与 shift_device',
  r.blockers.some((b) => b.includes('levels_ok') && b.includes('555 控制环') && b.includes('shift_device')), JSON.stringify(r.blockers));

c = clone(baseCard);
c.interface_levels.interfaces = [];
r = JSON.parse(run([tmpCard(c)], 1));
check('interfaces 为空 → exit 1 + levels_ok=false', r.ok === false && r.gates.levels_ok === false);
check('interfaces 为空 → blocker 指明 interfaces',
  r.blockers.some((b) => b.includes('levels_ok') && b.includes('interfaces')), JSON.stringify(r.blockers));

// ---- 反向：封装下限 ----
console.log('反向 · 封装下限与可手焊');
c = clone(baseCard);
delete c.process_capability.source;
r = JSON.parse(run([tmpCard(c)], 1));
check('min_package 缺 source → exit 1 + package_ok=false', r.ok === false && r.gates.package_ok === false, JSON.stringify(r.gates));
check('min_package 缺 source → blocker 指明 process_capability 与 source',
  r.blockers.some((b) => b.includes('package_ok') && b.includes('process_capability') && b.includes('source')), JSON.stringify(r.blockers));

let b = clone(baseBom);
b.line_items.find((x) => x.designators.includes('C2')).package = '0402';
r = JSON.parse(run([CARD, '--bom', tmpBom(b)], 1));
check('--bom 封装 0402 低于 0603 → exit 1 + package_ok=false', r.ok === false && r.gates.package_ok === false, JSON.stringify(r.gates));
check('封装越界 → blocker 指明 C2/0402/0603',
  r.blockers.some((x) => x.includes('package_ok') && x.includes('C2') && x.includes('0402') && x.includes('0603')), JSON.stringify(r.blockers));
check('--bom 封装越界不影响其余三项', r.gates.power_tree_ok && r.gates.levels_ok && r.gates.outline_ok);

b = clone(baseBom);
b.line_items.find((x) => x.designators.includes('U1')).hand_solderable = false;
r = JSON.parse(run([CARD, '--bom', tmpBom(b)], 1));
check('--bom 不可手焊 → exit 1 + package_ok=false', r.ok === false && r.gates.package_ok === false, JSON.stringify(r.gates));
check('不可手焊 → blocker 指明 U1 与手焊',
  r.blockers.some((x) => x.includes('package_ok') && x.includes('U1') && x.includes('手焊')), JSON.stringify(r.blockers));

// ---- 反向：板框 ----
console.log('反向 · 板框');
c = clone(baseCard);
c.board_outline.resolution = { status: 'pending_layout' };
r = JSON.parse(run([tmpCard(c)], 1));
check('resolution=pending_layout → exit 1 + outline_ok=false', r.ok === false && r.gates.outline_ok === false, JSON.stringify(r.gates));
check('pending_layout → blocker 指明 outline_ok 与 pending_layout',
  r.blockers.some((x) => x.includes('outline_ok') && x.includes('pending_layout')), JSON.stringify(r.blockers));

c = clone(baseCard);
c.board_outline.source = 'none';
delete c.forced_gates;
r = JSON.parse(run([tmpCard(c)], 1));
check('source=none 且无 forced_gates → outline_ok=false', r.ok === false && r.gates.outline_ok === false);

// ---- --update 回写 ----
console.log('--update 回写 forced_gates');
const upd = tmpCard(baseCard);
r = JSON.parse(run([upd, '--update']));
const written = JSON.parse(readFileSync(upd, 'utf8'));
check('forced_gates 四项全 true',
  written.forced_gates && written.forced_gates.power_tree_ok === true && written.forced_gates.levels_ok === true &&
  written.forced_gates.package_ok === true && written.forced_gates.outline_ok === true, JSON.stringify(written.forced_gates));
check('passed_at 为 YYYY-MM-DD 日期', /^\d{4}-\d{2}-\d{2}$/.test(written.forced_gates.passed_at), JSON.stringify(written.forced_gates));
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
check('passed_at 等于当天日期', written.forced_gates.passed_at === todayStr, `${written.forced_gates.passed_at} ≠ ${todayStr}`);
check('回写保留需求卡其余字段', written.project && written.power_tree.rails.length === 2 && written.interface_levels.interfaces.length === 1);
check('输出含 updated 路径', r.updated === upd && r.ok === true);

// ---- 参数/文件错误 ----
console.log('参数防线');
run([], 2);
check('缺参数 → exit 2', true);
run([join(TMP, '不存在.json')], 2);
check('需求卡不存在 → exit 2', true);
writeFileSync(join(TMP, 'bad.json'), '{ not json', 'utf8');
run([join(TMP, 'bad.json')], 2);
check('JSON 损坏 → exit 2', true);
run([CARD, '--bom', join(TMP, '不存在bom.json')], 2);
check('BOM 不存在 → exit 2', true);
run([CARD, '--bom'], 2);
check('--bom 缺值 → exit 2', true);

console.log(`\n结果：${pass} 过 / ${fail} 挂`);
process.exit(fail ? 1 : 0);
