# EDA 桥接 —— 断点续做说明

> 本目录记录 2026-12-11 白天的工作进度。换电脑后读这一份即可接着做。

## 1. 目标与当前状态

**目标**：用 API 桥接"看见"嘉立创EDA专业版里打开的 RK3588 整板原理图（42 页），提炼画图规范；并把这套规范应用到 `555呼吸灯板-练习` 工程上，把 flash 模型画歪的图改规范。

**已完成**
1. 桥接打通，RK3588 全 42 页数据全量抽取落盘（见 `data/`）
2. 产出两份文档（在上一级 `docs/`）：
   - `原理图绘制规范-RK3588整板.md`
   - `芯片模块库-RK3588.md`
3. **2026-12-11 晚：只读校验闭环打通 + 555 模块整体重画完成**（EDA 4.1.128）
   - 数据通道从 WebSocket 桥接切换为 **EDA 内置 CLI**，不用再点「重新连接」
   - 校验器 `scripts/check_sch.mjs` 重写：网表 + Source API + DRC 明细三源合一，可导出整页 PNG
   - **555 模块按 5.2 方案重画完毕**：删旧 12 线 6 符号 → 移 5 元件 → 建 6 符号 → 建 14 条导线
   - 校验结果 **error 0 / warn 5**，DRC 零 error（5 条 warn：4 个 GND 不在栅格 + R3 物料匹配码）
   - 关键坑：`rotation=90` 会让电阻电容的 pin1 翻到下方，必须用 **270** 才是「pin1 朝上」
   - 关键坑：`sch_Drc.check()` 无参返回布尔且 strict 下 warning 也判 false，必须用
     `check(true, false, true)` 拿明细，否则永远 PASS 不了

**未完成（下次从这里开始）**
- 4 个 GND 符号不在栅格（`NETOBJECTONGRID`）：`4dbd5d71327de804 / bfca6bdd903b295a / 9585ab939ed70346 / fbe5c6545578aa37`，属充电/输出/开关模块
- R3 物料匹配码 `ATTRMATCHCODE`：器件名是「厚膜电阻 1Ω」，555 定时电阻通常应为 1kΩ，需确认选型

## 1.5 T2 端到端链路（已打通并脚本化）

一条命令完成 原理图→PCB→板框→自动布局→自动布线→DRC→导出制造文件：

```powershell
node eda-bridge/scripts/t2_pipeline.mjs --pcb <pcbUuid> --width 15 --height 22
```

- 参数：`--pcb`（必填）、`--width`/`--height`（mm，默认 15×22）、`--no-import`、`--session`、`--out`
- 产出：`eda-bridge/pcb-out/`（gerber.zip / bom.xlsx / pos.xlsx）+ `eda-bridge/reports/t2_*.json`
- 退出码：0=DRC 零违规，1=有违规，2=环境不通
- 实测（555 呼吸灯板）：14 器件 → 布局 14/14 → 布线 8/9 → DRC 0 违规 → Gerber 48,106 字节

三个必须知道的坑（详见 `PCB-API-摸底.md` 第五、六节）：
1. **PCB 坐标单位是 0.01mm**，50×40mm 要写 `5000×4000`
2. **`importChanges` 在 CLI 下必须传 `force=true`**，否则返回 true 但什么都没导入
3. **`invoke` 默认 60 秒硬超时**，布局布线必须 `--timeout 600000` 以上
4. 导出文件在 CLI 下落不了盘（`saveFile` 会弹对话框），脚本已改为 **base64 回传 + Node 写盘**

---

## 2. 运行方式（4.1.128 起以 CLI 为主）

### 2.1 推荐：EDA 内置 CLI（无需桥接、无需点重连）

```powershell
# 自检：能出报告就说明环境通
node eda-bridge/scripts/check_sch.mjs

# 完整校验 + 存报告 + 导出整页 PNG
node eda-bridge/scripts/check_sch.mjs --save --png
```

- 可执行文件：`C:\Users\Administrator\AppData\Local\Programs\lceda-pro\lceda-pro.exe`（不在 PATH 时用绝对路径）
- 会话：`lceda-pro session list` → 取 `origin:user` 的窗口
- 执行代码：`lceda-pro invoke --session <id> --code-file <file>`（**async 函数体，必须 return**）
- 脚本化调用见 `scripts/cli.mjs`（已封装找 CLI、挑会话、临时文件、结果解析）

