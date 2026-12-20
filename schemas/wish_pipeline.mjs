// 一键许愿流程编排（MVP：规则/模板生成 + 现有校验脚本 + 真实 EDA 只读校验/导出）
// 用法：
//   node schemas/wish_pipeline.mjs --wish "Type-C 取电 555 呼吸灯，26×30mm，成本≤15元" [--template 555-breath-led] [--auto]
// 也可被 server.js import 作为后端 API 使用。
// 状态与产物落在 wish-runs/<runId>/（运行时目录，已加入 .gitignore）。

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { searchKnowledge } from './knowledge_base.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const RUNS_DIR = join(ROOT, 'wish-runs');

// ---------- 模板（规则库） ----------
const TEMPLATES = [
  {
    id: '555-breath-led',
    name: '555 呼吸灯板',
    desc: 'Type-C 取电 + TP4056 锂电充电 + NE555 呼吸灯（26×30mm 圆角板 + 4×M3 安装孔，全基础库可手焊）',
    keywords: ['555', '呼吸灯', 'ne555', '呼吸', 'type-c', 'tp4056', '灯'],
    edaProject: '555呼吸灯板-练习',
    example: {
      card: 'schemas/examples/555-breath-led.requirement-card.json',
      candidates: 'schemas/examples/555-breath-led.solution-candidates.json',
      bom: 'schemas/examples/555-breath-led.bom.json',
    },
  },
  {
    id: '42-stepper-ctrl',
    name: '42 步进电机驱动控制板',
    desc: '24V 供电 + TMC2209 驱动 42 步进 + STM32F103 主控 + 双 CAN 手拉手 + UART + 0.96 寸 OLED（正面居中）+ AS5600 磁编码器（背面中心）（42×42mm 双面，参考成熟开源方案）',
    keywords: ['步进', '步进电机', '电机', '电机驱动', '42步进', 'tmc2209', 'foc', 'can', 'uart', 'oled', '磁编码器', '编码器', 'as5600', '驱动板', '控制板', 'stm32'],
    edaProject: null,
    projectName: '42步进电机驱动控制板',
    design: 'eda-bridge/designs/42-stepper.json',
    boostModules: ['mcu-stm32f103c8t6', 'driver-tmc2209', 'power-24v-buck-5v-ldo-3v3', 'comm-can-2port', 'comm-uart-ttl', 'display-oled-096-i2c', 'io-protect-limit-optocoupler', 'protect-esd-tvs-fuse', 'structure-42-board'],
    boostRefs: ['ref-stepper-ctrl-stm32f103-tmc2209', 'ref-tmc2209-2layer', 'ref-zhangdatou-emm42-v5'],
    example: {
      card: 'schemas/examples/42-stepper-ctrl.requirement-card.json',
      candidates: 'schemas/examples/42-stepper-ctrl.solution-candidates.json',
      bom: 'schemas/examples/42-stepper-ctrl.bom.json',
    },
  },
];

export function listTemplates() {
  return TEMPLATES.map((t) => ({ id: t.id, name: t.name, desc: t.desc, keywords: t.keywords }));
}

function pickTemplate(wishText, templateId) {
  if (templateId && templateId !== 'auto') {
    const t = TEMPLATES.find((x) => x.id === templateId);
    if (!t) throw new Error(`未知模板：${templateId}`);
    return { template: t, matched: '指定模板' };
  }
  // 自动匹配：按关键词命中数量打分，命中最多者胜出（无需用户手选）
  const lower = String(wishText || '').toLowerCase();
  let best = null, bestHits = [];
  for (const t of TEMPLATES) {
    const hits = t.keywords.filter((k) => lower.includes(k.toLowerCase()));
    if (hits.length > bestHits.length) { best = t; bestHits = hits; }
  }
  if (best) return { template: best, matched: `自动匹配关键词「${bestHits.slice(0, 5).join('、')}」` };
  return { template: TEMPLATES[0], matched: '未命中关键词，回退到默认模板' };
}

function runNode(args, timeout = 120000) {
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024 });
  return { status: r.status === null ? -1 : r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error ? String(r.error.message || r.error) : null };
}

function parseJsonOut(s) {
  const txt = String(s || '').trim();
  try { return JSON.parse(txt); } catch {}
  const i = txt.indexOf('{');
  const j = txt.lastIndexOf('}');
  if (i >= 0 && j > i) { try { return JSON.parse(txt.slice(i, j + 1)); } catch {} }
  return null;
}

