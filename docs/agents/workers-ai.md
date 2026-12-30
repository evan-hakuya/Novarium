# Workers AI 参考

AI 复核（见 GLOSSARY「AI 复核」、ADR 0007）用到的 Cloudflare Workers AI 模型。整理自 2026-11-25 的模型目录（`GET /accounts/{account_id}/ai/models/search`）与实测。模型处于研究预览阶段，实现前重新核对价格与 schema。

## 调用方式

- Cloudflare 部署：Worker 的 `ai` 绑定，`env.AI.run("@cf/cloudflare/clef-2", body)`。
- Docker 部署：`POST https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/@cf/cloudflare/{model}`，请求头 `Authorization: Bearer <API 令牌>`（令牌需 Workers AI 权限）。响应外层 `{success, errors, result}`。账户 ID 与令牌来自环境变量 `WORKERS_AI_ACCOUNT_ID`、`WORKERS_AI_TOKEN`。
- 只能从服务端调用，令牌不下发到网页。
- 客户端在 `apps/server/src/ai.ts`。错误按 [Workers AI 错误码](https://developers.cloudflare.com/workers-ai/platform/errors/) 归类：3036 或 4006（绑定实测，2026-12-17）额度用完 → `quota`；3040 或 HTTP 429 → `busy`；3007、3008、408 或 30 秒超时 → `timeout`；其他（含 5035 需要付费版）→ `unavailable`。AI 路由用 `requireAi` 检查开关，用 `aiErrorResponse` 返回 502 `ai_unavailable`。

## 模型

| 模型 | 用途 | 上下文 | 价格（每百万输入 token） |
|---|---|---|---|
| `@cf/cloudflare/clef-2` | 章节判断（#317 起） | 65,536 | 0.24 美元 |
| `@cf/cloudflare/clef` | 不用（#317 前用于章节判断） | 65,536 | 0.24 美元 |
| `@cf/cloudflare/clef-omni` | 不用（带编号的章节标题常判成正文） | 65,536 | 0.15 美元 |
| `@cf/cloudflare/clef-flash` | 不用（准确率较低） | 24,576 | 0.038 美元 |
| `@cf/cloudflare/clairic` | 元数据识别 | 65,536 | 0.10 美元 |
| `@cf/cloudflare/clairic-flash` | 不用（只靠文件名时会截短书名） | 65,536 | 0.10 美元 |

### clef 请求（clef-2 相同）

```json
{
  "state": "下面是从一本中文网络小说 TXT 中抽出的若干行。…",
  "questions": {
    "L0": {
      "type": "choice",
      "instructions": "判断这一行属于哪一类。上一行：…；本行：「…」；下一个非空行：…",
      "criteria": {
        "chapter": "章节标题：一章正文的标题",
        "volume": "卷名或篇名：其后紧跟若干章，用来分组",
        "notice": "作者公告的标题，例如请假、感言、悬赏、更新说明，不属于故事正文",
        "body": "正文内容的一行，例如对话、叙述、系统提示、图片"
      }
    }
  }
}
```

- 每次最多 64 题（`questions` 的 `maxProperties`）。题型还有 noul、score，本项目不用。
- 回答在 `result.answers.<id>`：`choice` 为选中项，`confidence` 为置信度；`result.usage.input_tokens` 为计费 token。
- 全角空格在题目中写成 `␣`，空行写成 `(空行)`，每行截取前 50 字。
- 接口 `POST /api/admin/ai/lines`（`apps/server/src/ai-lines.ts`）：请求 `{questions: [{id, prev, line, next, gap}]}`，最多 64 题；返回 `{results: {id: {kind, confidence}}}`。候选行由 core 的 `findCandidateLines` 在整理 Worker 中找出，并用 `markSuspicious` 标出可疑行（规则见 ADR 0007）；前端逻辑在 `apps/web/src/lib/ai-review.ts` 与 `use-ai-review.ts`。

### clairic 请求

```json
{
  "state": "文件名：…\n文件开头：\n…",
  "fields": {
    "title": { "type": "text", "instructions": "小说的书名。不含书名号、括号里的附注（如完结、番外说明）和作者。没有就返回 null。" },
    "author": { "type": "text", "instructions": "小说作者的笔名。不含「作者：」前缀。没有就返回 null。" },
    "intro": { "type": "text", "instructions": "作者写的作品简介原文，不含「简介：」标签、网站广告和正文。没有就返回 null。" }
  }
}
```

- 回答在 `result.answers.<字段>.value`，另有 `confidence`、`p_null`。每次调用约 4 秒。
- 接口 `POST /api/admin/ai/metadata`（`apps/server/src/ai-metadata.ts`）：请求 `{fileName, head}`，`head` 由 core 的 `manuscriptHead` 取原稿开头 3,000 字。返回 `{suggestion: {title, author, intro}}`，空值、超长值为 null，简介去掉每行缩进。

## 实测（2026-11-25）

- 章节判断，一本样本原稿的 106 个候选行（章节、卷名、作者公告、正文四类）：clef 加上下文准确率 97.2%；置信度 ≥0.8 的行全部正确，判错的行置信度都低于 0.25。clef-flash 只给编号时 79.2%，题目写出本行时 93.4%。
- 元数据识别，5 个样本（含 GBK 原稿、带广告的开头、无元数据的正文片段）：clairic 全部正确，会去掉广告，没有信息时返回 null。
- 全部实测花费约 0.02 美元。

## clef-2 对比（2026-12-16，#317）

- 数据：样本 eval 中每本最多 16 条可疑候选行，共 568 条，题目格式与线上相同。三个模型结论不同的 131 条人工标注（19 条无法判定，不计），结论相同的 437 条按正确计（抽查 25 条全对）。
- 准确率：clef 91.3%，clef-2 92.3%，clef-omni 89.1%。置信度 ≥0.8 的回答占比：clef 42%，clef-2 74%，clef-omni 30%。
- 按应用的自动采用规则（置信度 ≥0.8 且与规则不一致；规则判卷名、AI 判章节算一致）：clef 自动采用 41 条、0 错，待确认 92 条；clef-2 自动采用 58 条、1 错（一行单独的外文单词判成章节），待确认 71 条。
- clef-2 的高置信错误集中在带圈数字卷名后紧跟章节时判成章节；规则判卷名时按一致处理，不影响结果。
- 9 批请求的累计耗时：clef 16.1 秒，clef-2 6.1 秒。花费约 0.08 美元。

## Vercel AI Gateway（2026-12-16、17，#338）

- 部署设置 `AI_GATEWAY_API_KEY` 后，章节复核默认改用 `liquid/d1.3-ultra`，设置页「功能分配」可以改回 Workers AI（#342）（`apps/server/src/ai.ts` 的 `createGatewayAiClient`）。接口 `POST https://ai-gateway.vercel.sh/typesafe/v1/systemone`，请求头 `Authorization: Bearer <key>`，请求体是 clef 的 `{state, questions}` 加 `model`；回答在顶层 `answers.<题号>`，含 `choice`、`confidence`、`probabilities`，与 clef 相同。`/v1/decisions` 是官方推荐的新接口，但格式不同，回答只有 `probabilities`。
- 错误：429 → `busy`，等待秒数取 `Retry-After` 头的秒数，其次取错误文字的「Retry after Ns」，都没有时 60 秒，限在 1–120 秒；402 → `quota`；408、504 或 30 秒超时 → `timeout`；其他 → `unavailable`。设置页每张服务商卡片的「测试连接」只测本服务商；测 Vercel 会占用本分钟 5 次中的 1 次（#342）。账户没绑卡时返回 403 `customer_verification_required`（只绑卡不会转成付费档）。
- 控制台链接（Vercel 官方的跳转格式，设置页引导用，#340）：API Keys `https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys`；概览与用量 `https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway&title=Go+to+AI+Gateway`。
- 免费档：每个团队每月 5 美元额度，只能用部分模型；每个模型每分钟 5 次请求（Snap、Liquid、Drex 实测都是）。买了额度就转为付费档，不再发免费额度。
- 每批题数上限：Liquid 128（超过返回 400「support 1 to 128 questions per request」）；Drex 没测出来。
- 对比（568 行，与 clef-2 对比同一套；6 个模型结论不同的 177 行重新人工标注，口径：PS 与正文附注算正文、「前言」算章节；15 行无法判定不计）：

| 模型 | 准确率 | 置信度 ≥0.8 | 其中正确 | 自动采用 / 错 | 待确认 | 9 批耗时 | 花费 |
|---|---|---|---|---|---|---|---|
| liquid/d1.3-ultra | 91.5% | 57% | 99.4% | 17 / 0 | 63 | 10.9 秒 | $0.0040 |
| nace-ai/drex-max-v2 | 91.1% | 86% | 95.3% | 70 / 7 | 40 | 12.6 秒 | $0.0034 |
| clef-2 | 86.3% | 74% | 93.9% | 58 / 16 | 72 | 6.1 秒 | 约 $0.028 |
| subquadratic/subq-snap-1.3 | 85.0% | 84% | 92.0% | 72 / 18 | 51 | 46.7 秒 | $0 |

- 每批 128 题：Liquid 89.9%、Drex 90.2%，单批最慢约 2.9 秒。经本地服务实测（2026-12-17）：568 行分 5 批同时发出，2.8 秒全部返回，89.9%；第 6 次请求返回 `busy`、等待 11 秒。
- 估算：每行约 170 个输入 token，Liquid 每百万 0.042 美元，640 行约 0.0046 美元，约占每月免费额度 0.1%。

## 识别角色（2026-12-28，#438）

- 接口 `POST /api/admin/ai/names`（`apps/server/src/people.ts`）：请求 `{candidates: [{word, examples: [例句, 例句]}]}`，每批题数同章节复核；返回 `{kinds: {词: 分类}}`。每题一个词、两处例句（前后各 14 字），六个选项：person、title、place、group、item、other。候选词由 `apps/web/src/lib/names.ts` 找出。
- 5 本样本（52–484 万字）各取 256 个候选，用 `liquid/d1.3-ultra`，每本 2 批：共 1,280 题、246,571 token、0.0104 美元，每本约 2–3 秒。每题约 190 token。
- 人工列出的 131 个角色，进入候选的 126 个；其中 AI 判为角色的 124 个，另两个判为物品。结果里没有普通词，有少数神名、称号和怪物名。
- 每本只取 128 个候选时，会漏掉出现 1,600 多次的主要角色：词典收了这个名字，排名靠后。
- 补问（2026-12-29，#457，规则见 ADR 0017）：3 本没用来调规则的样本，每本 39–128 个词，AI 判为角色 197 个，逐个看约 7 个是错的（多为名字多带一个字，之后已改规则去掉大半）；其中有出现 4,318、757、501 次的主要角色。另外 3 本补问 118 个词，补出 15 个角色，「明白某某」「清楚某某」都判为不是名字。共 229,027 token，约 0.010 美元。每本多 1 次请求，约 2.5 万 token。
- 免费档每分钟 5 次：识别一本用 3 次，一分钟内识别两本会失败，原来的名单不变，稍后重试。
- clef-2 没有用这种题目实测过；按单价估算，每本约占每日免费额度 16%。

## 查找别称（2026-12-29，#455）

- 接口 `POST /api/admin/ai/aliases`（`apps/server/src/people.ts`）：请求 `{pairs: [{a, b, quotes: [原文]}]}`，每对 1–4 句、每句最多 120 字，每批题数同章节复核；返回 `{same: [第几对]}`，只含置信度 0.9 以上、选 same 的。每题三个选项：same、different、unclear。配对由 `apps/web/src/lib/alias-pairs.ts` 挑出。
- 6 本样本用 `liquid/d1.3-ultra`，每本 1 次请求、29–91 题、约 1–2 秒，共 367 题、64,794 token、约 0.003 美元。
- 置信度 0.9 以上共 49 对：一本西式人名的样本占 39 对，多数是称号，主角的几个化名都找到了，另有少数是职业；其余 5 本 10 对，9 对正确，1 对存疑（把「大小姐」当成一个人的名字）。前一次原型实测中 0.8–0.9 的 4 对里 3 对是错的，所以取 0.9。
- clef-2 没有用这种题目实测过。

## 不完整的叫法（2026-12-30，#459）

- 接口 `POST /api/admin/ai/partial-names`：请求 `{partials: [{word, options: [姓名], quotes: [原文]}]}`，姓名最多 6 个，例句最多 14 句、每句最多 250 字；返回 `{picks: [第几个姓名 | "mixed" | null]}`。选项为各个姓名、mixed（有两个以上姓名时）、other、unclear。规则在 `apps/web/src/lib/partial-names.ts`。
- 7 本没参与调规则的样本，用 `liquid/d1.3-ultra`：29 题、19,101 token；置信度 0.85 以上选出姓名的 17 个，对照原文都正确。用来调规则的 7 本：39 题、26,094 token，0.85 以上选出 21 个，没有发现错的。每本 1–10 题。
- 0.85 以下对错混杂。mixed 取 0.4 以上：14 本里只见到 1 个，正确，样本太少，不能说明准确率；只提醒，不合并。
- 例句数影响很大：同一个叫法每个姓名附 2 句时 0.45，约 6 句时 0.93。
- clef-2 没有用这种题目实测过。

## 实测前先估算用量

实测新模型或整批调用前，先按「行数 × 每行 token × 单价」或「行数 × 每行占每日额度」估算，写给所有者，确认不会超过免费额度再调用；能用 1 题的「测试连接」验证的，不跑整批。Workers AI 判断 640 行约占每日免费额度 29%。

## 额度

- 免费版与付费版每天都有 10,000 Neurons 免费额度，每天 00:00 UTC 清零。免费版用完后调用报错；付费版超出部分按量计费。
- 估算：clairic 识别 1 次约占每日免费额度 0.5%；clef-2（与 clef 同价）判断 1,000 行约占 45%。所以复核只发送候选行，单次上限 640 行。
- 尚未在免费账户上实测这些模型。