### 2.2 备选：WebSocket 桥接（仅在需要画布级 API 时）

```powershell
# 启动（cwd 必须是 skill 目录，否则找不到 ws 依赖）
node scripts/bridge-server.mjs
```
- cwd：`C:\Users\Administrator\.dsh\skills\easyeda-api`
- 端口：自动在 **49620–49629** 中选，实际为 49620
- 健康检查：`curl.exe -s http://127.0.0.1:49620/health` → 需看到 `"edaConnected":true`
- **顺序很重要**：必须先启动服务端，再在 EDA 点「API 网关 → 重新连接」

### 2.3 桥接的 EDA 侧与调用坑（仅在用 2.2 时需要）
- 扩展：Run API Gateway v1.0.5（uuid `bded3619ce6a4e60a35c7f4a84739702`）
- 安装包：`run-api-gateway_v1.0.5_zh-cn.eext`（本目录）
- **顺序很重要**：必须先启动服务端，再在 EDA 点「API 网关 → 重新连接」。
  若先点 EDA 后起服务，扩展会放弃重试，需要再点一次。

PowerShell 直接内联 JSON 会因中文/引号失败。**必须写文件再用 `--data-binary`**：

```powershell
curl.exe -s --max-time 60 -X POST http://127.0.0.1:49620/execute `
  -H "Content-Type: application/json" `
  --data-binary "@F:\嘉立创比赛\eda-bridge\xxx.json"
```

JSON 体：`{"code":"...你的JS...; return {...};"}`

- **代码里必须 `return`**，否则拿不到结果
- 单次执行 **30 秒硬超时**（批量操作要分批）
- 不要加注释（会被当单行执行）

---

## 3. 已验证的 API 与坑（重要）

> **4.1.128 破坏性变化**：以下画布级 `sch_Primitive*` 接口在本机实测**全部失效**
> —— `sch_PrimitiveComponent.getAll()` 返回 0 个图元（桥接与 CLI 都一样，且
> `waitForAllDocsConsistent()` 通过后仍为 0）。数据读写统一走下面两张表。

### 3.1 读取（4.1.128 实测可用）

| 事项 | 结论 |
|---|---|
| 工程/图页 | `dmt_Project.getCurrentProjectInfo()` → `data[].schematic.page[]`；`dmt_Schematic.getAllSchematicsInfo()` |
| 全量元件+网络 | `sch_ManufactureData.getNetlistFile()` → JSON（`components{}.props.Designator` + `pinInfoMap{}.net`），本板 14 元件 |
| 单个元件几何 | `sch_SourcePrimitiveComponent.get({projectId, schematicName, pageName, designator})` → `{primitiveId, x, y, rotation, mirror, subPartName, properties, pins[{pinNumber,pinName,x,y}]}`；`primitiveId` 与 `designator` 二选一 |
| DRC | `sch_Drc.check()` → **布尔**（无明细）；`sch_SourceDrc.check()` 未实现 |
| 整页图片 | `sch_ManufactureData.getPngFile('x.png', {width:1600})` → `File`（多页返回 zip）；`dmt_EditorControl.getCurrentRenderedAreaImage(tabId)` → `Blob`（视口截图） |
| 画布一致屏障 | `sch_Document.waitForAllDocsConsistent({timeoutMs})`；**读网表 / DRC 前必须等** |
| 落盘屏障 | `sch_SourceDocument.waitForPersistReady({projectId})`（写盘后） |

### 3.2 写入（仍为旧接口，4.1.128 下需实测复核）
| 取矩形 | `sch_PrimitiveRectangle.getAll()` → `{topLeftX, topLeftY, width, height}`；**topLeftY 是上边缘**，所以下边缘 = topLeftY − height |
| 修改元件 | `sch_PrimitiveComponent.modify(id, {x,y,rotation})` **只对 `part` 有效** |
| 修改 netflag/netport | **不允许 modify**，会报「仅当器件类型为元件时允许」→ 只能 delete + recreate |
| 创建 netflag | `createNetFlag('Power'\|'Ground', net, x, y, rotation, mirror)` |
| 创建 netport | `createNetPort('IN'\|'OUT'\|'BI', net, x, y, rotation, mirror)` |
| 创建连线 | `sch_PrimitiveWire.create([x1,y1,x2,y2], net, color?, lineWidth?, lineType?)` |
| 修改连线 | `sch_PrimitiveWire.modify(id, {line: [...]})` ✅ 可用 |
| 删除 | `sch_PrimitiveComponent.delete([id1,id2])` |