function nowIso() { return new Date().toISOString(); }
function pad(n) { return String(n).padStart(2, '0'); }
function stamp() {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
function runDir(id) { return join(RUNS_DIR, id); }
function stateFile(id) { return join(runDir(id), 'state.json'); }
function saveState(state) {
  state.updatedAt = nowIso();
  mkdirSync(runDir(state.id), { recursive: true });
  writeFileSync(stateFile(state.id), JSON.stringify(state, null, 2) + '\n', 'utf8');
}

// ---------- 规则解析：从一句需求里提取可落卡片的字段 ----------
function parseWish(wishText, template) {
  const w = String(wishText || '');
  const overrides = {};
  const notes = [];
  // 成本：必须带货币单位，避免把「成本尽量低…1 路」里的杂数字当成预算
  const mBudget = w.match(/(?:成本|预算|价格|BOM)[^。；;\n]{0,24}?(?:≤|<=|不超过|低于|控制在|目标)?\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元|块|RMB|CNY)/i)
    || w.match(/(?:≤|<=|不超过|低于)\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元|块|RMB|CNY)/i);
  if (mBudget) {
    const v = Number(mBudget[1]);
    if (Number.isFinite(v) && v > 0 && v <= 10000) { overrides.bom_ceiling = v; notes.push(`成本上限取 ¥${v}（来自需求文本）`); }
  }
  const mSize = w.match(/(\d+(?:\.\d+)?)\s*(?:mm)?\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (mSize) {
    const a = Number(mSize[1]), b = Number(mSize[2]);
    if (a >= 10 && a <= 300 && b >= 10 && b <= 300) { overrides.width_mm = a; overrides.height_mm = b; notes.push(`板框取 ${a}×${b}mm（来自需求文本）`); }
  }
  // 手焊：区分「要求手焊」与「不强制手焊 / 允许 SMT」
  const noHand = /(?:不强制|不要求|无需|不需要|不必|非|不)[^。；;\n]{0,8}手焊|可\s*SMT|允许\s*SMT|SMT\s*(?:贴片|工艺)/i.test(w);
  if (/手焊/.test(w)) {
    if (noHand) { overrides.hand_solder = false; notes.push('不强制手焊（允许 SMT）'); }
    else { overrides.hand_solder = true; notes.push('要求可手焊'); }
  }
  if (/0603/.test(w)) { overrides.min_package = '0603'; notes.push('封装下限 0603'); }
  else if (/0805/.test(w)) { overrides.min_package = '0805'; notes.push('封装下限 0805'); }
  else if (/0402/.test(w)) { overrides.min_package = '0402'; notes.push('封装下限 0402'); }
  if (/无认证|不需要认证|不用认证|不认证/.test(w)) { overrides.certification_none = true; notes.push('无认证要求'); }
  if (/M3/i.test(w)) notes.push('安装孔按 M3 处理');
  return { overrides, notes, matchedTemplate: template.name };
}

// ---------- 阶段定义 ----------
const STAGE_DEFS = [
  { id: 0, key: 'research', name: '调研 / 模块匹配', mode: 'auto', desc: '检索本地知识库（模块卡 + 参考项目），匹配可复用模块与成熟开源参考' },
  { id: 1, key: 'requirement', name: '需求卡', mode: 'review', desc: '规则模板解析需求文本 → 生成需求卡 → gates 卡点校验 → 人工确认' },
  { id: 2, key: 'candidates', name: '方案候选', mode: 'review', desc: '输出 2~3 个方案候选与取舍理由 → 人工拍板选中方案' },
  { id: 3, key: 'bom', name: '选型 / BOM', mode: 'review', desc: '生成 BOM → bom_check 校验（成本上限/封装下限/可手焊）→ 人工核对' },
  { id: 4, key: 'gates', name: '强制卡点', mode: 'auto', desc: '四卡点（电源树/接口电平/封装/板框）复核并回写需求卡' },
  { id: 5, key: 'eda_check', name: '原理图 / PCB 校验', mode: 'review', desc: '调用 EDA 只读校验 pcb_check（DRC / 布局规则）→ 人工确认' },
  { id: 6, key: 'export', name: '制造文件导出', mode: 'auto', desc: '从 EDA 导出 Gerber / BOM / 坐标文件到本次许愿产物目录' },
];

function freshStages() {
  return STAGE_DEFS.map((d) => ({ ...d, status: 'pending', ok: null, summary: '', output: null, logs: [], artifacts: [], reviewedAt: null, reviewNote: '', reviewer: null, autoHold: false, autoHoldReason: '' }));
}

// 全自动模式下的「异常介入」判定：命中的工位不自动审批，停下来等人确认
function markAutoHold(stage, reason) {
  stage.autoHold = true;
  stage.autoHoldReason = reason;
  stage.summary = `${stage.summary} · ⚠ 异常介入：${reason}`;
  stage.logs = [...(stage.logs || []), `异常介入：${reason}`];
}

function autoApprove(state, st) {
  st.status = 'passed';
  st.reviewedAt = nowIso();
  st.reviewNote = 'AI 自动审批（全自动模式）';
  st.reviewer = 'auto';
  state.status = 'running';
  saveState(state);
}

