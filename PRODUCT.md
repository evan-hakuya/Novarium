# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Novarium 是开源（MIT）的自托管书库。每个自己部署实例的人都是这个实例唯一的**所有者**（ADR 0002）。界面不得假定所有者懂代码、懂正则或会看日志。

所有者在后台网页中上传原稿、整理、刮削、管理书和签发访问令牌。所有者在桌面浏览器和手机上都会使用后台；每个页面都必须在两种设备上完整好用。

阅读不在后台中发生。所有者在手机上用阅读客户端（例如「阅读」Legado）通过书源读书。

## Product Purpose

把所有者收集的 TXT 原稿整理成章节清晰的书，并以书源的形式提供给阅读客户端。

成功的标准：一本书的章节、卷和章节序号都对，所有者在阅读客户端里能搜索、浏览发现页、读目录和正文。

## Positioning

后台最重要的工作是**把原稿整理对**。分章、分卷、章节序号检查和 AI 复核是重心；刮削、书目信息和书源是配套。

整理在浏览器中完成：自动识别编码、清洗正文、按章节与卷分章，并检查章节序号。原稿一直保留，不做修改；每次整理生成一个新的当前版本。

## Operating Context

- 部署：Cloudflare Workers（D1 + R2）一键部署，或 Docker 自部署（ADR 0001）。
- 整理流程：上传原稿 → 预览整理结果 → 调整整理选项 → 检查章节序号与候选行 → 可选 AI 复核 → 保存版本。
- 刮削：从刮削源（第一个是 DaoSearch，ADR 0006）查找刮削候选，所有者逐项确认后写入书。
- 阅读：阅读客户端用访问令牌读取书库（ADR 0004）。
- 后台页面：登录、书库列表、书详情、导入、重新整理、访问令牌、设置（`apps/web/src/pages/`）。

## Capabilities and Constraints

- 一个部署实例只服务一个所有者，不做多用户。
- 术语以 `GLOSSARY.md` 为准。界面文案必须用其中的词，例如「书」「原稿」「整理」「刮削」「书源」，不用 _Avoid_ 列出的词。
- AI 复核默认关闭，由所有者在设置页开启；候选行会发送到 Cloudflare 处理（ADR 0007）。置信度不低于 0.8 的结果直接采用，其余交给所有者确认。
- 登录失败按来源 IP 与全书库两级限制，登录页显示剩余等待时间。
- 界面语言是简体中文。
- 前端栈：React 19、TanStack Router / Query、Tailwind CSS 4、shadcn（Radix）组件、Geist 字体（`apps/web/package.json`）。

## Brand Commitments

- 名称：Novarium 归藏。
- 标志：白文藏书印，印文是方篆「歸」，右上的「彐」画成一本合上的书。母版、组合与使用规则见 `docs/brand/README.md`。
- 品牌色：朱砂 `#B23A2A`，只用于标志；界面其余部分保持中性色。唯一的例外是角色关系图，用彩色区分小圈子（ADR 0018）。
- 字标：「归藏」用京華老宋体，「Novarium」用 IM Fell English，已转成路径；界面正文仍用 Geist。
- 图标：`apps/web/public/favicon.svg`、`favicon.ico`、`apple-touch-icon.png`；后台页头用 `apps/web/src/assets/logo.svg` 与 `logo-dark.svg`。

## Evidence on Hand

- 产品说明：`README.md`、`GLOSSARY.md`、`docs/adr/`。
- 没有用户评价、使用数据或案例。后续工作不得编造。

## Product Principles

1. 整理结果的正确性优先于速度和外观。每个可疑的地方都必须让所有者看见并能决定。
2. 原稿不可变。任何整理都可以重来，所有者不必担心弄坏书。
3. 所有者是唯一的人，不是技术专家。说人话，用术语表中的词。
4. 桌面与手机同等对待。
5. 隐私默认保守。发往外部服务的内容必须由所有者明确开启。
