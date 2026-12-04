# GitHub 接入操作指南（明日待办）

> 目标：把本地仓库镜像到 GitHub（比赛评审以 GitHub 为准），实现一次推送双平台同步。
> 预计耗时：10 分钟（需开魔法）。

## 步骤一：注册/登录 GitHub（你操作）

1. 开魔法，访问 https://github.com → Sign up（注册）或 Sign in
   - 账号 = 邮箱 + 密码 + 用户名；注册后去邮箱点验证邮件
   - 如果不确定自己是否有旧账号，先走 "Forgot password" 用常用邮箱试探
2. 登录成功后，把你的 **GitHub 用户名** 告诉 AI

## 步骤二：添加 SSH 公钥（你操作，2 分钟）

1. 访问 https://github.com/settings/ssh/new
2. Title 随便填（如 `workbuddy-pc`）
3. Key type 保持 Authentication Key
4. Key 输入框粘贴本机公钥内容（AI 会提供，来源 `C:\Users\22971\.ssh\id_ed25519.pub`，就是 Gitee 正在用的同一把）
5. 点 Add SSH key

## 步骤三：建公开仓库（你操作）

1. 访问 https://github.com/new
2. Repository name：`jlc-ai-contest`
3. 选 **Public**；**三个初始化勾全部不勾**（README/.gitignore/license 都不要，避免与本地历史冲突）
4. 点 Create repository

## 步骤四：AI 接管

把 GitHub 用户名发给 AI，AI 执行：

```bash
git remote add github git@github.com:<用户名>/jlc-ai-contest.git
git push -u github master
```

## 日常双推（AI 自动执行）

```bash
git push origin master   # Gitee（备份）
git push github master   # GitHub（评审用）
```

## 注意

- GitHub 网页需要魔法，但 **git 推送走 SSH 22 端口，实测无需魔法**——日常提交不受影响
- 评审期间仓库须保持 Public 且可访问
- README 与演示视频简介必须保留话题：`#嘉立创EDA AI生态热身赛`