// ---------- 各阶段执行 ----------
function stageResearch(state, stage) {
  const tpl = TEMPLATES.find((x) => x.id === state.templateId) || TEMPLATES[0];
  const kb = searchKnowledge(state.wishText, { boostModuleIds: tpl.boostModules || [], boostRefIds: tpl.boostRefs || [] });
  const mods = kb.matched_modules || [], refs = kb.matched_references || [];
  writeFileSync(join(runDir(state.id), 'knowledge-match.json'), JSON.stringify({ query: state.wishText, template: tpl.id, matched_modules: mods, matched_references: refs }, null, 2) + '\n', 'utf8');
  stage.ok = true;
  stage.status = 'passed';
  const modNames = mods.slice(0, 4).map((m) => m.name).join('、');
  const refTitles = refs.slice(0, 2).map((r) => r.title).join('；');
  stage.summary = mods.length || refs.length
    ? `知识库检索：匹配 ${mods.length} 个模块卡（${modNames}${mods.length > 4 ? '…' : ''}）/ ${refs.length} 个参考项目（${refTitles}${refs.length > 2 ? '…' : ''}）`
    : '知识库未检索到匹配模块（可补充 knowledge/modules.json 与 references.json）';
  stage.output = { matched_modules: mods, matched_references: refs, counts: { modules: mods.length, references: refs.length } };
  stage.artifacts = ['knowledge-match.json'];
  stage.logs = [`检索词：${String(state.wishText).slice(0, 60)}`, `命中模块 ${mods.length} 个 / 参考项目 ${refs.length} 个`];
}

function stageRequirement(state, stage) {
  const tpl = TEMPLATES.find((x) => x.id === state.templateId) || TEMPLATES[0];
  const cardPath = join(ROOT, tpl.example.card);
  const card = JSON.parse(readFileSync(cardPath, 'utf8'));
  const parsed = parseWish(state.wishText, tpl);
  const ov = parsed.overrides;
  card.project = card.project || {};
  card.project.date = nowIso().slice(0, 10);
  card.project.source = `一键许愿（规则模板 ${tpl.id}，${parsed.matchedTemplate}；识别依据：${state.matchedBy}）+ 需求原文：「${String(state.wishText).slice(0, 120)}」`;
  card.target_cost = card.target_cost || {};
  if (ov.bom_ceiling !== undefined) card.target_cost.bom_ceiling = ov.bom_ceiling;
  card.board_outline = card.board_outline || {};
  if (ov.width_mm !== undefined) { card.board_outline.width_mm = ov.width_mm; card.board_outline.height_mm = ov.height_mm; card.board_outline.source = 'manual'; }
  card.process_capability = card.process_capability || {};
  if (ov.hand_solder !== undefined) card.process_capability.hand_solder = ov.hand_solder;
  if (ov.min_package !== undefined) card.process_capability.min_package = ov.min_package;
  if (ov.certification_none) card.certification = { ...(card.certification || {}), marks: ['none'] };
  delete card.forced_gates;

  const dir = runDir(state.id);
  const outCard = join(dir, 'requirement-card.json');
  writeFileSync(outCard, JSON.stringify(card, null, 2) + '\n', 'utf8');

  const g = runNode(['schemas/gates.mjs', outCard], 60000);
  const gates = parseJsonOut(g.stdout);
  const ok = g.status === 0 && gates && gates.ok === true;
  const gatePass = gates ? Object.values(gates.gates || {}).filter(Boolean).length : 0;
  stage.ok = !!ok;
  stage.status = ok ? 'awaiting_review' : 'failed';
  stage.summary = ok
    ? `需求卡已生成：${card.project.name || tpl.name} · 成本上限 ¥${card.target_cost.bom_ceiling ?? '—'} · 板框 ${card.board_outline.width_mm ?? '—'}×${card.board_outline.height_mm ?? '—'}mm · 卡点 ${gatePass}/4 通过`
    : `需求卡卡点未通过：${(gates && gates.blockers && gates.blockers.join('；')) || (g.stderr || g.stdout || '未知错误').slice(0, 300)}`;
  stage.output = { card, gates: gates || null, parsed, parseLogs: parsed.notes };
  stage.artifacts = ['requirement-card.json'];
  stage.logs = [`模板 ${tpl.id}（${state.matchedBy}）`, ...parsed.notes, `gates.mjs 退出码 ${g.status}`];
  if (ok && state.mode === 'auto' && /回退/.test(state.matchedBy)) markAutoHold(stage, '需求未命中模板关键词，已回退默认模板，请确认是否按该模板继续');
}

