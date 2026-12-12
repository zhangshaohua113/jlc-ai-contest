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

## 四、实测记录（2026-12-12，blank 测试工程）

在 `pcb-api-test-*` 空白工程里逐步执行，全部通过：

| 步骤 | 调用 | 结果 |
|---|---|---|
| 建工程 | `dmt_Project.createProject(name, ...,'eprj3')` | ✅ 返回 projectUuid，`waitForReady:true` |
| 切工程 | `dmt_Project.openProject(uuid)` | ✅ 返回 true |
| 建板子 | `dmt_Board.createBoard()` | ✅ **无参即自动生成一对 原理图+PCB 并关联**（Board2 → Schematic2 + PCB2） |
| 打开 PCB | `dmt_EditorControl.openDocument(pcbUuid)` | ✅ 返回 tabId `{pcbUuid}@{projectUuid}` |
| 等文档就绪 | `waitForDocumentReady(pcbUuid)` | ✅ **必须传 uuid 或 tabId**，不传报"必须为非空字符串" |
| **建板框** | `pcb_PrimitivePolyline.create('', 11, polygon, 0.25, false)` | ✅ 成功。**板框 = 板框层(layerId=11)的闭合折线**，无专用 API |
| 缩放验证 | `pcb_Document.zoomToBoardOutline()` | ✅ |
| DRC | `pcb_Drc.check()` + `getDrcResult()` | ✅ `{state:'passed', totalCount:0, failedItems:0, violations:[]}` —— **结构化，非布尔** |
| 自动布局 | `pcb_Document.autoLayout()` | ✅ `{success:false, totalComponentsCount:0, failedComponents:[]}` —— 空板无器件，签名可用 |
| 自动布线 | `pcb_Document.autoRouting()` | ✅ `{success:true, totalNetsCount:0, failedNets:[], duration:208}` |
| Gerber 导出 | `pcb_ManufactureData.getGerberFile()` | ✅ File 对象，`application/zip`，**8156 字节**，可 `arrayBuffer()` 读出 |
| BOM 导出 | `getBomFile()` | ✅ xlsx，6606 字节 |
| 坐标导出 | `getPickAndPlaceFile()` | ✅ **xlsx（不是 CSV）**，6658 字节 |

### 5.1 板框的正确建法（原以为未知，已解决）

```js
const pts = [0,0, 'L', 50,0, 50,30, 0,30, 0,0];        // mm，矩形 50×30
const poly = eda.pcb_MathPolygon.createPolygon(pts);
const pl = await eda.pcb_PrimitivePolyline.create(
  '',                       // net 空
  EPCB_LayerId.BOARD_OUTLINE, // 11
  poly,
  0.25,                     // 线宽
  false                     // 不锁定
);
```

要点：
- `EPCB_LayerId.BOARD_OUTLINE = 11`，板框本质就是这一层的闭合折线
- `'L'` 是直线段指令，点串格式 `[x1,y1,'L',x2,y2,...]`，结尾要回到起点才算闭合
- 单位按文档默认（本次按 mm，50×30 生效）

### 5.2 ⚠️ 唯一的环境限制：导出文件无法在 CLI 下落盘

`sys_FileSystem.saveFile(fileData, fileName)` 官方标注 **notRecommendedFor: cli —— "会弹保存对话框，CLI 无法交互"**。
实测在 `invoke` 里调用不会抛错，但也不会产生文件（静默失败）。

**结论**：
- 能拿到文件：`getGerberFile` / `getBomFile` / `getPickAndPlaceFile` 都返回可读 `File` 对象
- 落盘只有两条路：
  1. 在**有界面的**环境（浏览器/Electron 渲染进程）里调 `saveFile`，走下载
  2. 把 File 转 base64 通过 invoke 返回，由 Node 侧写盘（大文件需分片）
- **流水线设计要据此调整**：导出工位不能假设 CLI 能直接写盘

### 5.3 未测项

| 项 | 原因 |
|---|---|
| `pcb_Document.importChanges`（原理图→PCB） | 测试工程原理图为空，无器件可导。需等 T2 的真实目标板 |
| 自动布局/布线的**实际质量** | 空板无器件，只能验证签名。质量需真实板评估 |
| `getAllProjectsUuid()` | 实测返回空数组 `[]`，与文档描述不符，原因未明（当前工程信息正常可读） |

## 五、T2 真实板实测（555 呼吸灯板，2026-12-12）

用 555 工程的空 PCB1 跑完整链路，**最终 DRC 零错误**。

| 步骤 | 参数/写法 | 结果 |
|---|---|---|
| 导入原理图 | `pcb_Document.importChanges(undefined, true)` | ✅ 14 器件全部导入 |
| 板框 | `pcb_PrimitivePolyline.create('', 11, poly, 10, false)`，坐标 `5000×4000` | ✅ 50×40 mm |
| 自动布局 | `pcb_Document.autoLayout()` | ✅ 14/14 成功，7.5 s |
| 自动布线 | `pcb_Document.autoRouting()` | ✅ 9 网络布通 8，失败 1（OUT），20.9 s |
| DRC | `check()` + `getDrcResult()` | ✅ **state=passed，totalCount=0** |
| Gerber | `getGerberFile()` | ✅ zip，**48,620 字节** |
| BOM | `getBomFile()` | ✅ xlsx，7,593 字节 |
| 坐标 | `getPickAndPlaceFile()` | ✅ 8,338 字节 |

