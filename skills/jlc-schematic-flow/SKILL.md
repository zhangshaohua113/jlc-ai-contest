---
name: jlc-schematic-flow
display_name: 原理图规则驱动画图（先读规则·封板归档）
display_name_en: Rule-driven schematic drawing with module sign-off
description: 嘉立创 EDA 专业版画/改原理图（42 步进驱动板及同类板）的固定工作流：先按《原理图绘制规范-实战定稿》§0.1 读规则并交 12 项预检单，再动 EDA 工具；收工过 DRC/网表/lint/测试门禁；用户认可某模块后按 §0.2 封板归档（写 §3.x 样板+续 §9 总账+冻结 JSON/实拍+推送）。当用户提到改原理图、调布局、改标注、TMC/晶振/CAN/电源区、看图提意见、美观优化、或"模块可以了/封板/入库"时触发。
description_zh: 把"用户提意见→只改该模块→过门禁→用户点头→写入规范冻结基线"做成固定闭环，避免画完再读规则返工。触发词：原理图、schematic、改标注、端口太近、排版美化、模块可以了、封板、规范定稿、预检单。
description_en: Fixed loop for schematic edits in EasyEDA Pro — read the spec first, output a 12-item preflight sheet, edit only the target module, pass DRC/netlist/lint gates, then archive the module into the spec when the user approves.
examples_zh:
  - "TMC 右侧这几个标注离器件太远，往近缩一下"
  - "这个模块可以了，按规范封板入库"
  - "帮我把限位块右边那堆器件居中一点"
examples_en:
  - "The TMC right-side labels are too far from the parts, tighten them and archive the module"
  - "Run the schematic preflight and update the spec after my sign-off"
version: 1.0.0
author: 少华 / WorkBuddy
agent_created: true
---

# 原理图规则驱动画图（先读规则 · 单模块闭环）

## 适用
嘉立创 EDA 专业版（lceda-pro CLI / invoke，原理图页 Schematic1/P1，工程 `42步进电机驱动控制板.eprj3`）上**改现有原理图或画同类新模块**。
不适用于纯 PCB 布线、纯文档任务。

## 依据（单一事实来源，先读再动）
仓库 `jlc-ai-contest`（本机 `D:/嘉立创比赛/jlc-ai-contest`）内：
- 规范：`docs/原理图绘制规范-实战定稿.md`（§0.1 开图协议 / §0.2 封板协议 / **§0.3 通用画法模式库 P1–P63（主入口：按情境查画法，不按模块；A 摆放/B 走线/C 旗标/D 标签/E 标注/F 引脚与工序/G 接地排序/H 版块形态/I 建线脚本 API/J 验收红线/K 标注默认位·整块居中·同构复刻·改造收尾·线长原则 P63，含覆盖对照表，全文规则都有 P 号）** / §1–§7 做法与坐标（§3.x 是实例区，§7 只列现行 v4.14 坐标）/ §8 美化方法论 / §9.1 优化总账 O1–O55 / **§9.2 被取代·作废画法 S1–S20（禁止照画）**）
- 流程图：`docs/assets/原理图工作流.svg`
- 实拍：`eda-bridge/shots/`；设计数据：`eda-bridge/designs/42-sch-wires-a2.json`、`42-stepper.json`（schLayout）
- 操作坑：规范 §6；临时脚本习惯放 `.workbuddy/tmp/v3/`

## 强制执行顺序（不许跳步、不许先动工具再读）

