<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/guicang-horizontal-en-dark.svg">
    <img src="docs/brand/guicang-horizontal-en.svg" alt="" height="96">
  </picture>
</p>

# Novarium 归藏

自托管的私人书库。上传 TXT 或 EPUB 原稿，整理成章节清晰的书，再用「阅读」（Legado）或「轻悦时光」阅读。

- 一个部署实例只服务一个所有者。
- 整理在浏览器中完成：自动识别编码、清洗正文、按章节与卷分章，并检查章节序号。
- 整理后的书可以下载成 TXT 或 EPUB，给其他阅读器用。
- 角色页列出一本书的主要角色，画出他们在哪些章出场，以及谁和谁常一起出现。
- 书库可以自建分组，按标签页切换。
- 阅读客户端用访问令牌读取书库，可以搜索、浏览发现页、读目录和正文；读到哪一章会记在书库里，也可以在书详情页改。

## 导入书源

在归藏的「访问令牌」页创建令牌，或在已有令牌下点「查看书源」。选择阅读客户端，点「复制导入地址」。

- **阅读（Legado）** 在「书源管理 → 网络导入」中粘贴地址，也可以用「在阅读中打开」。
- **轻悦时光** 在「我的 → 书源管理 → ⋮ → 网络导入」中粘贴地址，选中归藏书源后点「导入」。

导入地址含访问令牌，请勿分享。建议每个客户端使用独立的令牌，方便单独撤销。每个令牌可以勾选权限；勾上「编辑正文」后，在阅读客户端里打开本章网页就能修改，不用登录：阅读（Legado）点阅读菜单顶部的圆环图标，轻悦时光点阅读菜单右上的网页图标，会打开正在读的那一段附近。圆环图标在勾上权限后重新导入书源才有；点章节名也能打开，从本章开头看。保存后回客户端刷新本章。

## 部署到 Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/evan-hakuya/Novarium)

1. 点击上面的按钮，用 Cloudflare 账户登录，并授权访问 GitHub。Cloudflare 会把仓库复制到你的 GitHub 账户。
2. 在设置页确认 D1 数据库和 R2 存储桶的名称（可以用默认值），它们会自动创建并绑定。
3. 在 `OWNER_PASSWORD` 中填写所有者密码，登录后台时使用。
4. 构建命令与部署命令保持预填的值（`package.json` 中的 `build` 与 `deploy` 脚本）。部署脚本先部署 Worker，再执行 D1 迁移。
5. 部署完成后打开 Worker 的地址，用所有者密码登录。

以后往复制出的仓库推送代码，Cloudflare 会自动重新部署。

R2 需要先在 Cloudflare 控制台中开通。没有开通时，部署会在创建存储桶时失败。

### 手动部署

```sh
pnpm install
pnpm --filter @novarium/server exec wrangler login   # 或设置 CLOUDFLARE_API_TOKEN
pnpm deploy:cf
pnpm --filter @novarium/server exec wrangler secret put OWNER_PASSWORD
```

`pnpm deploy:cf` 先构建网页，再执行 `wrangler deploy`，最后执行 D1 迁移。

## 用 Docker 自部署

镜像发布在 GHCR：`ghcr.io/evan-hakuya/novarium`，支持 amd64 与 arm64。

```sh
mkdir novarium && cd novarium
curl -O https://raw.githubusercontent.com/evan-hakuya/Novarium/main/compose.yaml
echo "OWNER_PASSWORD=$(openssl rand -base64 24)" > .env
docker compose up -d
```

打开 `http://<主机>:8080`，用 `.env` 中的密码登录。容器启动时自动执行数据库迁移。数据都在 `./data` 中。

升级：`docker compose pull && docker compose up -d`。

放在反向代理后面时：

- 代理需要传递 `X-Forwarded-Proto` 与 `X-Forwarded-Host`，书源中的地址才会是外部地址。经 HTTPS 访问时，登录 cookie 也靠 `X-Forwarded-Proto: https` 加上 `Secure` 标记。之后同一主机名要一直用 HTTPS 访问，否则可能登录不上；需要用 HTTP 直连时改用 IP。
- 设置环境变量 `TRUST_PROXY=true`，并让代理把客户端地址追加到 `X-Forwarded-For`。登录失败次数按来源 IP 限制；不设置时，所有请求都算作代理的 IP。没有反向代理时不要设置，否则客户端可以伪造来源 IP。

## 备份与恢复

删除的书先进回收站，重新整理后每本书保留最近 3 个旧版本，都是 30 天，期间可以恢复或回退。它们仍占用存储空间。