### 坐标与单位（555 工程实测）
- 图框 `1170 × 825`，对应 A4 297×210mm → **1 单位 = 0.254mm（10mil）**
- **Y 轴向上为正**（y 越大越靠上）
- 25mil 无法落整数格，本工程用 **50mil（5 单位）/ 100mil（10 单位）** 对齐

### 符号朝向语义（关键）
由 `getAllPins()` 的 pin rotation 反推验证：

| 元件 rotation | 图形朝向 |
|---|---|
| 0 | 朝下（GND 正常）/ 电源朝上 |
| 90 | 朝左 |
| 180 | 朝上 |
| 270 | 朝右 |

官方文档亦载明：`rotation=0` 时电源符号朝上、**地符号朝下**，需要反向才用 180。
RK3588 参考工程实测：897 个 GND 里 **765 个用 rot=0**（85%），rot=180 仅 10 个。

> ⚠️ **已知不确定**：`createNetFlag` 传入的 rotation 与之后读回的 `rotation` 存在镜像/规范化现象（同一符号写入 90 读回 270），且 EDA 保存后可能再规范化。**数值不可作为最终依据，必须肉眼确认。**

### 截图限制（已解决）
EDA 画布是 GPU 渲染，Computer Use 的 `get_app_state` 抓图返回 `capture_unavailable`。

**现在不必靠用户截图**：`sch_ManufactureData.getPngFile()` 可直接导出整页 PNG，
`check_sch.mjs --png` 会落到 `eda-bridge/shots/`，AI 会话直接读这张图做视觉复核。

---

## 4. 数据说明（data/）

| 文件 | 内容 |
|---|---|
| `pages.json` | 42 页清单（uuid/名称/尺寸） |
| `page_01.json` ~ `page_42.json` | 每页图元：`[位号, 类型, 显示名, x, y, 旋转, 镜像, 子部件, 器件名, 封装uuid, 空, 图元id]` |
| `_stats.json` | 全板统计（2947 图元 / 1529 元件 / 6032 引脚 / 1010 网络） |
| `netlist.txt` | 4.86MB 原始网表 |
| `_netstat.json` | 网络统计 |

抽样关键数字：C 756 颗、R 466 颗（占 80%）；0201/0.1uF 294 颗；GND 单网络 1807 引脚 / 969 器件。

---

## 5. 555 模块重画方案（下次直接执行）

工程：`555呼吸灯板-练习` / `Schematic1` / `P1`（单页）

### 5.1 真实网表（从实测数据还原，务必保持）

```
VCC : U1.8, U1.4(RESET), R3.1
DIS : U1.7, R3.2, R2.1
THR : U1.6, U1.2(TRIG), R2.2, C1.1
CON : U1.5, C2.1
GND : U1.1, C1.2, C2.2
OUT : U1.3
```

U1(NE555) 引脚位置（rot=0 时）：左侧 x=中心−60，引脚 4/3/2/1 分别在 y=610/620/630/640；右侧 x=中心+50，引脚 5/6/7/8 分别在 y=610/620/630/640。

### 5.2 实际执行坐标（2026-12-11 已完成）

> ⚠️ `rotation=90` 会把电阻/电容的 **pin1 翻到下方**，与「pin1 朝上」的接法相反。
> 竖排 R/C 一律用 **rotation=270**，才是 pin1 在上的正接法。

**元件**
| 位号 | 目标 (x, y) | rotation | 引脚 |
|---|---|---|---|
| U1 | 760, 620 | 0 | 左 700，右 810 |
| R3 | 960, 690 | 270 | 1=(960,710) 2=(960,670) |
| R2 | 960, 630 | 270 | 1=(960,650) 2=(960,610) |
| C1 | 960, 570 | 270 | 1=(960,590) 2=(960,550) |
| C2 | 860, 580 | 0 | 1=(840,580) 2=(880,580) |

**符号（全部 rot=0，电源自然朝上、GND 自然朝下）**
| 类型 | 网络 | 位置 |
|---|---|---|
| netflag Ground | GND | (640,540) |
| netflag Ground | GND | (920,580) |
| netflag Ground | GND | (960,530) |
| netflag Power | VCC | (660,720) |
| netflag Power | VCC | (830,700) |
| netflag Power | VCC | (960,720) |
| netport OUT | OUT | (600,620) |
| netport BI | THR | (620,700) |
| netport BI | THR | (1000,600) |

