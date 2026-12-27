# 你提需求，我来生产 —— 许愿式硬件流水线驾驶舱

> **#嘉立创EDA AI生态热身赛** 参赛项目 · AI Agent 赛道（许愿式硬件开发方向）
> 一段话需求 → AI 确认与出方案 → 嘉立创EDA 自动生成原理图 → 人工卡点审核 → PCB 辅助 → DFM 检查，全流程可追溯。

## 项目简介

硬件工程师在"立项到画板"之间存在大量重复的信息流工作：需求确认、方案调研、器件选型、datasheet 检索、规范核对。本作品把这段流程固化为一条"AI 干活、人拍板"的流水线：

- **六个工位**：需求出方案 → 器件选型 → 原理图绘制 → 仿真验证 → 阻抗/走线计算 → DFM 检查复盘
- **知识库供血**：个人电路模块卡、踩坑复盘、走线规则卡，越用越准
- **人工卡点**：方案、选型、原理图三处强制人工审核，全流程台账留痕
- **EDA 接入**：嘉立创EDA 官方 easyeda-api-skill + Run API Gateway 桥接，AI 通过 WebSocket 直接操作工程

## 当前进度（2026-12-19）

- [x] 技术验证：AI ↔ Bridge Server ↔ 嘉立创EDA 三方握手成功，读写双向打通
- [x] 驾驶舱网页原型 v0.2（项目台账 + 六工位 + 检查清单 + 计算工具）
- [x] **555 练习板原理图闭环**：14 元件 + 全部位号 + 41 根连线 + 11 处 NC，网络归属全量读回校验通过并保存（见 docs/555夜跑记录.md）
- [x] **RK3588 整板 42 页桥接抽取**：产出三份画图规范（原理图绘制 / 芯片模块库 / 主控板布局），见 docs/ 与 eda-bridge/
- [x] **555 模块排版定稿**（2026-12-13）：模块框留白、文字横排正向、网络名唯一化、DRC ONENETNAME 根因破解（折线树 → 单折线画法）
- [x] **PCB 全链路跑通并固化一条命令**（2026-12-12）：`t2_pipeline.mjs` 一条命令完成 导入→布局→布线→DRC→Gerber/BOM/坐标 落盘，15×22mm 板 DRC 0 违规
- [x] **三个可运行测试案例 + 目标验收表**（2026-12-12）：原理图校验 / 端到端 PCB / PCB 布局检查
- [x] **校验能力 T3**（2026-12-14）：`NETFLAG_FACING` 朝向 error 级判定 + `skipped` 语义 + `LABEL_FOLD` 标签折叠检测
- [x] **555 原理图收官 · 全绿**（2026-12-14）：C2 引脚接反修复、GND 栅格清零、R3 换料 C25803(100kΩ) → `layout_lint` / `check_sch` / DRC 全零告警
- [x] **T4 需求卡 schema + 板框三选一**（2026-12-14）：`schemas/requirement-card.schema.json` + `schemas/board_outline.mjs`（DXF / 手填 / 无要求三路），离线测试 37/37
- [x] **T4 BOM 表 schema**（2026-12-19）：`schemas/bom.schema.json`（替代料 / 封装 / 可手焊标记 / 单价区间含起订量）+ `schemas/bom_check.mjs` 校验 CLI（需求卡交叉：成本上限 / 封装下限 / 可手焊），555 样例 BOM 离线测试 36/36
- [x] **T4 方案候选 + 强制卡点 + 定位孔限高区**（2026-12-19）：`solution-candidates.schema.json`（33/33）、`schemas/gates.mjs` 四卡点（38/38）、`pcb_apply_constraints.mjs` 把定位孔 + 限高 8mm 区域落到 PCB
- [x] **T5 增量改版演示**（2026-12-19）：追加需求「改成可调频率」→ R3(100kΩ) 换 RV1(3296W-1-104 可调电阻) → 只动 VCC/DIS → layout_lint 0/0 + check_sch DRC 0/0 → 台账 `docs/增量改版-555-可调频率.md`
- [x] **PCB 缩板重排**（2026-12-19）：24×28mm（原 33×36.8），导入 RV1 → 布局 14/14 → 布线 12/12 → **DRC 0 违规**；2×φ2.5 定位孔 + 限高 8mm 区域；修正 PCB 单位换算（1 mil=0.0254mm）
- [x] **PCB 重排 v2**（2026-12-19）：26×30mm 圆角(R1.5) 板框 + 四角 4×M3 孔；手工紧凑布局；两遍布线（电源/地 0.54mm、信号 0.254mm、45°）→ **DRC 0 违规**
- [x] **easyeda-agent 接入 + 泪滴**（2026-12-19）：导入 connector 并开启外部交互；`pcb teardrop-plan` + `apply` 写入 22 条线形泪滴（10 焊盘）→ **DRC 0 违规**
- [x] **PCB 打磨 v3**（2026-12-19）：安装孔改金属化 GND 圆焊盘 + 发散热焊盘（梅花焊盘）；板框圆角 R1.5→R0.76mm 避让孔焊盘；GND 走线改 90° 直角 + 14 个拐角圆弧泪滴；双面 GND 铺铜（贴合圆角板框内缩 20mil）；50mil 网格 148 个 GND 缝合过孔（孔 12 / 外径 24mil）→ **DRC 0 违规**
- [x] ~~**PCB 打磨 v4**：曼哈顿正交布线~~（用户反馈全 90° 直角不对，已回退）
- [x] **PCB 打磨 v5**（2026-12-19）：恢复上一版 45° 大倒角常规走线；GND 改由双面铺铜 + 150 缝合过孔承载（4 个 GND 焊盘补过孔短引线）；定向微调 DIS/CON/THR 入焊盘与重复线、5V 标准 45° 倒角、清除全部歪斜段（非 0/90/45° 线段=0）→ **DRC 0 违规，acute=0 / nonOrtho=0 / dupSegment=0 / dangling=0**
- [x] **PCB 打磨 v6**（2026-12-19）：等铺铜完全重建后复验，消除 GND 孤岛飞线（J1.B1A12 / EP / 补线过孔 / 3 个缝合过孔）；5V T 接点两侧、THR 底层 T 接点两侧及 THR 顶层直角加圆弧泪滴过渡（5 个填充）→ **DRC 0 违规，floatingIsland=0**
- [x] **PCB 打磨 v7**（2026-12-19）：泪滴按当前实际走线重新生成（29 个 / 25 焊盘），修正与焊盘错位/留缝并加深压入焊盘 → **DRC 0 违规**
- [x] **PCB 打磨 v8**（2026-12-19）：固化 [PCB走线规范](docs/PCB走线规范.md)（焊盘从长轴端部出线、45° 转折，禁止中心斜出）；U1 区域按用户修正的端部出线走线重新规划，重生成泪滴/拐角填充并重建铺铜 → **DRC 0 违规，ERROR=0**
- [x] **easyeda-agent v1.27.0 集成**（2026-12-19）：CLI/daemon + Skill 已装；连接器 `.eext` 待 GUI 导入；方案见 `docs/easyeda-agent-集成方案.md`
- [x] **一键许愿流程 MVP**（2026-12-20）：`schemas/wish_pipeline.mjs` 后端编排（需求卡→方案候选→选型/BOM→强制卡点→原理图/PCB 校验→制造文件导出，人工卡点逐步确认）；`server.js` 新增 `/api/wish/*`；驾驶舱新增「一键许愿」面板；`export_manufacture.mjs` 走官方 API 导出 Gerber/BOM/坐标；CLI `--auto` 实测 6 工位全通过（含真实 EDA 只读校验与导出）
- [x] **42 步进驱动板 V1.2 真实工程落地**（2026-12-22）：原理图 75 器件 + 34 个简单网短引线改实线（网表 57 网/251 脚一致、DRC 3 既有 warn）；PCB 双面 75 件按实测焊盘几何碰撞消解后 FASTER 引擎一次布通（833 段/76 过孔）→ **DRC 0 违规**；导出四层 Gerber/BOM/坐标
- [x] **知识库 + 42 步进驱动板方案**（2026-12-20）：`knowledge/modules.json`（9 张模块卡）+ `knowledge/references.json`（硬创社 STM32F103+TMC2209+CAN/485 开源项目、立创 TMC2209 两层板、张大头 Emm42_V5.0 产品参考）；`schemas/knowledge_base.mjs` 检索；许愿流水线新增工位 0「调研/模块匹配」；新增 42 步进驱动控制板模板（42×42mm、24V、双 CAN 手拉手、UART、0.96 OLED、BOM 33 行 ¥29.66~54.17），实测自动跑通至工位 5（待建 EDA 工程，不假绿）
- [x] **42 板四层叠层**（2026-12-20）：需求卡 schema 支持 `stackup`；42 板按 L1 信号 / L2 完整 GND（不分割）/ L3 电源走线可走信号 / L4 信号，顶底层铺 GND+缝合过孔；方案候选新增 pcb 方向（四层 selected / 两层 rejected）；网页补齐叠层结构展示、电源树/接口电平、方案成本与关键料、「填入示例」按钮
- [x] **42 步进驱动板 PCB 重排 · 重布线 · 内层地平面 · DRC 0**（2026-12-27）：四角 M3 孔 + 挪 7 件、F1 换贴片 PTC（SMD1812-300C-30V）、OLED1 换 0.42 寸 4P 排母、U3 翻面、网表同步 → FASTER autoroute-1（843 线/81 过孔）→ 6mil 规则离线重布 6 NC（+360 段/+15 过孔）→ 微调 3166 过孔 → **DRC 0 违规**；Inner1 整板 GND 实心铺铜后 DRC 仍 0（1161 线/91 过孔/1 铺铜）；导出四层 Gerber(18 文件含内电层 G1/G2)/BOM/坐标，`pcb_check` error 0 / warn 11、`pcb_layout_check` OK；规范升 v4.23（§6 +4 行 PCB 结论、P69 换件法、O62/O63）
- [ ] T6 模块库闭环（block schema + 首批 5 个模块）
- [ ] 多模型厂商实测记录（≥1 家，挑战多家兼容性加分）
- [ ] 演示视频