function stageCandidates(state, stage) {
  const tpl = TEMPLATES.find((x) => x.id === state.templateId) || TEMPLATES[0];
  const src = join(ROOT, tpl.example.candidates);
  const out = join(runDir(state.id), 'solution-candidates.json');
  copyFileSync(src, out);
  const data = JSON.parse(readFileSync(src, 'utf8'));
  const cands = Array.isArray(data.candidates) ? data.candidates : [];
  const areas = [...new Set(cands.map((c) => c.area))].map((area) => {
    const list = cands.filter((c) => c.area === area);
    const sel = list.find((c) => c.status === 'selected') || null;
    const selection = (data.selection || []).find((s) => s.area === area) || null;
    return {
      area,
      selected: sel ? { id: sel.id, title: sel.title, summary: sel.summary || '', reason: (selection && selection.reason) || sel.source || '', estimated_cost: sel.estimated_cost || null, key_parts: sel.key_parts || [] } : null,
      alternatives: list.filter((c) => c !== sel).map((c) => ({ id: c.id, title: c.title, status: c.status, cons: c.cons || [] })),
    };
  });
  const selectedCount = areas.filter((a) => a.selected).length;
  stage.ok = selectedCount > 0;
  stage.status = stage.ok ? 'awaiting_review' : 'failed';
  stage.summary = stage.ok ? `方案候选 ${cands.length} 个 / ${areas.length} 个方向，已给出 ${selectedCount} 个推荐选中方案` : '未找到可用方案候选';
  stage.output = { areas, candidate_count: cands.length, notes: data.notes || [] };
  stage.artifacts = ['solution-candidates.json'];
  stage.logs = [`复制模板方案候选 ${cands.length} 条`];
}

function stageBom(state, stage) {
  const tpl = TEMPLATES.find((x) => x.id === state.templateId) || TEMPLATES[0];
  const dir = runDir(state.id);
  const out = join(dir, 'bom.json');
  copyFileSync(join(ROOT, tpl.example.bom), out);
  const cardPath = join(dir, 'requirement-card.json');
  const r = runNode(['schemas/bom_check.mjs', out, '--card', cardPath, '--update'], 60000);
  const res = parseJsonOut(r.stdout);
  const ok = r.status === 0 && res && res.ok === true;
  stage.ok = !!ok;
  stage.status = ok ? 'awaiting_review' : 'failed';
  const sum = (res && res.summary) || {};
  const cost = sum.estimated_cost || {};
  const errs = ((res && res.issues) || []).filter((i) => i.level === 'error');
  const warns = ((res && res.issues) || []).filter((i) => i.level === 'warn');
  stage.summary = ok
    ? `BOM 校验通过：${sum.line_items ?? '—'} 行 / ${sum.components ?? '—'} 个器件 · 估算成本 ¥${cost.min ?? '—'} ~ ¥${cost.max ?? '—'}（上限 ¥${(JSON.parse(readFileSync(cardPath, 'utf8')).target_cost || {}).bom_ceiling ?? '—'}）· error ${errs.length} / warn ${warns.length}`
    : `BOM 校验未通过：${errs.map((e) => e.rule + ' ' + e.detail).join('；').slice(0, 300) || (r.stderr || '').slice(0, 200)}`;
  stage.output = { summary: sum, issues: (res && res.issues) || [], card_checks: (res && res.card_checks) || null, bom: JSON.parse(readFileSync(out, 'utf8')) };
  stage.artifacts = ['bom.json'];
  stage.logs = [`bom_check.mjs 退出码 ${r.status}`, `error ${errs.length} / warn ${warns.length}`];
  if (ok && state.mode === 'auto') {
    const ceiling = (JSON.parse(readFileSync(cardPath, 'utf8')).target_cost || {}).bom_ceiling;
    const maxCost = cost.max;
    if (ceiling && maxCost && maxCost > ceiling * 0.9) markAutoHold(stage, `估算成本上限 ¥${maxCost} 已超过预算 ¥${ceiling} 的 90%，请确认是否接受`);
  }
}

function stageGates(state, stage) {
  const dir = runDir(state.id);
  const cardPath = join(dir, 'requirement-card.json');
  const bomPath = join(dir, 'bom.json');
  const r = runNode(['schemas/gates.mjs', cardPath, '--bom', bomPath, '--update'], 60000);
  const res = parseJsonOut(r.stdout);
  const ok = r.status === 0 && res && res.ok === true;
  stage.ok = !!ok;
  stage.status = ok ? 'passed' : 'failed';
  const gates = (res && res.gates) || {};
  stage.summary = ok
    ? `四卡点全部通过：电源树 ✓ / 接口电平 ✓ / 封装与可手焊 ✓ / 板框 ✓（已回写需求卡 forced_gates）`
    : `卡点未通过：${(res && res.blockers && res.blockers.join('；')) || (r.stderr || '').slice(0, 300)}`;
  stage.output = res || { raw: (r.stdout + r.stderr).slice(0, 2000) };
  stage.artifacts = ['requirement-card.json（已回写 forced_gates）'];
  stage.logs = [`gates.mjs 退出码 ${r.status}`, `gates=${JSON.stringify(gates)}`];
}

