# EDA 桥接 —— 断点续做说明

> 本目录记录 2026-12-11 白天的工作进度。换电脑后读这一份即可接着做。

## 1. 目标与当前状态

**目标**：用 API 桥接"看见"嘉立创EDA专业版里打开的 RK3588 整板原理图（42 页），提炼画图规范；并把这套规范应用到 `555呼吸灯板-练习` 工程上，把 flash 模型画歪的图改规范。

**已完成**
1. 桥接打通，RK3588 全 42 页数据全量抽取落盘（见 `data/`）
2. 产出两份文档（在上一级 `docs/`）：
   - `原理图绘制规范-RK3588整板.md`
   - `芯片模块库-RK3588.md`
3. 555 工程已完成：GND 朝向修正、符号去重叠、C1/R2 收拢、模块框重算

**未完成（下次从这里开始）**
- 555 模块的**整体重画**（用户已确认要做）。方案见第 5 节，坐标已算好。
- **注意**：当前工程处于中间状态。移动 C1 / R2 时，它们的引脚网络丢失了（两脚 net 变空），必须在重画中一并修复。

---

## 2. 桥接服务启动

```powershell
# 启动（cwd 必须是 skill 目录，否则找不到 ws 依赖）
C:\Users\Administrator\.workbuddy\binaries\node\versions\22.23.4-6\node.exe D:\嘉立创比赛\eda-bridge\skill\scripts\bridge-server.mjs
```

- cwd：`D:\嘉立创比赛\eda-bridge\skill`
- 端口：自动在 **49620–49629** 中选，实际为 49620
- 健康检查：`curl.exe -s http://127.0.0.1:49620/health`
  → 需看到 `"edaConnected":true`
- 查看窗口：`curl.exe -s http://127.0.0.1:49620/eda-windows`

### EDA 侧
- 扩展：Run API Gateway v1.0.5（uuid `bded3619ce6a4e60a35c7f4a84739702`）
- 安装包：`run-api-gateway_v1.0.5_zh-cn.eext`（本目录）
- **顺序很重要**：必须先启动服务端，再在 EDA 点「API 网关 → 重新连接」。
  若先点 EDA 后起服务，扩展会放弃重试，需要再点一次。

### 调用方式（踩过的坑）
PowerShell 直接内联 JSON 会因中文/引号失败。**必须写文件再用 `--data-binary`**：

```powershell
curl.exe -s --max-time 60 -X POST http://127.0.0.1:49620/execute `
  -H "Content-Type: application/json" `
  --data-binary "@D:\嘉立创比赛\eda-bridge\xxx.json"
```

JSON 体：`{"code":"...你的JS...; return {...};"}`

- **代码里必须 `return`**，否则拿不到结果
- 单次执行 **30 秒硬超时**（批量操作要分批）
- 不要加注释（会被当单行执行）

---

## 3. 已验证的 API 与坑（重要）

| 事项 | 结论 |
|---|---|
| 工程/图页 | `eda.dmt_Project.getCurrentProjectInfo()`、`dmt_Schematic.getAllSchematicPagesInfo()` |
| 取图元 | `sch_PrimitiveComponent.getAll()` 返回**对象**（不是数组），字段：`primitiveId / componentType / x / y / rotation / mirror / designator / name` |
| 取引脚 | `comp.getAllPins()` → `{x, y, rotation, pinLength, pinNumber}` |
| 取连线 | `sch_PrimitiveWire.getAll()` → `{primitiveId, net, line}`，`line` 是 `[x1,y1,x2,y2,...]` 折线点串 |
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

### 截图限制
EDA 画布是 GPU 渲染，Computer Use 的 `get_app_state` 抓图返回 `capture_unavailable`（窗口尺寸变动）。**只能靠用户截图反馈。**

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

### 5.2 目标坐标（已验证可通过，未执行）

**元件**
| 位号 | 目标 (x, y) | rotation | 引脚 |
|---|---|---|---|
| U1 | 760, 620 | 0 | 左 700，右 810 |
| R3 | 960, 690 | 90 | (960,710) / (960,670) |
| R2 | 960, 630 | 90 | (960,650) / (960,610) |
| C1 | 960, 570 | 90 | (960,590) / (960,550) |
| C2 | 860, 580 | 0 | (840,580) / (880,580) |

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
[810,620, 900,620, 900,600, 960,600]  THR  pin6→节点
[810,630, 930,630, 930,660, 960,660]  DIS  pin7→节点
[810,640, 830,640, 830,700]           VCC  pin8
[960,710, 960,720]                    VCC  R3上
[960,670, 960,650]                    DIS  R3下→R2上
[960,610, 960,590]                    THR  R2下→C1上
[960,550, 960,530]                    GND  C1下→GND
[960,600, 1000,600]                   THR  节点→端口
```

### 5.3 需要先删除的旧对象

**旧连线 12 条**：
`c9c0ddf0c602ec47, a05a49e1afbf39bb, ffb1d35a30f6293c, e7d6d0bd10e311da, 75e11923eef93841, f6857ed46e35a2eb, fa5b389f38a81792, 212f2b8ca71800f0, 6fa7cfe304573921, b4bda53f84511164, f4e7b42c074a0fe6, 1a75afed2ef1eccc`
（均属 555 模块；其余 24 条属充电/输出指示/电池开关模块，**不要动**）

**旧符号 9 个**：
`da7b36fe2d917798, 677a074562615999, 8b755ada909c6ca7, 7c3f8b9f97e7ef93, 4e0d171a05cc305d, d90dbb99e1cac24c, a32798b2b02c2119, 8a63ed452758aa48, 8cab58db73b07b29`

> 注意：`primitiveId` 会随重建变化，执行前请先 `getAll()` 重新取一次用坐标匹配，不要硬编码。

### 5.4 模块框现状（已重算，无重叠）
| 模块 | 左 | 右 | 下 | 上 |
|---|---|---|---|---|
| 充电模块 | 81 | 514 | 450 | 750 |
| 555 模块 | 556 | 1080 | 300 | 750 |
| 输出指示 | 100 | 500 | 300 | 430 |
| 电池开关 | 100 | 500 | 160 | 280 |

重画后若 VCC(960,720) 图形超出上边缘，把 555 框上边改到 780。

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