**连线（14 段，`create([...], net)`）**
```
[700,610, 660,610, 660,720]           VCC  pin4
[700,620, 600,620]                    OUT  pin3
[700,630, 620,630, 620,700]           THR  pin2
[700,640, 640,640, 640,540]           GND  pin1
[810,610, 830,610, 830,580, 840,580]  CON  pin5→C2
[880,580, 920,580]                    GND  C2→GND
[810,620, 900,620, 900,610, 960,610]  THR  pin6→R2.pin2
[810,630, 930,630, 930,650, 960,650]  DIS  pin7→R2.pin1
[810,640, 830,640, 830,700]           VCC  pin8
[960,710, 960,720]                    VCC  R3.pin1
[960,670, 960,650]                    DIS  R3.pin2→R2.pin1
[960,610, 960,590]                    THR  R2.pin2→C1.pin1
[960,550, 960,530]                    GND  C1.pin2→GND
[960,610, 1000,610]                   THR  节点→标签
```

> **连通性铁律**：Source 写入是**字面**的，不做吸附。
> 导线端点必须与引脚坐标**完全一致**；T 型连接必须让新线端点落在**已有导线的端点**上，
> 落在某根线的**中段不会连通**（还会显示灰色未连接点 r=1，DRC 报 `SHOWFLOATING`）。
> 原方案里 THR/DIS 的线终点落在竖线中段，已按此规则改为接在 R2 的两个引脚端点上。

### 5.3 需要先删除的旧对象

**旧连线 12 条**：
`c9c0ddf0c602ec47, a05a49e1afbf39bb, ffb1d35a30f6293c, e7d6d0bd10e311da, 75e11923eef93841, f6857ed46e35a2eb, fa5b389f38a81792, 212f2b8ca71800f0, 6fa7cfe304573921, b4bda53f84511164, f4e7b42c074a0fe6, 1a75afed2ef1eccc`
（均属 555 模块；其余 24 条属充电/输出指示/电池开关模块，**不要动**）

**旧符号 9 个**：
`da7b36fe2d917798, 677a074562615999, 8b755ada909c6ca7, 7c3f8b9f97e7ef93, 4e0d171a05cc305d, d90dbb99e1cac24c, a32798b2b02c2119, 8a63ed452758aa48, 8cab58db73b07b29`

> 注意：`primitiveId` 会随重建变化，执行前请先 `getAll()` 重新取一次用坐标匹配，不要硬编码。

### 5.4 模块框现状（2026-12-13 用户手工拼贴后）
| 模块 | 左 | 右 | 下 | 上 | 尺寸 |
|---|---|---|---|---|---|
| 充电模块 | 16 | 505 | 501 | 808 | 489×307 |
| 555 模块 | 510 | 1155 | 560 | 808 | 645×248 |
| 输出指示 | 510 | 810 | 492 | 555 | 300×63 |
| 电池开关 | 816 | 1155 | 420 | 554 | 339×134 |

拼贴规则（固定缝 5~6、边对齐、宽度配平、高度不拉伸）见 `LAYOUT-ALGORITHM.md` 第十二节，
规则速查见第十三节。检查规则 `FRAME_MARGIN` / `DUP_NETNAME` / `NO_NAME_NET` / `TEXT_ON_WIRE` /
`TEXT_ROT` 已并入 `scripts/layout_lint.mjs`。

---

## 6. 下次开工顺序

1. 启动桥接（第 2 节），确认 `edaConnected:true`
2. 用户打开 `555呼吸灯板-练习` 工程
3. 执行第 5 节重画（建议分三步：删旧 → 移元件+建符号 → 建连线，每步后 `getAll()` 校验）
4. 让用户截图确认：GND 朝下、电源朝上、无重叠、框住模块
5. 通过后提交

## 7. 待办清单

- [ ] 555 模块重画（第 5 节）
- [ ] 验证 `createNetFlag` 的 rotation 是否镜像（建 4 个 0/90/180/270 测试件，用户看一眼，然后删）
- [ ] 重画后检查 U1 区域无符号重叠
- [ ] 检查充电模块 U2 右侧 VCC/VCC/GND 三符号仍拥挤
- [ ] 检查 J1 左侧 5V/GND 仍拥挤
- [ ] 把本次学到的 API 坑回写到 `docs/原理图绘制规范-RK3588整板.md`
