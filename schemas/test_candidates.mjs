#!/usr/bin/env node
// 方案候选 schema + 样例离线测试 —— 不依赖 EDA / 网络，纯本地
// 用法：node schemas/test_candidates.mjs
// 退出码：0=全过，1=有失败

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = join(HERE, 'solution-candidates.schema.json');
const SAMPLE_PATH = join(HERE, 'examples', '555-breath-led.solution-candidates.json');
let pass = 0, fail = 0;

function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${detail}`); }
}
function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

// ---------- 极简 JSON Schema(draft-07 子集) 校验器：无第三方依赖 ----------
function typeMatches(want, data) {
  if (want === 'number') return typeof data === 'number' && Number.isFinite(data);
  if (want === 'integer') return typeof data === 'number' && Number.isInteger(data);
  if (want === 'array') return Array.isArray(data);
  if (want === 'object') return data !== null && typeof data === 'object' && !Array.isArray(data);
  return typeof data === want;
}
function resolveRef(root, ref) {
  return ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k], root);
}
function validateNode(node, data, root, path, errs) {
  if (node.$ref) return validateNode(resolveRef(root, node.$ref), data, root, path, errs);
  if (node.const !== undefined && data !== node.const) {
    errs.push(`${path}: 必须等于 ${JSON.stringify(node.const)}`);
  }
  if (node.enum && !node.enum.includes(data)) {
    errs.push(`${path}: 取值 ${JSON.stringify(data)} 不在枚举 ${JSON.stringify(node.enum)} 内`);
  }
  if (node.type && !typeMatches(node.type, data)) {
    errs.push(`${path}: 类型应为 ${node.type}`);
    return;
  }
  if (typeof data === 'string') {
    if (node.minLength !== undefined && data.length < node.minLength) errs.push(`${path}: 长度不能小于 ${node.minLength}`);
    if (node.pattern && !new RegExp(node.pattern).test(data)) errs.push(`${path}: 不匹配 ${node.pattern}`);
  }
  if (typeof data === 'number') {
    if (node.minimum !== undefined && data < node.minimum) errs.push(`${path}: 应 >= ${node.minimum}`);
    if (node.exclusiveMinimum !== undefined && data <= node.exclusiveMinimum) errs.push(`${path}: 应 > ${node.exclusiveMinimum}`);
    if (node.maximum !== undefined && data > node.maximum) errs.push(`${path}: 应 <= ${node.maximum}`);
  }
  if (Array.isArray(data)) {
    if (node.minItems !== undefined && data.length < node.minItems) errs.push(`${path}: 至少 ${node.minItems} 项`);
    if (node.uniqueItems && new Set(data.map((x) => JSON.stringify(x))).size !== data.length) errs.push(`${path}: 存在重复项`);
    if (node.items) data.forEach((it, i) => validateNode(node.items, it, root, `${path}[${i}]`, errs));
  }
  if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
    for (const req of node.required || []) {
      if (!(req in data)) errs.push(`${path}: 缺少必填字段 ${req}`);
    }
    for (const [k, v] of Object.entries(data)) {
      if (node.properties && node.properties[k]) validateNode(node.properties[k], v, root, `${path}.${k}`, errs);
      else if (node.additionalProperties === false) errs.push(`${path}: 不允许的字段 ${k}`);
      else if (node.additionalProperties && typeof node.additionalProperties === 'object') {
        validateNode(node.additionalProperties, v, root, `${path}.${k}`, errs);
      }
    }
  }
}
function validate(doc) {
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));
  const errs = [];
  validateNode(schema, doc, schema, '$', errs);
  return errs;
}

// ---------- 语义校验：area 覆盖、选中状态、候选引用、id 唯一 ----------
function semanticErrors(doc) {
  const errs = [];
  const cands = Array.isArray(doc.candidates) ? doc.candidates : [];
  const sels = Array.isArray(doc.selection) ? doc.selection : [];
  const byId = new Map();
  for (const c of cands) {
    if (!c || typeof c.id !== 'string') continue;
    if (byId.has(c.id)) errs.push(`候选 id 重复：${c.id}`);
    else byId.set(c.id, c);
  }
  const selByArea = new Map();
  for (const s of sels) {
    if (!s || typeof s.area !== 'string') continue;
    if (selByArea.has(s.area)) errs.push(`area ${s.area} 存在多条 selection 结论`);
    else selByArea.set(s.area, s);
    const target = byId.get(s.selected_id);
    if (!target) errs.push(`selection.area=${s.area} 引用了不存在的候选 id：${s.selected_id}`);
    else if (target.area !== s.area) errs.push(`selection.area=${s.area} 选中的候选 ${s.selected_id} 属于 area=${target.area}`);
  }
  const areas = [...new Set(cands.map((c) => c && c.area).filter(Boolean))];
  for (const area of areas) {
    const sel = selByArea.get(area);
    if (!sel) { errs.push(`area ${area} 缺少 selection 结论`); continue; }
    const inArea = cands.filter((c) => c && c.area === area);
    const selected = inArea.find((c) => c.id === sel.selected_id);
    if (!selected) { errs.push(`area ${area} 的 selection.selected_id=${sel.selected_id} 不在该 area 的候选中`); continue; }
    if (selected.status !== 'selected') errs.push(`area ${area} 选中的候选 ${selected.id} status 应为 selected，实际 ${selected.status}`);
    for (const c of inArea) {
      if (c.id === selected.id) continue;
      if (c.status !== 'rejected' && c.status !== 'candidate') {
        errs.push(`area ${area} 未选中的候选 ${c.id} status 应为 rejected 或 candidate，实际 ${c.status}`);
      }
    }
  }
  return errs;
}

// ---------- schema 自检 ----------
console.log('schema 自检');
const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));
check('draft-07 声明', schema.$schema === 'http://json-schema.org/draft-07/schema#');
check('schema_version const 1', schema.properties.schema_version.const === 1);
check('顶层必备段含 schema_version/project/candidates/selection',
  ['schema_version', 'project', 'candidates', 'selection'].every((k) => schema.required.includes(k)));
check('顶层 additionalProperties=false', schema.additionalProperties === false);
const candSchema = schema.properties.candidates.items;
check('候选必备字段含 id/area/title/summary/pros/cons/estimated_cost/key_parts/status/source',
  ['id', 'area', 'title', 'summary', 'pros', 'cons', 'estimated_cost', 'key_parts', 'status', 'source']
    .every((k) => candSchema.required.includes(k)));
check('候选 additionalProperties=false', candSchema.additionalProperties === false);
check('estimated_cost 必备含 min/max/currency/source',
  ['min', 'max', 'currency', 'source'].every((k) => candSchema.properties.estimated_cost.required.includes(k)));
check('key_parts 必备含 supplier_part/value/source',
  ['supplier_part', 'value', 'source'].every((k) => candSchema.properties.key_parts.items.required.includes(k)));
check('key_parts 料号为立创 C 编号模式', candSchema.properties.key_parts.items.properties.supplier_part.pattern === '^C\\d+$');
check('status 枚举为 candidate/selected/rejected',
  JSON.stringify(candSchema.properties.status.enum) === JSON.stringify(['candidate', 'selected', 'rejected']));
const selSchema = schema.properties.selection.items;
check('selection 必备含 area/selected_id/reason/source',
  ['area', 'selected_id', 'reason', 'source'].every((k) => selSchema.required.includes(k)));
check('$defs.source 存在且 minLength=1', !!schema.$defs && !!schema.$defs.source && schema.$defs.source.minLength === 1);

// ---------- 样例正向 ----------
console.log('样例方案候选 · 555 呼吸灯板');
const sample = JSON.parse(readFileSync(SAMPLE_PATH, 'utf8'));
const schemaErrs = validate(sample);
check('样例通过 schema 校验', schemaErrs.length === 0, JSON.stringify(schemaErrs));
const semErrs = semanticErrors(sample);
check('样例通过语义校验（area 覆盖/选中状态/引用/id 唯一）', semErrs.length === 0, JSON.stringify(semErrs));
const areas = [...new Set(sample.candidates.map((c) => c.area))];
check('至少 3 个 area（供电/定时/指示）', areas.length >= 3, JSON.stringify(areas));
check('每个 area 至少 2 个候选', areas.every((a) => sample.candidates.filter((c) => c.area === a).length >= 2));
check('每个 area 都有 selection 结论', areas.every((a) => sample.selection.some((s) => s.area === a)));
for (const a of areas) {
  const sel = sample.selection.find((s) => s.area === a);
  const chosen = sample.candidates.find((c) => c.id === sel.selected_id);
  const others = sample.candidates.filter((c) => c.area === a && c.id !== sel.selected_id);
  check(`area ${a} 选中候选 status=selected，其余为 rejected/candidate`,
    chosen && chosen.status === 'selected' && others.every((c) => c.status === 'rejected' || c.status === 'candidate'),
    JSON.stringify(others.map((c) => [c.id, c.status])));
}
check('每个候选 estimated_cost.source 注明待对接立创商城接口核实',
  sample.candidates.every((c) => c.estimated_cost.source.includes('待对接立创商城接口核实')));
const sampleParts = sample.candidates.flatMap((c) => c.key_parts.map((p) => p.supplier_part));
const actualParts = ['C9900002169', 'C504549', 'C15850', 'C14663', 'C21190', 'C25804', 'C25803', 'C23186', 'C9900008394', 'C9900095162', 'C9900005326', 'C22465'];
check('样例包含全部实际选型料号（TP4056/NE555/阻容/连接器/LED/开关）',
  actualParts.every((p) => sampleParts.includes(p)),
  JSON.stringify(actualParts.filter((p) => !sampleParts.includes(p))));

// ---------- 反向 ----------
console.log('反向 · 缺 source');
let doc = clone(sample);
delete doc.candidates[0].source;
let errs = validate(doc);
check('候选缺 source → schema error', errs.some((e) => e.includes('source')), JSON.stringify(errs));

doc = clone(sample);
delete doc.candidates[0].estimated_cost.source;
errs = validate(doc);
check('estimated_cost 缺 source → schema error', errs.some((e) => e.includes('estimated_cost') && e.includes('source')), JSON.stringify(errs));

doc = clone(sample);
delete doc.candidates[0].key_parts[0].source;
errs = validate(doc);
check('key_parts 缺 source → schema error', errs.some((e) => e.includes('key_parts') && e.includes('source')), JSON.stringify(errs));

doc = clone(sample);
delete doc.selection[0].source;
errs = validate(doc);
check('selection 缺 source → schema error', errs.some((e) => e.includes('selection') && e.includes('source')), JSON.stringify(errs));

console.log('反向 · 枚举与结构');
doc = clone(sample);
doc.candidates[0].status = 'maybe';
errs = validate(doc);
check('非法 status 枚举 → schema error', errs.some((e) => e.includes('status') && e.includes('枚举')), JSON.stringify(errs));

doc = clone(sample);
doc.candidates[0].hack_field = 1;
errs = validate(doc);
check('多余字段 → schema error', errs.some((e) => e.includes('hack_field')), JSON.stringify(errs));

console.log('反向 · 语义');
doc = clone(sample);
doc.selection[0].selected_id = 'ghost-candidate';
errs = semanticErrors(doc);
check('selection 引用不存在候选 → 语义 error', errs.some((e) => e.includes('ghost-candidate')), JSON.stringify(errs));

doc = clone(sample);
doc.candidates[1].id = doc.candidates[0].id;
errs = semanticErrors(doc);
check('候选 id 重复 → 语义 error', errs.some((e) => e.includes('重复')), JSON.stringify(errs));

doc = clone(sample);
const other = doc.candidates.find((c) => c.area === 'power' && c.id !== doc.selection[0].selected_id);
other.status = 'selected';
errs = semanticErrors(doc);
check('同 area 多个 selected → 语义 error', errs.some((e) => e.includes(other.id)), JSON.stringify(errs));

doc = clone(sample);
doc.candidates.find((c) => c.id === doc.selection[0].selected_id).status = 'candidate';
errs = semanticErrors(doc);
check('选中候选 status 非 selected → 语义 error', errs.some((e) => e.includes('status')), JSON.stringify(errs));

doc = clone(sample);
doc.selection = doc.selection.filter((s) => s.area !== 'timing');
errs = semanticErrors(doc);
check('area 缺 selection → 语义 error', errs.some((e) => e.includes('timing') && e.includes('selection')), JSON.stringify(errs));

console.log(`\n结果：${pass} 过 / ${fail} 挂`);
process.exit(fail ? 1 : 0);