在设置页的「备份与恢复」下载整个书库的 zip，或选择 zip 恢复。Cloudflare 与 Docker 用同一种文件，可以用它在两种部署之间搬家。zip 不含密码、密钥与访问令牌，恢复到新部署后要重新创建访问令牌并导入书源。

Docker 部署也可以直接备份 `./data` 目录。

## AI 复核（可选）

整理时可以手动让 Cloudflare Workers AI 识别书名、作者、简介，并复核章节划分。原稿片段会发送到 Cloudflare 处理，所以默认关闭，在后台设置页开启。每个 Cloudflare 账户每天有 10,000 Neurons 免费额度。

- Cloudflare 部署：`wrangler.jsonc` 已包含 `ai` 绑定，不需要额外配置。
- Docker 部署：在 `.env` 中设置 `WORKERS_AI_ACCOUNT_ID`（Cloudflare 账户 ID）与 `WORKERS_AI_TOKEN`（有 Workers AI 权限的 API 令牌）。不设置时后台不显示 AI 功能。
- 章节复核也可以改用 Vercel AI Gateway（Liquid d1.3 Ultra）：Cloudflare 部署执行 `npx wrangler secret put AI_GATEWAY_API_KEY`，Docker 部署在 `.env` 中设置 `AI_GATEWAY_API_KEY`。元数据识别仍用 Workers AI。
- 角色页的「识别角色」也用章节复核的服务商，会发送最多 384 个词和各两处例句。没有开启 AI 时只按规则找。「AI 查找别称」会发送最多 128 对名字，每对最多 4 句原文；以及最多 32 个不完整的叫法，每个最多 14 段原文。

设置页的「测试连接」会发出一道很小的测试题，确认配置可用。

## 用量（可选）

设置页的「用量」卡片显示本书库占用的存储（数据库、原稿、正文、封面），Docker 部署还显示磁盘剩余空间。在卡片中选择 Cloudflare 层级（默认免费版），额度按所选层级显示。

要同时显示 Cloudflare 账户的调用量（Workers AI、D1 读写行数、Workers 请求、R2 操作；Docker 部署只显示 Workers AI），需要一个只读的分析令牌。没有配置时，卡片会给出下面两步的链接：

1. [创建令牌](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22account_analytics%22%2C%22type%22%3A%22read%22%7D%5D&name=Novarium%20Usage)：官方模板链接，已预填名称与「帐户分析：读取」（Account Analytics:Read）权限。确认后创建，复制令牌。
2. Cloudflare 部署：在 Worker 设置的「变量和机密」中添加两个「密钥」：`CLOUDFLARE_ANALYTICS_TOKEN`（令牌）与 `CLOUDFLARE_ACCOUNT_ID`（控制台地址栏中 `dash.cloudflare.com/` 后面的 32 位 ID）。也可以在 `apps/server` 下运行 `pnpm exec wrangler secret put <名称>`。Docker 部署：在 `.env` 中设置同名环境变量。

调用量按整个账户统计，因为免费额度按账户计算；数据有几分钟延迟。令牌只在服务端使用。卡片中的额度抄自官方文档，可能过时，以 Cloudflare 官方文档为准。

## 登录保护

同一来源 IP 在 15 分钟内登录失败 5 次后，这个 IP 要等到窗口结束才能再登录（密码正确也不行）。全书库在 15 分钟内失败 50 次后，所有登录暂停到窗口结束。登录页会显示还需等待多久。

## 数据库迁移与发布顺序

Cloudflare 部署先执行 `wrangler deploy`，再执行 D1 迁移。首次部署时 D1 数据库由 `wrangler deploy` 自动创建，部署前数据库还不存在，所以迁移只能放在后面。迁移命令使用绑定名 `DB`，你给数据库起别的名字也能迁移。

这个顺序有一个风险：新代码上线后、迁移完成前，有一小段时间新代码在旧表结构上处理请求。因此表结构变更分两次发布（先扩展、后收缩）：

1. **扩展**：只加新列或新表，新代码在新列不存在或为空时也能工作。
2. **收缩**：等所有实例都完成上一步的迁移后，再发布删除旧列、旧表或加约束的迁移。

不要在一次发布中改列名或删除仍被旧代码使用的列。

## 开发

```sh
pnpm install
cp .dev.vars.example .dev.vars        # 修改 OWNER_PASSWORD
pnpm --filter @novarium/web build
cd apps/server && pnpm dev            # http://localhost:8787
```

- `pnpm typecheck`、`pnpm test`：类型检查与测试。
- `packages/core`：整理引擎；`apps/server`：API（Cloudflare Workers 与 Node.js 两个入口）；`apps/web`：后台。
- 领域术语见 [GLOSSARY.md](GLOSSARY.md)，架构决策见 [docs/adr](docs/adr)。

## 许可

[MIT](LICENSE)
