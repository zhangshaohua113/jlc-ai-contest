// 本地知识库加载与检索（模块卡 + 参考项目）
// 数据来源：knowledge/modules.json、knowledge/references.json
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const MODULES_FILE = join(ROOT, 'knowledge', 'modules.json');
const REFS_FILE = join(ROOT, 'knowledge', 'references.json');

function loadJson(f) {
  if (!existsSync(f)) return [];
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return []; }
}

export function listModules() { return loadJson(MODULES_FILE); }
export function listReferences() { return loadJson(REFS_FILE); }

// 中文关键词匹配：英文数字按整词/子串，中文按 2 字词 + 原文子串
function tokens(text) {
  const s = String(text || '').toLowerCase();
  const out = new Set();
  for (const m of s.matchAll(/[a-z0-9][a-z0-9.+-]{1,}/g)) out.add(m[0]);
  const zh = s.replace(/[^\u4e00-\u9fa5]/g, ' ');
  for (const seg of zh.split(/\s+/)) {
    for (let i = 0; i + 2 <= seg.length; i++) out.add(seg.slice(i, i + 2));
    if (seg.length >= 2) out.add(seg);
  }
  return out;
}

function score(text, keys) {
  const ts = tokens(text);
  let n = 0;
  const hits = [];
  for (const k of keys || []) {
    const kk = String(k).toLowerCase();
    if (kk.length >= 2 && ts.has(kk)) { n += 2; hits.push(k); continue; }
    if (kk.length >= 2 && ts.has(kk.slice(0, 2))) { n += 1; hits.push(k); }
  }
  return { n, hits };
}

// 根据需求文本检索相关模块与参考项目
export function searchKnowledge(wishText, opts = {}) {
  const limitModules = opts.limitModules || 12;
  const limitRefs = opts.limitRefs || 5;
  const modules = listModules().map((m) => {
    const kw = score(wishText, [...(m.keywords || []), m.name, m.category]);
    const bonus = (opts.boostModuleIds || []).includes(m.id) ? 5 : 0;
    return { ...m, _score: kw.n + bonus, _hits: kw.hits };
  }).filter((m) => m._score > 0).sort((a, b) => b._score - a._score).slice(0, limitModules);
  const refs = listReferences().map((r) => {
    const hw = r.hardware || {};
    const kw = score(wishText, [...(r.reuse_modules || []), hw.mcu, hw.driver, ...(hw.comm || []), hw.display, r.title]);
    const bonus = (opts.boostRefIds || []).includes(r.id) ? 5 : 0;
    return { ...r, _score: kw.n + bonus, _hits: kw.hits };
  }).filter((r) => r._score > 0).sort((a, b) => b._score - a._score).slice(0, limitRefs);
  return {
    matched_modules: modules.map(({ _score, _hits, ...m }) => ({ ...m, match_score: _score, match_hits: _hits })),
    matched_references: refs.map(({ _score, _hits, ...r }) => ({ ...r, match_score: _score, match_hits: _hits })),
  };
}
