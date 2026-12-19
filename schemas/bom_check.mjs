#!/usr/bin/env node
// BOM 表校验 CLI —— 纯离线，不碰 EDA 工程（行程表 T4 · BOM 表 schema）
// 用法：
//   node schemas/bom_check.mjs <bom.json>
//   node schemas/bom_check.mjs <bom.json> --card <需求卡.json>        # 叠加需求卡交叉校验
//   node schemas/bom_check.mjs <bom.json> --card <需求卡.json> --update  # 回写 totals + gates
// 退出码：0=无 error（可含 warn），1=有 error，2=参数/文件错误
//
// 规则：
//   SCHEMA              结构不符合 bom.schema.json
//   QTY_MISMATCH        qty 与 designators 个数不一致
//   DUPLICATE_DESIGNATOR 同一位号出现在多行
//   PRICE_RANGE_INVALID 单价区间 min > max
//   IC_NO_ALTERNATE     U 开头（IC）未给替代料（warn）
//   CURRENCY_MISMATCH   BOM 币种与需求卡不一致
//   COST_OVER_CEILING   估算下限已超需求卡 bom_ceiling（error）
//   COST_MAY_EXCEED     估算上限超 bom_ceiling（warn）
//   PACKAGE_BELOW_FLOOR 片式封装小于需求卡 min_package（error）
//   HAND_SOLDER_REQUIRED 需求卡要求可手焊但存在不可手焊物料（error）

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const flagVal = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
};
const cardFile = flagVal('--card');
const update = argv.includes('--update');
const bomFile = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1] === '--card'));

if (!bomFile) {
  console.error('用法：node schemas/bom_check.mjs <bom.json> [--card <需求卡.json>] [--update]');
  process.exit(2);
}

let bom, card = null, schema;
try {
  schema = JSON.parse(readFileSync(join(HERE, 'bom.schema.json'), 'utf8'));
  bom = JSON.parse(readFileSync(bomFile, 'utf8'));
  if (cardFile) card = JSON.parse(readFileSync(cardFile, 'utf8'));
} catch (e) {
  console.error(`文件读取/解析失败：${e.message}`);
  process.exit(2);
}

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

// ---------- 分析 ----------
const CHIP_ORDER = ['0201', '0402', '0603', '0805', '1206']; // 片式封装尺寸序（与需求卡 min_package 枚举一致）
const r4 = (x) => Math.round(x * 10000) / 10000;

function analyze() {
  const issues = [];
  const add = (level, rule, detail) => issues.push({ level, rule, detail });

  const schemaErrs = [];
  validateNode(schema, bom, schema, '$', schemaErrs);
  for (const e of schemaErrs) add('error', 'SCHEMA', e);

  const items = Array.isArray(bom.line_items) ? bom.line_items : [];
  const seen = new Map();
  let minTotal = 0, maxTotal = 0, components = 0;
  for (const it of items) {
    const tag = (it.designators || []).join(',') || '(无位号)';
    for (const d of it.designators || []) {
      if (seen.has(d)) add('error', 'DUPLICATE_DESIGNATOR', `位号 ${d} 同时出现在「${seen.get(d)}」与「${tag}」`);
      else seen.set(d, tag);
    }
    if (Array.isArray(it.designators) && it.qty !== it.designators.length) {
      add('error', 'QTY_MISMATCH', `${tag}: qty=${it.qty}，但位号有 ${it.designators.length} 个`);
    }
    const pr = it.unit_price_range || {};
    if (typeof pr.min === 'number' && typeof pr.max === 'number' && pr.min > pr.max) {
      add('error', 'PRICE_RANGE_INVALID', `${tag}: min ${pr.min} > max ${pr.max}`);
    }
    if (typeof pr.min === 'number') minTotal += (it.qty || 0) * pr.min;
    if (typeof pr.max === 'number') maxTotal += (it.qty || 0) * pr.max;
    components += it.qty || 0;
    if (/^U/i.test((it.designators || [''])[0]) && !(it.alternates || []).length) {
      add('warn', 'IC_NO_ALTERNATE', `${tag} (${it.value || ''}) 未给替代料`);
    }
  }

  let cardChecks = null;
  if (card) {
    cardChecks = {};
    const cc = card.target_cost || {};
    const pc = card.process_capability || {};
    if (cc.currency && cc.currency !== bom.currency) {
      add('error', 'CURRENCY_MISMATCH', `BOM 币种 ${bom.currency} ≠ 需求卡 ${cc.currency}`);
    }
    if (typeof cc.bom_ceiling === 'number') {
      cardChecks.cost_ok = maxTotal <= cc.bom_ceiling;
      if (minTotal > cc.bom_ceiling) {
        add('error', 'COST_OVER_CEILING', `估算下限 ${r4(minTotal)} 已超需求卡 bom_ceiling=${cc.bom_ceiling}`);
      } else if (maxTotal > cc.bom_ceiling) {
        add('warn', 'COST_MAY_EXCEED', `估算上限 ${r4(maxTotal)} 超需求卡 bom_ceiling=${cc.bom_ceiling}`);
      }
    }
    if (pc.min_package && CHIP_ORDER.includes(pc.min_package)) {
      const floor = CHIP_ORDER.indexOf(pc.min_package);
      let ok = true;
      for (const it of items) {
        if (!CHIP_ORDER.includes(it.package)) continue;
        if (CHIP_ORDER.indexOf(it.package) < floor) {
          ok = false;
          add('error', 'PACKAGE_BELOW_FLOOR', `${(it.designators || []).join(',')}: 封装 ${it.package} 小于工艺下限 ${pc.min_package}`);
        }
      }
      cardChecks.package_ok = ok;
    }
    if (pc.hand_solder === true) {
      let ok = true;
      for (const it of items) {
        if (it.hand_solderable !== true) {
          ok = false;
          add('error', 'HAND_SOLDER_REQUIRED', `${(it.designators || []).join(',')}: 不可手焊，但需求卡要求 hand_solder=true`);
        }
      }
      cardChecks.hand_solder_ok = ok;
    }
  }

  const errors = issues.filter((i) => i.level === 'error').length;
  return {
    ok: errors === 0,
    file: bomFile,
    summary: {
      line_items: items.length,
      components,
      currency: bom.currency || null,
      estimated_cost: { min: r4(minTotal), max: r4(maxTotal), currency: bom.currency || null },
      card_checked: !!card,
    },
    issues,
    card_checks: cardChecks,
    _gates: {
      schema_ok: schemaErrs.length === 0,
      ...(cardChecks || {}),
    },
  };
}

const result = analyze();

if (update) {
  const today = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const dateStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  bom.totals = {
    line_count: result.summary.line_items,
    component_count: result.summary.components,
    estimated_cost: result.summary.estimated_cost,
  };
  bom.gates = { ...result._gates, checked_at: dateStr };
  writeFileSync(bomFile, JSON.stringify(bom, null, 2) + '\n', 'utf8');
  result.updated = bomFile;
}

delete result._gates;
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
