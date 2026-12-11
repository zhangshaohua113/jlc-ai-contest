// 原理图快照采集 —— 在 EDA 会话内执行的 async 函数体源码
// 只读，不产生任何修改。数据来源（均为 4.1.128 实测可用）：
//   1) sch_ManufactureData.getNetlistFile()      → 全量元件 + 每个引脚的网络名
//   2) sch_SourcePrimitiveComponent.get({designator}) → 坐标 / 旋转 / 镜像 / 引脚坐标
//   3) sch_Drc.check()                            → DRC 布尔结果
// 走 CLI invoke --code-file，因此可以多行、可读、无需单行压缩。

export const SNAPSHOT_CODE = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
let sch = null, page = null;
for (const b of (proj.data || [])) {
  if (b.schematic) { sch = b.schematic; page = (b.schematic.page || [])[0]; break; }
}
if (!sch || !page) throw new Error('当前工程没有原理图页');
const identity = { projectId: proj.uuid, projectName: proj.friendlyName || proj.name || '', schematicName: sch.name, pageName: page.name };
const tb = (page.titleBlockData || {});
const pageSize = {
  w: tb.Width ? Number(tb.Width.value) : null,
  h: tb.Height ? Number(tb.Height.value) : null
};

const nf = await eda.sch_ManufactureData.getNetlistFile();
if (!nf) throw new Error('getNetlistFile 返回空，无法读取网表');
const net = JSON.parse(await nf.text());

const components = [];
const errors = [];
for (const key of Object.keys(net.components || {})) {
  const c = net.components[key] || {};
  const props = c.props || {};
  const d = props.Designator;
  if (!d) continue;
  let geo = null;
  try {
    const r = await eda.sch_SourcePrimitiveComponent.get({ projectId: identity.projectId, schematicName: identity.schematicName, pageName: identity.pageName, designator: d });
    if (r.ok) geo = r.value;
    else errors.push(d + ': ' + JSON.stringify(r.error));
  } catch (e) { errors.push(d + ': ' + String(e && e.message || e)); }

  const pinNets = {};
  const map = c.pinInfoMap || {};
  for (const pn of Object.keys(map)) {
    const p = map[pn] || {};
    pinNets[pn] = { name: p.name || '', net: p.net || '' };
  }
  components.push({
    designator: d,
    uniqueId: key,
    device: props.DeviceName || props['LCSC Part Name'] || '',
    primitiveId: geo ? geo.primitiveId : null,
    x: geo ? geo.x : null,
    y: geo ? geo.y : null,
    rotation: geo ? geo.rotation : null,
    mirror: geo ? geo.mirror : null,
    subPart: geo ? geo.subPartName : null,
    pinNets,
    pinGeo: geo ? (geo.pins || []).map(p => ({ n: p.pinNumber, name: p.pinName, x: p.x, y: p.y })) : []
  });
}

// 网络 → 成员列表
const nets = {};
for (const c of components) {
  for (const pn of Object.keys(c.pinNets)) {
    const n = c.pinNets[pn].net;
    if (!n) continue;
    if (!nets[n]) nets[n] = [];
    nets[n].push(c.designator + '.' + pn);
  }
}

// DRC：check(strict, userInterface, includeVerboseError)
// 无参调用只返回布尔，且 strict 下 warning 也算不通过 → 必须用明细模式
let drc = { gate: null, items: [], error: null };
try {
  const items = await eda.sch_Drc.check(true, false, true);
  drc.items = Array.isArray(items) ? items : [];
  drc.gate = await eda.sch_Drc.check(true, false, false);
} catch (e) {
  drc.error = String(e && e.message || e);
}

// 编辑器内置的元件本体级重叠检查（比引脚包围盒准确）
let builtinOverlaps = null;
try {
  const r = await eda.sch_Document.checkComponentOverlaps();
  builtinOverlaps = { checked: r.checkedCount, list: r.overlaps || [], unchecked: r.uncheckedComponents || [] };
} catch (e) {
  builtinOverlaps = { error: String(e && e.message || e) };
}

return { identity, pageName: page.name, pageSize, drc, builtinOverlaps, components, nets, errors };
`;
