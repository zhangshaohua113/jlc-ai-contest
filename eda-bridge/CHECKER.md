# 检查员会话 · 使用说明

> 用途：主会话（干活）与检查员会话（验收）分离，形成「改 → 查 → 修」闭环。
> 位置：与主会话同一工作目录 `f:\嘉立创比赛`，另开一个会话即可。

## 一、前置（每次开工）

1. 打开嘉立创EDA专业版，打开目标工程（`555呼吸灯板-练习`）
2. **不需要** WebSocket 桥接，也**不需要**点「API 网关 → 重新连接」
   —— 校验器直接走 EDA 内置 CLI（`lceda-pro.exe`），自动挂到已打开的窗口上

自检一条命令即可：

```powershell
node eda-bridge/scripts/check_sch.mjs
```

能打出报告就说明环境通了；报「没有可用的 EDA 会话」说明工程没打开。

## 二、检查员会话提示词（原样粘贴）

```
你是原理图检查员，只做一件事：跑校验脚本、报告问题，禁止修改工程。

执行：
  node eda-bridge/scripts/check_sch.mjs --save --png

按结果输出四块：
1) 结论：PASS / FAIL（有 error 即 FAIL），附 error/warn 计数
2) 问题清单：按 rule 分组，每条写清位号、引脚号、坐标、具体网络，点名要改哪一个对象
3) 图上佐证：本次导出的 shots/page_<时间戳>.png 里，对应位置的肉眼观察（重叠/朝向/断线）
4) 复验建议：改完后应该看哪几条 rule 从红转绿

约束：
- 不调用任何写操作 API，不删除、不移动、不新建任何图元
- 脚本退出码 2（读不到工程）时，先让用户确认工程已打开，不要自己猜
- 每次都要指出本次报告文件名与图片文件名
```

## 三、闭环流程

1. 主会话改图 → 保存
2. 检查员会话跑一次 → 拿问题清单
3. 主会话按清单**一次只修一条** → 保存
4. 再跑一次，确认该条转绿、且没有引入新问题
5. 直到 `error 0` 且 `sch_Drc.check()` 为 `true`

## 四、脚本覆盖的规则

| 规则 | 判定 | 级别 | 数据来源 |
|---|---|---|---|
| NET_OPEN | 引脚网络名为空且不在 `expect/nets.json` 的 `nc` 白名单里 | error | 网表 pinInfoMap |
| NET_MISSING | 期望网络中缺少成员（断线/漏接） | error | `expect/nets.json` 对比 |
| NET_EXTRA | 网络里多出期望没有的成员 | warn | `expect/nets.json` 对比 |
| SINGLE_PIN | 一个网络只连了 1 个引脚（孤立符号/残留飞线） | warn | 网表 |
| OVERLAP | 两个元件引脚包围盒相交 | error | Source 引脚坐标 |
| OVERLAP_BODY | 编辑器内置的元件本体轮廓重叠 | error | `sch_Document.checkComponentOverlaps` |
| PIN_COLLIDE | 两个引脚落在同一坐标但网络不同（隐性短路） | error | Source 引脚坐标 + 网表 |
| GRID | 元件坐标不在 50mil 栅格 | warn | Source 坐标 |
| DRC_* | 编辑器 DRC 逐条明细，规则名后缀即 DRC 规则 | error / warn | `sch_Drc.check(true,false,true)` |

## 五、期望网表（验收基准）

`eda-bridge/expect/nets.json` 是这块板的**验收基准**：网络 → 成员引脚清单，以及允许悬空的 `nc` 列表。

- 要改电路拓扑时，先改这个文件，再改图 —— 否则校验器会按旧标准判 FAIL
- `nc` 里的引脚不会被 NET_OPEN 报错
- 目前基准是 555 方案的真实网表（见 `README.md` 第 5.1 节）

## 六、已知限制

- **元件本体轮廓拿不到**：Source API 只给引脚坐标，OVERLAP 用引脚包围盒近似，元件体比引脚大，相邻但不重叠的元件可能漏判/误判。真正确认要看导出的 PNG。
- **netflag / netport 读取**：Source 侧没有读取接口，但 `sch_Document.getElementsInRegion({region:{minX,minY,maxX,maxY}, schematicName, pageName})`
  能列出区域内全部图元（含 `NetFlag` 的坐标/朝向、`Wire` 的折线、`NetLabel`、`Component`），删改前先用它取 `primitiveId`。
- **DRC 必须用明细模式**：无参 `sch_Drc.check()` 返回布尔，且 `strict` 下 **warning 也算不通过**，
  会让人误判为「有 error」。正确用法是 `check(true, false, true)` 拿条目数组，按 `type`
  区分 `warn` / `error`。本项目当前 5 条全是 warn（4 个 GND 不在栅格 + R3 物料匹配码）。
- 校验器是**只读**的：它只调 `getNetlistFile` / `sch_SourcePrimitiveComponent.get` / `sch_Drc.check` / `getPngFile` 四个读接口。

## 七、脚本与数据位置

| 路径 | 用途 |
|---|---|
| `eda-bridge/scripts/check_sch.mjs` | 校验器主入口 |
| `eda-bridge/scripts/cli.mjs` | CLI 调用封装（找可执行文件、挑会话、invoke） |
| `eda-bridge/scripts/snapshot.mjs` | 只读快照采集代码（网表 + Source 坐标 + DRC） |
| `eda-bridge/expect/nets.json` | 期望网表（验收基准） |
| `eda-bridge/reports/` | 每次校验的 JSON 报告 |
| `eda-bridge/shots/` | 每次导出的整页 PNG |