> 详细按日记录见 docs/进度日志.md；每次换机的断点续做指引见 eda-bridge/README.md。

## 运行（网页驾驶舱）

```bash
# 需 Node.js 18+
node server.js        # http://127.0.0.1:8780
```

打开页面「**一键许愿**」：输入一句需求（首版内置 555 呼吸灯板规则模板）→ 选择模式 → 开始许愿。
默认**全自动 + 异常介入**：AI 自动审批各工位一路跑到制造文件导出（需求卡 → 方案候选 → 选型/BOM → 强制卡点 → 原理图/PCB 校验 → 制造文件导出），只在异常时停下等你确认（需求未命中模板 / 成本接近预算 90% / 卡点或 DRC 不通过 / EDA 未连接 / 导出失败）；也可选**向导模式**逐步人工确认。EDA 未连接时诚实标「阻塞」不假绿。
产物落在 `wish-runs/<runId>/`（需求卡 / 方案候选 / BOM / out/gerber.zip+bom.xlsx+pos.xlsx）。

命令行等价用法（`--auto` 自动确认人工卡点）：

```bash
node schemas/wish_pipeline.mjs --wish "Type-C 取电 + 锂电充电 + 555 呼吸灯，26×30mm，成本≤15元" --auto
```

制造文件单独导出（走官方 ManufactureData API）：