1) **接单定界**：先说是哪个模块、范围、不动区。
2) **读规则（按"情境"读，不按模块名读）**：先读规范 §0.3 模式库 P1–P63（A–K 十一组，覆盖全部规则：§1–§8 每条规则都有 P 号，没 P 号=未入库）——把手上这张图拆成一个个情境、对上 P 编号 → 再读 §0.1 预检单 + §8.1 症状表；然后拿最像的 §3.x 实例校准坐标（电源 §3.2 / 晶振 §3.3 / 芯片右侧 §3.4 / 芯片左侧 §3.5 / 标注 §3.7 / CAN §3.8 / OLED 双线直连 §3.9 / 双路光耦 §3.10 / 全线压缩收框 §3.11——只是例证）+ 扫 **§9.2 被取代画法（S1–S20，禁止照画）** 与 §9.1 标 🔁 的行。**记情境、不记模块名：换任何电路都按 P 编号套。**
3) **交预检单**：12 项逐条写 适用/不适用/例外，贴在回复里（模板见 §0.1）。
4) **量现状**：`node .workbuddy/tmp/v3/dump_snap.mjs` → `snap_now.json` 量 bb/字宽/引脚/合并线；目标数值只用 5 栅格或 10 整数倍。
5) **改/画**：`dump wires[]` 先查合并长线；删旧建新；`create(pts,'NET')` 新线标签落中点要再 `modify` 到端点；netflag 只能 delete+createNetFlag；改器件勿重复移属性；每批 5~8 个写操作、顺序 await、禁用 setTimeoutTimer；保存 `sch_Document.save()` timeout ≥60000。
6) **收工门禁**：DRC（仅既有 2 warn ATTRMATCHCODE）/ 网表 57 网 251 脚 issues 0 / `node eda-bridge/scripts/layout_lint.mjs --save`（error 0、warn 不超基线 7（v4.14 多 1 条有意隐藏内部网名的 NO_NAME_NET）、info 约 49）/ 四测 `node schemas/test_board_outline.mjs` 等 37/36/33/38 / 渲染整块+局部特写逐张看遮挡。
7) **交图**：贴实拍，说清改了哪几处、数字多少、为什么；问一句"这块可以的话我就封板入库"。
8) **封板归档（用户点头后立即做，不需再问）**：按 §0.2 五件套——**先把本轮做法抽成 §0.3 新 P 行（情境→通用画法→阈值，换电路也能用），再把坐标/原话写进 §3.x 实例区（标题标适用情形+P 编号；旧画法删出正文→抽 §9.2 续 S 行）**、续 §9.1 总账新行（O51…）、冻结实拍与 JSON 版本（`gen_v4xx.mjs` 重建 + 刷新 schLayout）、写验证数字、commit + 双推（GitHub 失败可 `git -c http.version=HTTP/1.1 push origin master`）+ 进度日志 + 三层记忆。§7 只保留现行坐标总表（作实例速查）。

## 红线（美观不能换的）
- 网表逐脚一致（57/251 issues 0）；不新增 DRC/lint 告警（结构必需 OB2 外环与 5 处指定保留除外）。
- 不缩字号（fontSize:null）、不藏跨模块网名 stub、不删 NC 叉（20 脚：U1.2/3/4/20/21/22/27/28/29/38/39/40/41/45/46、U2.11/12/25、U4.5、U8.3）。
- 关键坑速记：`Pin.modify({noConnected:true})` 会把 y 变号（用 `toAsync()+setState_NoConnected(true)+done()`）；`createNetFlag` 入参 rot 与存储相反；同工程只留一个 CLI 会话；新对象落 5 栅格；`delete([id])` 偶发 false 不删 → 传对象 `delete(f)`；带网名新线标签落中点须再 modify 到线端。
- v4.11 通用约束（已入 §3.8 / §8.1）：上拉/终端电阻贴脚直连（引脚一条直线进电阻，GND 上翻背离导线）；标签被旁线挡时**挪线不挪标签**；芯片距目标过远整体平移芯片（目标为不动区）；并排接口外环相对连接器中心上下对称（±40）。
- v4.12–v4.13 通用约束（已入 §3.9 / §3.10 / §0.3 K 组 P56–P62 / §8.1）：**网络标签默认贴线上方**（仅上方有遮挡才放线下；两线隔 10 可夹放）；**模块居中=内容包围盒对框左右留白成对相等、上下成对相等**（整块按 5 栅格平移，孤件小列另上齐主芯片）；**同构双通道下侧完全复刻上侧**（空间不够上侧整行上移让位）；带名 stub 是否外引**查网表是否跨模块**；旋转电阻会换脚号（R2 定 r90）+ 挪位后标注重设 al8/al2；**Wire.modify({line}) 成功后 net 被清空**→另起一次 invoke `modify({net})` 补回，导线 id 被编辑器重排时**整块删掉按最终坐标 create 重建**。

## 成功判据
同类模块新板 0~1 轮用户意见即通过；每轮结束规范文档比上一轮更全（§0.3 续 P 行、§8.1 补症状、§9 续行、§3.x 换实例、§7 换速查）。**检验标准是"可迁移"：换一块完全不同的新电路，按 §0.3 的情境表也能画出同样的水准，而不是只有回到原模块才会画。**

- v4.14 通用约束（已入 §0.3 P63 / §3.11 / §8.1）：**线长原则——在不打架（不压字/不交叉/贴异网≥20）前提下取"适当距离"即可，能短不长，太长既占空间又不美观**；模块可整块压缩（接口/下游组平移靠拢，长线按新坐标重建）→ 按 P57 重居中 → **框右缘收到内容右缘+45 左右**（本板 OLED 555/limit 470/TMC 730/CAN 800/dbg 580）；电源母线/去耦/外环等拓扑必需长线保留。
  收尾 API 注意：批量删对象超限或超时会让会话只读异常 → 先 save，再 `session close --destroy` + `open --no-headless` + 等 7s + 激活；`Component.delete(id)` 返回 false 可能是异步生效（dump 复查）；`Wire.create` 连续建同网线段会自动合并为单个多段图元；`create(pts,net)` 的可见网名可用 `Attribute.modify(aid,{x,y,valueVisible:false})` 隐藏（`Attribute.delete` 恒 false）。
