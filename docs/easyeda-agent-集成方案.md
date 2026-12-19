# easyeda-agent 集成方案（2026-12-19）

> 来源：`github.com/zhoushoujianwork/easyeda-agent`（MIT，v1.27.0）
> 定位：**能力层**（原理图/PCB 自动化的成熟实现），不替换自研的产品层（需求卡 → BOM → 卡点 → 台账 → 校验）。
> 答辩口径：产品层全部自研，能力层集成开源并注明来源；保留其 LICENSE 与版权声明。

## 一、它是什么

嘉立创EDA专业版（EasyEDA Pro）的 AI 自动化层，三件套 + 宿主：

| 组成 | 作用 | 本机位置 |
|---|---|---|
| **CLI / daemon** `easyeda` | typed action 协议、状态、审计、校验；常驻 60832–60841 | `C:\Users\Administrator\.local\bin\easyeda.exe`（v1.27.0，已加入用户 PATH） |
| **连接器** `.eext` | 极薄桥接层，跑在 EasyEDA 内，把动作转成官方 `eda.*` 调用 | `F:\tmp-eda\easyeda-agent-connector.eext`（**待导入**） |
| **Skill** `easyeda-agent` | AI 客户端里的工作流、参考（orientation.json / fab-rules / 布局布线 SOP / 电路块库） | `~\.agents\skills\easyeda-agent` + `~\.trae-cn\skills\easyeda-agent` |
| **宿主** EasyEDA Pro | 需开启「允许外部交互」 | 本机 V4.1.128，已开 |

它和我们的 `eda-bridge`（`lceda-pro` 官方 CLI）是**两条独立通道**，都通过 `eda.*` API 操作同一个编辑器；
区别是 easyeda-agent 把"设计流程 / 布局布线 / 校验 / 电路块库"做成了成套命令和参考文档，而我们的 eda-bridge
是自研的规则检查（layout_lint / check_sch / t2_pipeline）和 schema 体系。

## 二、当前安装状态（2026-12-19）

已完成（C 类，离线）：

1. CLI v1.27.0 安装 + sha256 校验通过 → `~\.local\bin\easyeda.exe`，已写入用户 PATH
2. Skill 安装 → `~\.agents\skills\easyeda-agent`（并复制一份到 `~\.trae-cn\skills\easyeda-agent`，供 TraeCode 会话加载）
3. daemon 启动（`easyeda daemon start`，端口 60832，`easyeda health` 可查）
4. 连接器 `.eext` 已下载到 `F:\tmp-eda\easyeda-agent-connector.eext`

**还差一步（必须人工在 GUI 里做，无法脚本化）**：

```
EasyEDA Pro → 扩展管理 → 导入扩展 → 选 F:\tmp-eda\easyeda-agent-connector.eext
→ 在「已安装」里选中该连接器 → Config 页勾选「允许外部交互」
→ 回到终端跑：easyeda health
   期望 connector: ok（"没有 EasyEDA 窗口连上 daemon" 消失）
```

也可从立创官方插件市场一键装（会自动更新，但版本可能滞后 CLI）：
`https://jlc-ext.com/item/zhoushoujian/easyeda-agent-connector`

> 说明：`easyeda health` 现在的输出是 `daemon ok / connector fail（没有 EasyEDA 窗口连上 daemon）`——
> 这是预期的，因为连接器还没导入。

## 三、怎么融合进我们的流水线

### 3.1 分工边界

| 层 | 归谁 | 内容 |
|---|---|---|
| 产品层（差异化） | **自研** | 需求卡 schema、BOM schema、板框三选一、强制卡点、方案候选、台账、驾驶舱 |
| 能力层（成熟实现） | **集成 easyeda-agent** | 原理图 `sch compose/apply/autoconnect/gate`、PCB `pcb place/route/drc/dfm`、电路块库 `blocks`、器件库 `lib` |
| 验收门禁 | **自研** | `layout_lint.mjs`、`check_sch.mjs`、`schemas/*` 校验 —— 不因集成而放松 |

### 3.2 典型调用链

```
需求卡 (schemas/requirement-card.schema.json)
  → 方案候选 + BOM (schemas/bom.schema.json, bom_check.mjs)
  → 板框三选一 (schemas/board_outline.mjs)
  → 强制卡点 (schemas/gates.mjs)  ← 四项不过不许进原理图
  → 原理图：easyeda sch ...（生成/修复/autoconnect）   ← 新增能力
  → 自研验收：layout_lint + check_sch + DRC
  → PCB：easyeda pcb place / route / drc / dfm        ← 新增能力
  → 交付：t2_pipeline 导出 Gerber/BOM/坐标
```

### 3.3 先做的 M3 共存性验证（未完成前不碰 555 与 RK3588）

1. 新建一个**临时测试工程**（或拷贝一份 555），只读跑：`easyeda project` / `easyeda sch` 读页面列表
2. 确认 easyeda-agent daemon 与 `lceda-pro` CLI 不抢会话：同一时刻只用一个写
3. 两个通道交替读一次、写一次、回读，确认无互相覆盖
4. 结论写回 `docs/行程表.md` 阻塞项；能共存 → 集成，不能 → 只在 PCB 阶段切换

### 3.4 它的高价值资产（可直接借）

| 资产 | 位置 | 用途 |
|---|---|---|
| `orientation.json` | skill `references/` | 官方真机校准的符号朝向表（我们已采用其 frozenTable） |
| `fab-rules-jlcpcb.json` | skill `references/` | 嘉立创工艺规则 |
| `auto-layout-sop.md` / `pcb-layout.md` / `pcb-routing.md` | skill `references/` | 布局布线 SOP |
| 电路块库 | `easyeda blocks`（离线） | T6 模块库可对齐它的 block schema |
| `sch gate` | `easyeda sch gate` | layout-lint → clusters → check → bridge-check → drc 一条龙 |

### 3.5 许可与合规

- easyeda-agent 为 **MIT**：可借鉴、可复制代码，**必须保留版权声明**并在文件头注明来源
- 不把其源码直接拷进本仓库的产品代码；只通过 CLI/Skill 调用，并在文档注明集成关系
- 答辩讲清"哪些是自研、哪些是集成"（路线图风险表第 341 行）

## 四、命令速查（CLI 已装，离线可查）

```bash
easyeda health                 # daemon + 连接器状态
easyeda actions                # typed action 目录（JSON）
easyeda project                # 读当前工程/文档
easyeda sch --help             # 原理图操作（compose/apply/autoconnect/gate/...）
easyeda pcb --help             # PCB 操作（place/route/drc/dfm/...）
easyeda blocks --help          # 电路块库（离线）
easyeda lib --help             # 器件库
easyeda update --check         # CLI / skill / connector 版本核对
```

> 注：`easyeda daemon start` 是**前台阻塞**进程；已装为后台进程（PID 见 `easyeda health` 的 raw.pid）。
> 新开终端若提示找不到命令，重开终端或直接用完整路径 `C:\Users\Administrator\.local\bin\easyeda.exe`。
