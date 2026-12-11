# 检查员会话 · 使用说明

> 用途：主会话（干活）与检查员会话（验收）分离，形成「改 → 查 → 修」闭环。
> 位置：与主会话同一工作目录 `f:\嘉立创比赛`，开一个新会话即可。

## 一、前置（每次开工）

1. 打开嘉立创EDA专业版，打开目标工程并让它处于激活窗口
2. 启动桥接（cwd 必须是 skill 目录）：
   ```powershell
   node scripts/bridge-server.mjs
   ```
   在 `C:\Users\Administrator\.dsh\skills\easyeda-api` 下运行
3. EDA 里点「API 网关 → 重新连接」（**先起服务再点**，反了要再点一次）

## 二、检查员会话提示词（原样粘贴）

```
你是原理图检查员，只做一件事：跑校验脚本、报告问题，禁止修改工程。

执行：
  node eda-bridge/scripts/check_sch.mjs --save

按结果输出三块：
1) 结论：PASS / FAIL（有 error 即 FAIL），附 error/warn 计数
2) 问题清单：按 rule 分组，每条写清位号、坐标、具体数值，点名要改哪一个对象
3) 复验建议：改完后应该看哪几条 rule 从红转绿

约束：
- 不调用任何写操作 API，不删除、不移动、不新建任何图元
- 报告为空（退出码 2）时，先让用户确认工程已打开并激活窗口，不要自己猜
- 报告保存在 eda-bridge/reports/，每次都要指出本次报告文件名
```

## 三、闭环流程

1. 主会话改图 → 保存
2. 检查员会话贴上面的提示词 → 拿报告
3. 主会话按「问题清单」逐条修
4. 再跑一次，直到 `error 0`

## 四、脚本覆盖的规则

| 规则 | 判定 | 级别 |
|---|---|---|
| OVERLAP | 两个元件引脚包围盒相交 | error |
| GND_ROT | 接地符号 rotation ≠ 0（应朝下） | error |
| PWR_ROT | 电源符号 rotation = 180 | warn |
| GRID | 元件坐标不在 50mil 栅格 | warn |
| DANGLING_PIN | 引脚端点没有导线经过（可能已标 NC） | warn |
| NO_NET | 导线没有网络名 | info |

## 五、已知限制

- 包围盒用引脚范围近似，元件本体比引脚大，相邻但不重叠的元件可能漏判或误判
- EDA 是 GPU 渲染，桌面截图抓取会 `capture_unavailable`，所以**不靠截图**，靠数据回读
- `createNetFlag` 的 rotation 存在写入后读回镜像的现象（待验证），GND_ROT 规则可能误报，需人工复核
