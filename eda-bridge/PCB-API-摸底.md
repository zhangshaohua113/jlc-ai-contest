# PCB 能力摸底报告（2026-12-12）

> 方法：`lceda-pro doc api --search/--class-name`，只读查询官方 API 文档，未改动任何工程。
> 客户端：嘉立创EDA专业版 **4.1.128**（要求 4.1.70+ ✓）

## 结论

**官方 API 已内置完整的 PCB 链路：导入变更 → 自动布局 → 自动布线 → DRC 明细 → 生产资料导出 → 下单。**
PCB 这条路不需要依赖任何第三方工具（含 easyeda-agent）。

## 一、核心链路（callPath → 方法）

### 1. 原理图 → PCB

| 方法 | 说明 |
|---|---|
| `pcb_Document.importChanges` | **从原理图导入变更**（public，非 beta） |

### 2. 布局

| 方法 | 说明 |
|---|---|
| `pcb_Document.autoLayout` | 自动布局（同步） |
| `pcb_Document.startAutoLayout` | 以**作业模型**启动（异步，可查进度/取消/看日志） |
| `pcb_Document.importAutoLayoutJsonFile` | 导入外部引擎的布局 JSON |

### 3. 布线

| 方法 | 说明 |
|---|---|
| `pcb_Document.autoRouting` | 自动布线（同步） |
| `pcb_Document.startAutoRouting` | 作业模型启动 |
| `pcb_Document.importAutoRouteJsonFile` / `importAutoRouteSesFile` | 导入外部布线结果 |
| `pcb_Document.clearRouting` | 清除布线（重来用） |
| `pcb_Document.fanout` | 批量扇出 |
| `pcb_Document.getRatlines` | 分页读取飞线 |

配置类：`IPCB_AutoRoutingProps`、`IPCB_AutoRouteEngineConfig`（极速引擎）、
`IPCB_AutoRouteNetClass`、`IPCB_AutoRoutePairClass`、`EPCB_AutoRoutingCornerStyle`、
`EPCB_AutoRoutingOptimization`、`EPCB_AutoRoutingExistingPrimitiveMode`

### 4. 作业管理（异步必备）

`getAutoJobStatus` / `cancelAutoJob` / `getAutoJobLog`，配套 `IPCB_AutoJobProgress`、`IPCB_AutoJobSnapshot`。

### 5. DRC

| 方法 | 说明 | 价值 |
|---|---|---|
| `pcb_Drc.check` | 执行检查（beta） | 基础 |
| **`pcb_Drc.checkDetailed`** | **执行并返回展平明细** | ⭐ 解决"只有布尔"的老问题 |
| **`pcb_Drc.getDrcResult`** | **读取最近一次结果** | ⭐ 不重复跑 |
| `getDrcResult` 配套 | `IPCB_DrcResult`、`IPCB_DrcViolation` | 结构化违规项 |

规则体系（全部 beta）：规则配置增删改查、网络规则、网络-网络规则、区域规则、
网络类、差分对、等长网络组、焊盘对组及其最短线长。

### 6. 生产资料（`pcb_ManufactureData`）

| 方法 | 产出 |
|---|---|
| `getGerberFile` | **Gerber 制版文件** |
| `getBomFile` | **BOM** |
| `getPickAndPlaceFile` | **坐标文件** |
| `getNetlistFile` | 网表 |
| `getDxfFile` | DXF（可反向喂给结构设计） |
| `getTestPointFile` | 测试点报告 |
| `getIpcD356AFile` / `getIpc2581CFile` / `getOpenDatabaseDoublePlusFile` | IPC-D-356A / IPC-2581C / ODB++ |
| `getPdfFile` / `get3DFile` / `get3DShellFile` | PDF / 3D 模型 / 3D 外壳 |
| `getManufactureData` | **一键导出制造文件** |
| `placePcbOrder` / `placeSmtComponentsOrder` / `placeComponentsOrder` | **直接下单** |

### 7. 事务与回滚（增量改版的关键支撑）

`beginCommandGroup` / `commitCommandGroup` / `rollbackCommandGroup` /
`undoLastCommandGroup` / `redoLastCommandGroup`

→ 改版时把一批操作包进命令组，出错可整体回滚，这正是"精准增量改版"要的原子性。

### 8. PCB 管理（`dmt_Pcb`）

`createPcb` / `modifyPcbName` / `copyPcb` / `getPcbInfo` / `getAllPcbsInfo` /
`getCurrentPcbInfo` / `deletePcb`

## 二、三个超出预期的发现

1. **官方自带自动布局 + 自动布线引擎**，还有"极速引擎"配置项和拐角风格、优化优先级等参数。
   原以为要借 easyeda-agent，实际它很可能只是包装了这些官方接口。
2. **DRC 有明细接口**（`checkDetailed` / `getDrcResult`），不再是"只返回 true/false"。
   原理图侧当时只有布尔，PCB 侧反而完备。
3. **能直接下单**（`placePcbOrder` 等），打样流程可以一键触达。

## 三、风险与未知

| 风险 | 说明 | 应对 |
|---|---|---|
| 绝大多数是 `beta` | 接口签名可能变 | 所有调用集中在适配层，便于改 |
| 自动布线质量未知 | 自动布线通常不如手工 | 先跑通再看质量，不行就只做布局辅助 |
| 板框创建方式未确认 | 只找到 `zoomToBoardOutline`（缩放）和 `ESYS_ImportProjectBoardOutlineSource`（导入来源），没有直接的"建板框"方法 | 板框本质是特定层的闭合线，试用图元 API 画，或用 DXF 导入 |
| 当前工程无 PCB 页 | 555 工程只有原理图 | 首次实测需新建 PCB |

## 四、下一步实测清单（按优先级）

1. 新建 PCB 页（`dmt_Pcb.createPcb`），确认能拿到 `getCurrentPcbInfo`
2. 板框：试 DXF 导入或图元绘制，确认能按给定长宽成框
3. `importChanges` 从 555 原理图导入，确认网表一致
4. `startAutoLayout` 作业跑一次，看质量与耗时
5. `startAutoRouting` 作业跑一次
6. `checkDetailed` 拿 DRC 明细
7. `getGerberFile` / `getBomFile` / `getPickAndPlaceFile` 各取一次，确认文件可用
8. 全程只在一个**新建的测试工程**里做，不碰 555 与 RK3588