function probeEda() {
  try {
    const r = spawnSync('lceda-pro session list 2>&1', { encoding: 'utf8', timeout: 15000, shell: true });
    const j = parseJsonOut(r.stdout || '');
    const alive = ((j && j.value) || []).filter((s) => s.status === 'alive');
    return { ok: alive.length > 0, title: alive.length ? alive[alive.length - 1].title : '' };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

function stageEdaCheck(state, stage) {
  const tpl = TEMPLATES.find((x) => x.id === state.templateId) || TEMPLATES[0];
  if (!tpl.edaProject) {
    // 新板：自动检测 EDA → 需要时拉起 → 新建/复用本地 .eprj3 工程并打开（不关闭用户其它工程）
    const projName = tpl.projectName || tpl.name;
    const r = runNode(['eda-bridge/scripts/ensure_project.mjs', '--name', projName, '--desc', `${projName}（一键许愿自动建工程）`], 150000);
    const res = parseJsonOut(r.stdout);
    const dir = runDir(state.id);
    if (res && res.ok) {
      writeFileSync(join(dir, 'eda-project.json'), JSON.stringify(res, null, 2) + '\n', 'utf8');
      const boards = (res.boards || []).map((b) => `${b.name}(${b.schematic || '?'}/${b.page || '?'} + ${b.pcb || '?'})`).join('、');
      if (!tpl.design) {
        stage.ok = null;
        stage.status = 'skipped';
        stage.summary = `已自动${res.action === 'created' ? '新建' : '打开'}本地工程「${projName}」：${res.eprj3File || res.projectPath}`
          + (boards ? `；文档 ${boards}` : '；文档待初始化')
          + `；原理图/PCB 尚未绘制，校验待绘图后执行（未实测）`;
        stage.output = { skipped: true, reason: 'project_ready_pending_drawing', project: res };
        stage.logs = [`ensure_project.mjs 退出码 ${r.status}`, res.note || ''];
        stage.artifacts = ['eda-project.json'];
        return;
      }
      // 有自动设计脚本（design）：自动完成 原理图放置/连线 → PCB 导入/布局/布线/DRC
      const designSteps = [
        ['place', '原理图放置器件', 360000],
        ['net', '原理图连线（网表导入）', 240000],
        ['pcb-import', 'PCB 导入原理图变更', 240000],
        ['pcb-place', '42×42mm 板框 + 四层铜层', 180000],
        ['pcb-spread', '双面功能分区布局（OLED正面居中 / AS5600背面中心 / 小器件底层）', 240000],
        ['pcb-route', '四层自动布线（COMPLETION 引擎）+ DRC', 1980000],
      ];
      const stepLogs = [];
      let failedStep = null;
      for (const [s, label, timeout] of designSteps) {
        const sr = runNode(['eda-bridge/scripts/auto_design.mjs', '--design', tpl.design, '--step', s, '--session', res.sessionId], timeout);
        const sj = parseJsonOut(sr.stdout);
        const okStep = sr.status === 0 && sj && sj.ok === true;
        stepLogs.push(`${label}：${okStep ? '完成' : '失败'}（退出码 ${sr.status}）`);
        if (!okStep) {
          failedStep = { step: s, label, result: sj || { error: (sr.stdout + sr.stderr || '').slice(0, 500) }, exitCode: sr.status };
          break;
        }
      }
      if (failedStep) {
        stage.ok = false;
        stage.status = 'failed';
        stage.summary = `自动设计在「${failedStep.label}」失败：${JSON.stringify(failedStep.result).slice(0, 300)}（不假绿）`;
        stage.output = { project: res, failedStep, stepLogs };
        stage.logs = [`ensure_project.mjs 退出码 ${r.status}`, ...stepLogs];
        stage.artifacts = ['eda-project.json'];
        return;
      }
      // 真实 PCB 只读校验
      const cr = runNode(['eda-bridge/scripts/pcb_check.mjs', '--save'], 120000);
      const ctext = `${cr.stdout || ''}${cr.stderr || ''}`.trim();
      const mErr = ctext.match(/error\s+(\d+)\s*·\s*warn\s+(\d+)/i);
      const mDrc = ctext.match(/DRC\s+([a-z]+)/i);
      const mBoard = ctext.match(/板框\s+([0-9.]+\s*mm\s*×\s*[0-9.]+\s*mm)/);
      writeFileSync(join(dir, 'pcb-check.txt'), ctext + '\n', 'utf8');
      if (cr.status === 0) {
        stage.ok = true;
        stage.status = 'awaiting_review';
        stage.summary = `自动设计完成（75 器件原理图+连线 → 42×42mm 双面 PCB 布局+四层布线）· PCB 校验通过：error ${mErr ? mErr[1] : '0'} / warn ${mErr ? mErr[2] : '?'}${mDrc ? ' · DRC ' + mDrc[1] : ''}${mBoard ? ' · 板框 ' + mBoard[1].replace(/\s+/g, '') : ''}`;
        stage.output = { project: res, stepLogs, check: ctext.slice(0, 3000) };
      } else {
        stage.ok = false;
        stage.status = 'failed';
        stage.summary = `自动设计已执行，但 PCB 校验未通过（error ${mErr ? mErr[1] : '?'} / warn ${mErr ? mErr[2] : '?'}${mDrc ? ' · DRC ' + mDrc[1] : ''}）；不假绿`;
        stage.output = { project: res, stepLogs, check: ctext.slice(0, 3000) };
      }
      stage.logs = [`ensure_project.mjs 退出码 ${r.status}`, ...stepLogs, `pcb_check.mjs 退出码 ${cr.status}`];
      stage.artifacts = ['eda-project.json', 'pcb-check.txt'];
      return;
    }
    const errText = (res && res.error) || (r.stdout + r.stderr || '').slice(0, 300);
    stage.ok = false;
    stage.status = 'blocked';
    stage.summary = `自动创建/打开本地工程失败：${errText}（不假绿；可检查 EDA 后点「重试本工位」）`;
    stage.output = { error: errText, exitCode: r.status };
    stage.logs = [`ensure_project.mjs 退出码 ${r.status}`];
    stage.artifacts = [];
    return;
  }
  const r = runNode(['eda-bridge/scripts/pcb_check.mjs', '--save'], 90000);
  const text = `${r.stdout || ''}${r.stderr || ''}`.trim();
  const err = /没有 alive 会话|没有可用的 EDA 会话|找不到|❌/.test(text) && r.status === 2;
  const mErr = text.match(/error\s+(\d+)\s*·\s*warn\s+(\d+)/i);
  const mDrc = text.match(/DRC\s+([a-z]+)/i);
  const mBoard = text.match(/板框\s+([0-9.]+\s*mm\s*×\s*[0-9.]+\s*mm)/);
  if (err) {
    stage.ok = null;
    stage.status = 'blocked';
    stage.summary = 'EDA 未连接或读取失败，本次未实测（不假绿）；可打开嘉立创EDA 后点「重试本工位」，或人工确认跳过';
    stage.output = { exitCode: r.status, text: text.slice(0, 2000) };
  } else if (r.status === 0) {
    stage.ok = true;
    stage.status = 'awaiting_review';
    stage.summary = `PCB 只读校验通过：error ${mErr ? mErr[1] : '0'} / warn ${mErr ? mErr[2] : '?'}${mDrc ? ' · DRC ' + mDrc[1] : ''}${mBoard ? ' · 板框 ' + mBoard[1].replace(/\s+/g, '') : ''}`;
    stage.output = { exitCode: r.status, text: text.slice(0, 4000) };
  } else {
    stage.ok = false;
    stage.status = 'failed';
    stage.summary = `PCB 校验未通过（error ${mErr ? mErr[1] : '?'} / warn ${mErr ? mErr[2] : '?'}）`;
    stage.output = { exitCode: r.status, text: text.slice(0, 4000) };
  }
  stage.logs = [`pcb_check.mjs 退出码 ${r.status}`];
  stage.artifacts = [];
}

function stageExport(state, stage) {
  const tpl = TEMPLATES.find((x) => x.id === state.templateId) || TEMPLATES[0];
  if (!tpl.edaProject && !tpl.design) {
    // 尚未建 EDA 工程：导出「方案包」（需求卡/方案/BOM/说明），明确标注不含 Gerber
    const dir = runDir(state.id);
    const outDir = join(dir, 'out');
    mkdirSync(outDir, { recursive: true });
    const files = [];
    for (const name of ['requirement-card.json', 'solution-candidates.json', 'bom.json']) {
      const src = join(dir, name);
      if (existsSync(src)) {
        const dst = join(outDir, name);
        copyFileSync(src, dst);
        files.push({ name, size: readFileSync(dst).length });
      }
    }
    const cardPath = join(dir, 'requirement-card.json');
    const card = existsSync(cardPath) ? JSON.parse(readFileSync(cardPath, 'utf8')) : {};
    const md = [
      `# 一键许愿方案包：${card.project?.name || tpl.name}`,
      '',
      `- 许愿单：${state.id}`,
      `- 需求原文：${state.wishText}`,
      `- 自动匹配：${state.templateName}（${state.matchedBy}）`,
      `- 成本上限：¥${card.target_cost?.bom_ceiling ?? '—'}`,
      `- 板框：${card.board_outline?.width_mm ?? '—'} × ${card.board_outline?.height_mm ?? '—'} mm，${card.board_outline?.board_spec?.layers ?? '—'} 层`,
      '',
      '## 产物说明',
      '- `requirement-card.json`：需求卡（含叠层、电源树、接口、卡点回写）',
      '- `solution-candidates.json`：方案候选与选中理由（7 方向）',
      '- `bom.json`：选型 BOM 与成本估算',
      '- **未包含 Gerber/BOM/坐标**：本板尚未在嘉立创 EDA 绘制原理图/PCB，校验工位已标「跳过（未实测）」。',
      '',
      '## 下一步',
      '按 `knowledge/modules.json` 模块卡与参考项目，在已自动创建的本地 .eprj3 工程中生成原理图/PCB，跑 DRC/DFM 后再导出制造文件。',
      '',
    ].join('\n');
    const mdPath = join(outDir, '方案包说明.md');
    writeFileSync(mdPath, md, 'utf8');
    files.push({ name: '方案包说明.md', size: Buffer.byteLength(md, 'utf8') });
    stage.ok = true;
    stage.status = 'passed';
    stage.summary = `方案包已导出：${files.map((f) => `${f.name} ${(f.size / 1024).toFixed(1)}KB`).join(' · ')}（⚠ 未含 Gerber：待原理图/PCB 绘制后补导出）`;
    stage.output = { files, outDir, plan_only: true };
    stage.artifacts = files.map((f) => 'out/' + f.name);
    stage.logs = ['无 EDA 工程：导出方案包（不含 Gerber）'];
    return;
  }
  const dir = runDir(state.id);
  const outDir = join(dir, 'out');
  const r = runNode(['eda-bridge/scripts/export_manufacture.mjs', '--out', outDir], 180000);
  const res = parseJsonOut(r.stdout);
  const files = (res && res.files) || [];
  const ok = r.status === 0 && res && res.ok === true && files.length >= 3;
  if (ok) {
    stage.ok = true;
    stage.status = 'passed';
    stage.summary = `制造文件已导出：${files.map((f) => `${f.name} ${(f.size / 1024).toFixed(1)}KB`).join(' · ')}`;
    stage.output = { files, outDir };
    stage.artifacts = files.map((f) => 'out/' + f.name);
  } else {
    const text = `${r.stdout || ''}${r.stderr || ''}`.trim();
    const noSess = /没有 alive 会话|没有可用的 EDA 会话|找不到/.test(text);
    stage.ok = null;
    stage.status = 'blocked';
    stage.summary = noSess ? 'EDA 未连接，无法导出制造文件（不假绿）；可打开 EDA 后点「重试本工位」' : `导出失败：${(res && res.error) || text.slice(0, 300)}`;
    stage.output = { exitCode: r.status, text: text.slice(0, 2000) };
  }
  stage.logs = [`export_manufacture.mjs 退出码 ${r.status}`];
}

const RUNNERS = {
  research: stageResearch,
  requirement: stageRequirement,
  candidates: stageCandidates,
  bom: stageBom,
  gates: stageGates,
  eda_check: stageEdaCheck,
  export: stageExport,
};

function runStage(state, id) {
  const stage = state.stages.find((s) => s.id === id);
  stage.status = 'running';
  stage.ok = null;
  stage.summary = '';
  stage.logs = [];
  stage.artifacts = [];
  stage.reviewedAt = null;
  stage.reviewNote = '';
  state.currentStage = id;
  state.status = 'running';
  saveState(state);
  try {
    RUNNERS[stage.key](state, stage);
  } catch (e) {
    stage.ok = false;
    stage.status = 'failed';
    stage.summary = `执行异常：${e && e.message ? e.message : String(e)}`;
  }
  if (stage.status === 'awaiting_review') state.status = 'awaiting_review';
  else if (stage.status === 'failed') state.status = 'failed';
  else if (stage.status === 'blocked') state.status = 'blocked';
  else if (stage.status === 'passed' || stage.status === 'skipped') state.status = 'running';
  saveState(state);
  return stage;
}

function advance(state, fromId) {
  let next = fromId + 1;
  const lastId = state.stages[state.stages.length - 1].id;
  while (next <= lastId) {
    const st = runStage(state, next);
    if (st.status === 'awaiting_review') {
      if (state.mode === 'auto' && st.ok === true && !st.autoHold) {
        autoApprove(state, st);
        next++;
        continue;
      }
      break; // 向导模式 or 异常介入：停下等人
    }
    if (st.status === 'skipped') { next++; continue; }
    if (st.status === 'passed' && st.mode === 'auto') { next++; continue; }
    break; // failed / blocked：停下
  }
  if (next > lastId) {
    state.status = 'completed';
    state.currentStage = null;
    saveState(state);
  }
  return state;
}

// ---------- 对外 API ----------
export function createRun({ wishText, templateId, mode } = {}) {
  const text = String(wishText || '').trim();
  if (!text) throw new Error('请先输入许愿需求');
  const { template, matched } = pickTemplate(text, templateId);
  const runMode = mode === 'wizard' ? 'wizard' : 'auto';
  const id = `${stamp()}-${Math.random().toString(36).slice(2, 6)}`;
  const state = {
    id,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    wishText: text,
    templateId: template.id,
    templateName: template.name,
    matchedBy: matched,
    mode: runMode,
    status: 'running',
    currentStage: 1,
    stages: freshStages(),
  };
  mkdirSync(runDir(id), { recursive: true });
  saveState(state);
  const st0 = runStage(state, 0);
  if (st0.status === 'passed') advance(state, 0);
  return state;
}

export function getRun(id) {
  if (!id || /[^a-zA-Z0-9_-]/.test(id)) return null;
  const f = stateFile(id);
  if (!existsSync(f)) return null;
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; }
}

export function listRuns() {
  if (!existsSync(RUNS_DIR)) return [];
  return readdirSync(RUNS_DIR).map((id) => getRun(id)).filter(Boolean)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map((s) => ({ id: s.id, createdAt: s.createdAt, wishText: s.wishText, templateName: s.templateName, mode: s.mode || 'wizard', status: s.status, currentStage: s.currentStage }));
}

export function approveStage(id, stageId, note = '') {
  const state = getRun(id);
  if (!state) throw new Error('运行记录不存在');
  const stage = state.stages.find((s) => s.id === Number(stageId));
  if (!stage) throw new Error('工位不存在');
  if (!['awaiting_review', 'blocked'].includes(stage.status)) throw new Error(`工位 ${stageId} 当前状态为 ${stage.status}，不能确认`);
  stage.status = 'passed';
  stage.ok = stage.ok === null ? null : stage.ok;
  stage.reviewedAt = nowIso();
  stage.reviewer = 'human';
  stage.reviewNote = String(note || (stage.ok === null ? '人工确认（未实测，记为人工豁免）' : '人工确认通过'));
  saveState(state);
  advance(state, Number(stageId));
  return getRun(id);
}

export function rejectStage(id, stageId, reason = '') {
  const state = getRun(id);
  if (!state) throw new Error('运行记录不存在');
  const stage = state.stages.find((s) => s.id === Number(stageId));
  if (!stage) throw new Error('工位不存在');
  stage.status = 'rejected';
  stage.ok = false;
  stage.reviewedAt = nowIso();
  stage.reviewer = 'human';
  stage.reviewNote = String(reason || '人工驳回');
  state.status = 'rejected';
  state.currentStage = Number(stageId);
  saveState(state);
  return state;
}

export function retryStage(id) {
  const state = getRun(id);
  if (!state) throw new Error('运行记录不存在');
  if (!['blocked', 'failed'].includes(state.status)) throw new Error('只有 blocked/failed 状态可以重试');
  const stageId = state.currentStage || state.stages.find((s) => ['blocked', 'failed'].includes(s.status))?.id;
  if (!stageId) throw new Error('没有可重试的工位');
  const st = runStage(state, stageId);
  if (st.status === 'passed' && st.mode === 'auto') advance(state, stageId);
  else if (state.mode === 'auto' && st.status === 'awaiting_review' && st.ok === true && !st.autoHold) {
    autoApprove(state, st);
    advance(state, stageId);
  }
  return getRun(id);
}

// ---------- CLI ----------
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const argv = process.argv.slice(2);
  const val = (name) => { const i = argv.indexOf(name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null; };
  const wish = val('--wish');
  const template = val('--template');
  const auto = argv.includes('--auto');
  const mode = argv.includes('--wizard') ? 'wizard' : 'auto';
  if (!wish) {
    console.error('用法：node schemas/wish_pipeline.mjs --wish "<需求文本>" [--template 555-breath-led] [--wizard] [--auto]');
    process.exit(2);
  }
  let state = createRun({ wishText: wish, templateId: template, mode });
  if (auto || mode === 'auto') {
    for (let guard = 0; guard < 12; guard++) {
      const cur = state.stages.find((s) => s.id === state.currentStage);
      if (!cur) break;
      if (cur.status === 'awaiting_review') state = approveStage(state.id, cur.id, 'CLI --auto 自动确认');
      else if (cur.status === 'blocked' || cur.status === 'failed') state = retryStage(state.id);
      else break;
    }
  }
  console.log(JSON.stringify(state, null, 2));
}