### 5.1 三个致命坑（都已实测确认）

**坑 1 · PCB 坐标单位是 0.01mm，不是 mm**

器件 C1 实测位置 `x=2124.23`，按 mm 理解是 2.1 米。正确换算是 0.01mm → 21.24mm。

代价：我第一次按 `50×40` 建板框，实际只有 **0.5mm × 0.4mm**，器件全在框外，
自动布线 9 个网络**全部失败**，DRC 30 条 `No Connection`。

正确值：50mm × 40mm → **`5000 × 4000`**。

> 通用规则：`mm 数值 × 100 = API 坐标值`。

**坑 2 · `importChanges` 在 CLI 下必须 `force=true`**

```js
await eda.pcb_Document.importChanges(undefined, true);   // 正确
await eda.pcb_Document.importChanges();                  // 返回 true 但什么都没导入
```

官方 remarks 写明：`force` 默认 false 时"导入前需要用户确认"，返回 true 仅表示
**已发起确认流程**，不代表已应用。CLI 无交互，等于空转。

**坑 3 · `invoke` 默认 60 秒硬超时**

自动布局在 14 器件上要 300 秒（首次）、重建板框后 7.5 秒；自动布线约 21 秒。
默认超时必然 `REQUEST_TIMEOUT`，且**代码不会中断、可能仍在跑，结果被丢弃**。

必须加：`--timeout 600000`（上限 24 小时）。

### 5.2 一个未解的小问题

自动布线 `successNetsCount: 8 / totalNetsCount: 9`，失败网络 `OUT`。
DRC 却是 `passed`、0 违规。说明 OUT 可能是单端网络（只有一个焊盘），
布线引擎记为"失败"但 DRC 不视为错误。待 T3 核实。

另：`autoLayout` 返回 `totalComponentsCount: 0` 但 `successComponentsCount: 14`，
该字段疑似未正确回填，不能作为判断依据。

### 5.3 板框最小化实测（三轮收敛）

| 轮次 | 板框 | 布局 | 布线 | DRC | 器件实际占用 |
|---|---|---|---|---|---|
| 1 | 50×40 mm | 14/14 | 8/9 | passed | 竖直条，X 仅 7mm |
| 2 | 25×32 mm | 14/14 | 8/9 | passed | 11.8 × 18.2 mm |
| **3** | **15×22 mm** | 14/14 | 8/9 | **passed** | **9.8 × 10.3 mm** |

**结论：15 × 22 mm 是可行下限**（含 Type-C + 电池座 + 2 颗 IC + 7 颗阻容）。

方法：每轮先 `clearRouting()` → 删旧板框 → 建新板框 → `autoLayout()` → `autoRouting()` → DRC。
三轮全部 DRC 零错误，说明缩板本身不会引入违规。

再往下压的风险：X 跨度 9.8mm 已接近 Type-C 连接器本体宽度（9mm），继续压缩会迫使
布局引擎把器件叠在一起或溢出板框。

### 5.4 ⚠️ 自动布局引擎不懂工程规则

实测三轮，`autoLayout` 只做**几何紧凑排列**，不包含任何电气/工艺约束：

| 专业规范 | 自动布局是否遵守 |
|---|---|
| 去耦电容紧贴 IC 电源引脚（<2mm） | ❌ 随机摆放 |
| Type-C / 排针靠板边，对准外壳开孔 | ❌ 摆在中部 |
| 电源路径短且加宽 | ❌ 与信号线同宽 |
| 晶振/MCU 分区、模拟数字隔离 | ❌ 无分区概念 |
| 测试点、丝印位号朝向 | ❌ 无 |

**含义**：自动布局只能当"初稿"，要出可制造的设计还得叠加规则检查。
这部分需要我们自己实现（参考 easyeda-agent 的 `layout-score` 五维度思路），
或作为 T3 的人工复核项。

### 5.5 结论

**「原理图 → PCB → 自动布局 → 自动布线 → DRC → 制造文件」全链路已在真实板上跑通。**
官方 PCB API 完全够用，无需任何第三方工具。

---

## 六、下一步实测清单（按优先级）

1. 新建 PCB 页（`dmt_Pcb.createPcb`），确认能拿到 `getCurrentPcbInfo`
2. 板框：试 DXF 导入或图元绘制，确认能按给定长宽成框
3. `importChanges` 从 555 原理图导入，确认网表一致
4. `startAutoLayout` 作业跑一次，看质量与耗时
5. `startAutoRouting` 作业跑一次
6. `checkDetailed` 拿 DRC 明细
7. `getGerberFile` / `getBomFile` / `getPickAndPlaceFile` 各取一次，确认文件可用
8. 全程只在一个**新建的测试工程**里做，不碰 555 与 RK3588