```bash
node eda-bridge/scripts/export_manufacture.mjs --out eda-bridge/pcb-out
```

## 运行（EDA 桥接）

```bash
# 前置：嘉立创EDA 专业版 V4.x + Run API Gateway 扩展（勾选允许外部交互）
cd easyeda-api && npm install
node scripts/bridge-server.mjs   # 端口 49620-49629 自动选择
```

## 文档索引

- docs/路线图.md —— **十站全链路路线 + 量产生命周期 L0-L4 + 本项目边界（主线，先读这个）**
- docs/行程表.md —— **进度看板、里程碑验收标准、多会话并行协作规则**
- docs/报名-项目目标简述.md —— 立项目标（验收基准）
- docs/555夜跑记录.md —— AI 自动放置器件全过程与踩坑记录
- docs/规则汇总.md —— 赛事规则要点与自查清单
- docs/进度日志.md —— 按日开发记录
- docs/增量改版-555-可调频率.md —— T5 增量改版台账（改了什么 / 为什么 / 验证结果）
- docs/easyeda-agent-集成方案.md —— 开源 easyeda-agent 能力层集成方案与安装状态
- docs/原理图绘制规范-RK3588整板.md —— 从 42 页整板图提炼的画图规范
- docs/原理图绘制规范-实战定稿.md —— **42 板 v4.23 样板提炼的实战绘图规范（布局/符号/导线/文本/清理/API 坑，经验指南，持续归并）**
- docs/芯片模块库-RK3588.md —— 42 型号分类模块库
- docs/布局规范-主控板.md —— 主控板布局与外围电路规范
- eda-bridge/README.md —— 桥接工作区断点续做说明（启动方式 / API 坑位表 / 555 重画方案）
- schemas/ —— 需求卡 schema / 板框三选一 CLI / BOM 表 schema 与校验 CLI（`bom_check.mjs`）

## 关于 eda-bridge/data 的数据范围

`eda-bridge/` 是桥接"看见"嘉立创EDA 工程后再提炼规范的工作区。其中 `data/` **只保留聚合统计结果**（元件/网络/阻容分类统计、芯片清单、页清单），**不包含**参考工程（立创·泰山派 RK3588）的完整网表与逐页图元明细——那属于第三方设计的完整复制，与本赛事「不得侵犯第三方知识产权」的要求冲突，故不入库。需要的同学可用 `eda-bridge/scripts/` 下的脚本在自己环境重新抽取。


## 测试案例（3 个，均只依赖官方 CLI，5 分钟内跑完）

前置：嘉立创EDA 专业版已打开目标工程。

1. **原理图校验**：`node eda-bridge/scripts/check_sch.mjs --save`
   输出 error/warn 清单与退出码（0=无 error / 1=有 error / 2=环境不通）
2. **端到端 PCB**：`node eda-bridge/scripts/t2_pipeline.mjs --pcb <pcbUuid> --width 15 --height 22`
   原理图 → 导入 → 布局 → 布线 → DRC → Gerber/BOM/坐标 全部落盘（实测 555 板：布局 14/14、DRC 0 违规）
3. **PCB 布局检查**：`node eda-bridge/scripts/pcb_check.mjs --pcb <pcbUuid>`
   结构化输出板框/间距/布局问题清单

补充：`node eda-bridge/scripts/layout_lint.mjs --save` 为原理图布局规则检查（15 条规则 + skipped 语义，详见 eda-bridge/LAYOUT-ALGORITHM.md 第十三节）。

离线测试（不依赖 EDA / 网络）：`node schemas/test_board_outline.mjs`（37 项）、`node schemas/test_bom.mjs`（36 项）。

## 许可

MIT（待按赛事要求最终确认）
