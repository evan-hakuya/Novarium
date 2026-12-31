import { expect, test, type Locator } from "@playwright/test";
import { OWNER_PASSWORD } from "./env.ts";
import { testEpub } from "./epub.ts";
import { manuscript } from "./manuscript.ts";

const CHAPTERS = 1200;
/** 原稿中的作者公告章节数（见 manuscript.ts）。 */
const NOTICES = 1;
const EXTRAS = 3;
/** 原稿中跳过的章节序号，用来检查异常面板。 */
const MISSING = 50;
/** 应用本书章节正则后重新整理并渲染预览的时间上限。 */
const PATTERN_BUDGET_MS = 10_000;

const login = async (page: import("@playwright/test").Page) => {
  await page.goto("/login");
  await expect(page.getByRole("img", { name: "Novarium 归藏" })).toBeVisible();
  await page.locator("#password").fill(OWNER_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).not.toHaveURL(/\/login/);
};

/** 编辑开关（看得见的那个）。按 data 属性找，读屏名字只在一处断言（#294）。 */
const editToggle = (page: import("@playwright/test").Page) => page.locator("[data-edit-toggle]").filter({ visible: true });

test("imports a large manuscript", async ({ page }) => {
  await login(page);

  await page.goto("/import");
  await page.locator("#file").setInputFiles({
    name: "E2E 测试书.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(manuscript(CHAPTERS, EXTRAS, MISSING)),
  });
  await expect(page.getByText(`${CHAPTERS + NOTICES} 章 · 整理后`)).toBeVisible({ timeout: 60_000 });

  await test.step("author notices are tagged chapters", async () => {
    await expect(page.getByRole("button", { name: "上架感言 作者公告", exact: true })).toBeVisible();
  });

  await test.step("free scrape sources show the scrape button without a DaoSearch key", async () => {
    await expect(page.getByRole("button", { name: "刮削", exact: true })).toBeVisible();
  });

  await test.step("book chapter pattern stays within budget", async () => {
    await page.getByText("整理选项").click();
    await page.getByText("章节正则（高级）").click();
    await page.locator("#chapter-pattern").fill("^个人番外");
    const started = Date.now();
    await page.getByRole("button", { name: "应用" }).click();
    await expect(page.getByText(`${CHAPTERS + NOTICES + EXTRAS} 章 · 整理后`)).toBeVisible({ timeout: PATTERN_BUDGET_MS });
    test.info().annotations.push({ type: "pattern-ms", description: String(Date.now() - started) });
  });

  await test.step("switching chapters scrolls the text back to the top", async () => {
    const article = page.locator("article[data-chapter-scroll]");
    await page.getByRole("button", { name: "第5章 测试", exact: true }).click();
    await article.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await expect.poll(() => article.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.getByRole("button", { name: "第6章 测试", exact: true }).click();
    await expect(article.getByRole("heading", { name: "第6章 测试" })).toBeVisible();
    await expect.poll(() => article.evaluate((el) => el.scrollTop)).toBe(0);
  });

  await test.step("phone width shows one column without horizontal overflow", async () => {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    // 手机上一屏一步：选好原稿后停在书目信息，下一步进入检查章节。
    await page.getByRole("button", { name: "下一步", exact: true }).click();
    const article = page.locator("article[data-chapter-scroll]");
    const width = () => page.evaluate(() => document.documentElement.scrollWidth);
    expect(await width()).toBeLessThanOrEqual(390);
    await page.getByRole("button", { name: "章节列表", exact: true }).click();
    await expect(article).toBeHidden();
    // 返回列表时停在刚才看的那一章。
    await expect(page.getByRole("button", { name: "第6章 测试", exact: true })).toBeInViewport();
    expect(await width()).toBeLessThanOrEqual(390);
    await page.getByRole("button", { name: "第7章 测试", exact: true }).click();
    await expect(article.getByRole("heading", { name: "第7章 测试" })).toBeVisible();
    await expect(page.getByRole("button", { name: "第7章 测试", exact: true })).toBeHidden();
    await page.setViewportSize(size);
  });

  await test.step("anomaly panel names each row; a missing number does not block import", async () => {
    await expect(page.getByRole("checkbox", { name: `缺号：缺少第 ${MISSING} 章` })).toBeVisible();
    await expect(page.getByRole("tab", { name: "缺号 1" })).toBeVisible();
    await expect(page.getByRole("tab", { name: /^乱序/ })).toHaveCount(0);
    await expect(page.getByText("章节异常：1 处供参考，不挡住导入")).toBeVisible();
    // 不挡住导入的异常单独成组；每条都直接写出处理方式，不用先选类型。
    await expect(page.getByText("供参考，不挡住导入（1）")).toBeVisible();
    await expect(page.getByText("无法自动修复，多半来自原稿本身", { exact: false })).toBeVisible();
    await expect(page.getByRole("tab", { name: /^已处理/ })).toBeVisible();
  });

  await test.step("a chapter link in the anomaly panel reveals and focuses that chapter", async () => {
    const panel = page.locator("section").filter({ hasText: "章节异常" });
    const heading = page.locator("article[data-chapter-scroll] h2");
    const size = page.viewportSize()!;
    // 桌面端异常章节行里的 sr-only 不得把整页滚动高度撑出 body 之外。
    const heights = await page.evaluate(() => ({
      doc: document.documentElement.scrollHeight,
      body: document.body.scrollHeight,
    }));
    expect(heights.doc).toBeLessThanOrEqual(heights.body);

    for (let i = 0; i < 2; i++) {
      // 桌面端：第二次跳到已选中的章节，且先把正文读到中间，也要回到标题。
      await page.locator("article[data-chapter-scroll]").evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
      await page.evaluate(() => window.scrollTo(0, 0));
      await panel.getByRole("button", { name: `第${MISSING - 1}章 测试`, exact: true }).click();
      await expect(heading).toHaveText(`第${MISSING - 1}章 测试`);
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport();
    }

    // 手机端：点击缺号等序号异常的章节名，打开正文对照前后文（#327）。
    await page.setViewportSize({ width: 390, height: 844 });
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await panel.getByRole("button", { name: `第${MISSING - 1}章 测试`, exact: true }).click();
      await expect(page.locator("article[data-chapter-scroll]")).toBeVisible();
      await expect(heading).toBeFocused();
      await expect(page.getByRole("region", { name: /^下一章开头/ })).toBeAttached();
      await page.getByRole("button", { name: "章节列表" }).filter({ visible: true }).first().click();
    }
    await page.setViewportSize(size);
  });

  await test.step("the page follows the import steps", async () => {
    const steps = page.getByRole("heading", { level: 2 }).filter({ hasText: /^\d/ });
    await expect(steps).toHaveText(["1原稿", "2书目信息", "3检查章节", "4确认导入"]);
  });

  await test.step("an empty author explains how to fill it", async () => {
    await page.locator("#author").fill("");
    await expect(page.locator("#author-hint")).toBeVisible();
    await expect(page.locator("#author")).toHaveAttribute("aria-describedby", "author-hint");
    // 默认启用了不需要密钥的刮削源，提到刮削；没有 AI 时不提 AI。
    await expect(page.locator("#author-hint")).toContainText("用上方的刮削。");
    await expect(page.locator("#author-hint")).not.toContainText("AI");
  });

  await page.locator("#title").fill("");
  const importButton = page.getByRole("button", { name: "导入这本书", exact: true });
  await expect(importButton).toBeDisabled();
  await expect(importButton).toHaveAccessibleDescription(/填写书名后才能导入/);
  await page.locator("#title").fill("E2E 测试书");
  await importButton.click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });
  await expect(page.getByText("E2E 测试书").first()).toBeVisible();
  // 缺号只供参考：中性提示，逐条列出，点章节名跳到这一章。
  const notice = page.getByRole("region", { name: "供参考的章节异常" });
  await expect(notice).toContainText("供参考：当前版本有 1 处缺号");
  await expect(notice).not.toHaveClass(/amber/);
  await notice.getByRole("button", { name: `第${MISSING - 1}章 测试`, exact: true }).click();
  await expect(page.locator("article[data-chapter-scroll] h2")).toHaveText(`第${MISSING - 1}章 测试`);
  await expect(page.locator("ol button").filter({ hasText: `第${MISSING - 1}章 测试` })).toContainText("供参考");
  // 作者公告随章节索引保存，书详情页同样标出。
  await expect(page.getByRole("button", { name: "上架感言 作者公告", exact: true })).toBeVisible();

  // 书库列表显示整理健康度：缺号只供参考。
  await page.goto("/");
  const card = page.getByRole("listitem").filter({ hasText: "E2E 测试书" });
  await expect(card).toContainText("供参考：1 处缺号");
  await expect(card).not.toContainText("整理正常");
  // 没有封面时占位框里写书名，封面约 48×64（#301）。
  const coverTitle = card.locator("span[aria-hidden]", { hasText: "E2E 测试书" });
  await expect(coverTitle).toBeVisible();
  const coverBox = (await coverTitle.locator("..").boundingBox())!;
  expect([coverBox.width, coverBox.height]).toEqual([48, 64]);

  // 搜索与排序：按书名搜索（不区分大小写），没有结果时说明原因；排序在本次会话中保留。
  const search = page.getByRole("searchbox", { name: "搜索书库" });
  await search.fill("没有这本书");
  await expect(page.getByText("没有书名、作者或别名包含「没有这本书」的书。")).toBeVisible();
  await expect(card).toHaveCount(0);
  await search.fill("e2e 测试");
  await expect(card).toBeVisible();
  await page.getByRole("button", { name: "书名", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "书名", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("flags in-batch duplicates and retries a failed batch import", async ({ page }) => {
  await login(page);
  await page.goto("/import");
  const txt = (name: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from("第1章 开端\n　　正文。\n\n第2章 结尾\n　　正文。") });
  await page.locator("#file").setInputFiles([txt("批量丁.txt"), txt("批量戊.txt")]);
  const list = page.getByRole("list", { name: "批量导入的书" });
  const d = list.getByRole("listitem", { name: "批量丁.txt" });
  const e = list.getByRole("listitem", { name: "批量戊.txt" });
  await expect(e).toContainText("可导入", { timeout: 60_000 });

  // 改成和本批前一本同名：重名。
  const title = e.getByRole("textbox", { name: "书名：批量戊.txt" });
  await e.getByRole("textbox", { name: "作者：批量戊.txt" }).fill("另一位作者");
  await title.fill("批量丁");
  await title.blur();
  await expect(e).toContainText("重名");
  await expect(e).toContainText("和本批前面的一本书同名。");
  await title.fill("批量戊");
  await title.blur();
  await expect(e).toContainText("可导入");

  // 第一次提交索引失败：只标记这本失败，重试后导入。
  let failed = false;
  await page.route("**/api/admin/books", (route) => {
    if (route.request().method() !== "POST" || failed) return route.fallback();
    failed = true;
    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) });
  });
  await page.getByRole("button", { name: /^导入全部可导入的/ }).click();
  await expect(d).toContainText("失败", { timeout: 60_000 });
  await expect(e).toContainText("已导入", { timeout: 60_000 });
  await d.getByRole("button", { name: "重试" }).click();
  await expect(d).toContainText("已导入", { timeout: 60_000 });

  // 书库里的那本作者不同，也算重名：批量默认跳过，单本先问怎么导入。
  await page.getByRole("button", { name: "重新选择文件" }).click();
  await page.locator("#file").setInputFiles([txt("批量戊.txt"), txt("批量己.txt")]);
  await expect(e).toContainText("书库中已有同名的书《批量戊》（另一位作者，2 章）。默认跳过。", { timeout: 60_000 });
  await page.getByRole("button", { name: "重新选择文件" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "重新选择" }).click();
  await page.locator("#file").setInputFiles(txt("批量戊.txt"));
  await page.getByRole("button", { name: "导入这本书" }).filter({ visible: true }).click({ timeout: 60_000 });
  await expect(page.getByText("书库中已有同名的书。选择这份原稿的导入方式：")).toBeVisible();
  await expect(page.getByText("《批量戊》另一位作者 · 2 章")).toBeVisible();
});

test("AI review through Vercel waits out the rate limit and still finishes (#338)", async ({ page }) => {
  const LINE = "请假一天";
  const text = ["第1章 测试", "　　正文。", LINE, "　　后面的正文。", "第2章 测试", "　　正文。"].join("\n");
  const lines = { service: "vercel", model: "liquid/d1.3-ultra", batchSize: 128 };
  await page.route("**/api/admin/settings/ai", (route) => route.fulfill({ json: { configured: true, mode: null, enabled: true, metadata: false, lines } }));
  let calls = 0;
  await page.route("**/api/admin/ai/lines", async (route) => {
    // 第一次被限流，要求等 2 秒；之后正常回答。
    if (calls++ === 0) return route.fulfill({ status: 502, json: { error: "ai_unavailable", kind: "busy", retryAfterSeconds: 2 } });
    const { questions } = route.request().postDataJSON() as { questions: { id: string; line: string }[] };
    const results = Object.fromEntries(questions.filter((q) => q.line === LINE).map((q) => [q.id, { kind: "notice", confidence: 0.5 }]));
    await route.fulfill({ json: { results } });
  });
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "限流测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("2 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  // 只有 Vercel：没有「AI 识别元数据」。
  await expect(page.getByRole("button", { name: "AI 识别元数据" })).toHaveCount(0);

  await page.getByRole("button", { name: /^复核全部/ }).click();
  const aiDialog = page.getByRole("dialog", { name: "开始 AI 复核？" });
  await expect(aiDialog).toContainText("Vercel AI Gateway（liquid/d1.3-ultra）");
  await expect(aiDialog).toContainText("免费额度");
  await aiDialog.getByRole("button", { name: "开始复核", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "等待限流，约 2 秒" })).toBeVisible();
  const panel = page.locator("section").filter({ hasText: "章节异常" });
  await expect(panel.getByText(`「${LINE}」`)).toBeVisible();
  expect(calls).toBe(2);
});

test("AI settings: provider cards guide setup, test each provider and assign chapter review (#340, #342)", async ({ page }) => {
  const workers = { service: "workers-ai", model: "clef-2", batchSize: 64 };
  const vercel = { service: "vercel", model: "liquid/d1.3-ultra", batchSize: 128 };
  let status: object = { configured: true, mode: "binding", gateway: false, enabled: true, metadata: true, lines: workers };
  const puts: unknown[] = [];
  const checks: unknown[] = [];
  await page.route("**/api/admin/settings/ai", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as { lines: string };
      puts.push(body);
      status = { ...status, lines: body.lines === "workers-ai" ? workers : vercel };
    }
    await route.fulfill({ json: status });
  });
  await page.route("**/api/admin/settings/ai/check", async (route) => {
    checks.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true, mode: null } });
  });
  await login(page);
  await page.goto("/settings");
  const card = page.locator("[data-slot=card]").filter({ hasText: "AI 功能" });
  const vercelCard = card.locator("details").filter({ hasText: "Vercel AI Gateway" });
  await expect(vercelCard.locator("summary")).toContainText("未配置");
  await vercelCard.locator("summary").click();
  await expect(vercelCard.getByRole("link", { name: "创建 API key" })).toHaveAttribute("href", /ai-gateway%2Fapi-keys/);
  // 测试服务器跑在 wrangler 上：第二步是 Worker 设置。
  await expect(vercelCard.getByRole("link", { name: "打开 Worker 设置" })).toBeVisible();
  // 只有 Workers AI 可选：章节复核锁住。
  await expect(card.getByRole("combobox", { name: "章节复核", exact: true })).toBeDisabled();

  // Docker 部署：两张卡都写 .env。
  status = { configured: false, mode: null, gateway: false, enabled: false, metadata: false, lines: null };
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true, runtime: "node", checks: { db: "ok", storage: "ok" } } }));
  await page.reload();
  await expect(card.locator("details").first()).toHaveAttribute("open", "");
  await expect(card).toContainText("WORKERS_AI_TOKEN=");
  await expect(card).toContainText("AI_GATEWAY_API_KEY=");
  await expect(card.getByRole("link", { name: "创建 API 令牌" })).toHaveAttribute("href", /workers_ai/);
  await expect(card.getByRole("link", { name: "打开 Worker 设置" })).toHaveCount(0);

  // 两个都配置了：章节复核可以改派，保存时一起写入；测试连接只测本卡的服务商。
  status = { configured: true, mode: "rest", gateway: true, enabled: true, metadata: true, lines: vercel };
  await page.reload();
  await expect(card.getByRole("combobox", { name: "章节复核", exact: true })).toHaveValue("vercel");
  await card.getByRole("combobox", { name: "章节复核", exact: true }).selectOption("workers-ai");
  await card.getByRole("button", { name: "保存" }).click();
  await expect(card.getByText("已保存")).toBeVisible();
  expect(puts).toEqual([{ enabled: true, lines: "workers-ai" }]);
  await vercelCard.locator("summary").click();
  await expect(vercelCard).toContainText("环境变量（API key）");
  await expect(vercelCard.getByRole("link", { name: "Vercel 用量" })).toBeVisible();
  await vercelCard.getByRole("button", { name: "测试连接" }).click();
  await expect(vercelCard.getByText("连接正常")).toBeVisible();
  expect(checks).toEqual([{ service: "vercel" }]);
});

test("an AI review item jumps to and highlights its line", async ({ page }) => {
  const LINE = "请假一天";
  // 第 2 章很长（分成多页），被复核的行在第 2 页。
  const long = Array.from({ length: 800 }, (_, k) => `　　这是第2章的第${k + 1}段，用来测试跳转到异常所在的行。`);
  const text = ["第1章 测试", "　　正文。", "第2章 测试", ...long, LINE, "　　后面的正文。", "第3章 测试", "　　正文。"].join("\n");
  // 只拦截 AI 接口：部署看起来配置并开启了 AI；这一行判为作者公告，置信度不够自动修复，留作待处理。
  const workers = { service: "workers-ai", model: "clef-2", batchSize: 64 };
  await page.route("**/api/admin/settings/ai", (route) => route.fulfill({ json: { configured: true, mode: "rest", enabled: true, metadata: true, lines: workers } }));
  await page.route("**/api/admin/ai/lines", async (route) => {
    const { questions } = route.request().postDataJSON() as { questions: { id: string; line: string }[] };
    const results = Object.fromEntries(questions.filter((q) => q.line === LINE).map((q) => [q.id, { kind: "notice", confidence: 0.5 }]));
    await route.fulfill({ json: { results } });
  });
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "跳转测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("3 章 · 整理后")).toBeVisible({ timeout: 60_000 });

  await page.getByRole("button", { name: /^复核全部/ }).click();
  const aiDialog = page.getByRole("dialog", { name: "开始 AI 复核？" });
  await expect(aiDialog).toBeVisible();
  await expect(aiDialog).toContainText("Cloudflare");
  await aiDialog.getByRole("button", { name: "开始复核", exact: true }).click();
  await expect(aiDialog).toBeHidden();
  const panel = page.locator("section").filter({ hasText: "章节异常" });
  await expect(panel.getByText(`「${LINE}」`)).toBeVisible();

  const article = page.locator("article[data-chapter-scroll]");
  const mark = article.locator("mark[data-highlight]");
  for (let i = 0; i < 2; i++) {
    // 第二次：先翻回第 1 页再跳，也要回到高亮行所在的页。
    if (i === 1) await article.getByRole("button", { name: "上一页" }).click();
    await panel.getByRole("button", { name: "第2章 测试", exact: true }).click();
    await expect(mark).toHaveText(LINE);
    await expect(mark).toBeFocused();
    await expect(mark).toBeInViewport();
    await expect(article.getByText(/第 2 \/ \d 页/)).toBeVisible();
  }

  // 换到别的章节后不再高亮；切回来也从第 1 页开始，不再高亮。
  await page.getByRole("button", { name: "第3章 测试", exact: true }).first().click();
  await expect(mark).toHaveCount(0);
  await page.locator('ol button[data-order="1"]').click();
  await expect(article.getByText(/第 1 \/ \d 页/)).toBeVisible();
  await expect(mark).toHaveCount(0);
});

test("the book page downloads the original and the processed text", async ({ page }) => {
  const text = ["第一卷 风起", "第1章 开端", "　　风吹过山岗。", "第2章 继续", "　　雨落在城里。", "第二卷 云涌", "第3章 天明", "　　天终于亮了。"].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "下载测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("3 章 · 2 卷 · 整理后")).toBeVisible({ timeout: 60_000 });
  await page.locator("#title").fill("下载测试");
  await page.locator("#author").fill("某人");
  await page.getByRole("button", { name: "导入这本书", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });

  const original = page.getByRole("link", { name: "下载原稿" });
  await expect(original).toBeHidden();
  await page.getByRole("button", { name: "下载", exact: true }).hover();
  await expect(original).toBeVisible();

  const read = async (name: string) => {
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name }).click()]);
    return { file: download.suggestedFilename(), text: Buffer.concat(await (await download.createReadStream()).toArray()).toString() };
  };
  expect(await read("下载原稿")).toEqual({ file: "下载测试.txt", text });
  // 键盘：回车展开，Esc 收起并回到按钮。
  await page.mouse.move(0, 0);
  const menuButton = page.getByRole("button", { name: "下载", exact: true });
  await menuButton.focus();
  await page.keyboard.press("Enter");
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("link", { name: "下载原稿" }).focus();
  await page.keyboard.press("Escape");
  await expect(original).toBeHidden();
  await expect(menuButton).toBeFocused();
  await page.keyboard.press("Enter");
  const processed = await read("下载整理稿（TXT）");
  expect(processed.file).toBe("下载测试 - 某人.txt");
  expect(processed.text).toBe("下载测试\n作者：某人\n\n第一卷 风起\n\n第1章 开端\n\n　　风吹过山岗。\n\n第2章 继续\n\n　　雨落在城里。\n\n第二卷 云涌\n\n第3章 天明\n\n　　天终于亮了。");
});

test("imports an EPUB, splits chapters by its table of contents and can switch to rules (#359)", async ({ page }) => {
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "随便的文件名.epub", mimeType: "application/epub+zip", buffer: testEpub() });
  // 书名、作者、简介取自 EPUB，不是文件名。
  await expect(page.locator("#title")).toHaveValue("EPUB 测试书");
  await expect(page.locator("#author")).toHaveValue("测试作者");
  await expect(page.locator("#intro")).toHaveValue("一段测试简介。");

  const source = page.getByRole("group", { name: "分章依据" });
  const byToc = source.getByRole("button", { name: "EPUB 目录" });
  const byRules = source.getByRole("button", { name: "规则识别" });
  const notTitle = page.getByRole("button", { name: "第九章 这不是标题", exact: true });
  await expect(page.getByText("2 章 · 1 卷 · 整理后")).toBeVisible({ timeout: 60_000 });
  await expect(byToc).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "第2章 旅途", exact: true })).toBeVisible();
  await expect(notTitle).toHaveCount(0);
  await page.getByText("整理选项").click();
  await expect(page.getByText("按 EPUB 目录分章时不用章节正则", { exact: false })).toBeVisible();
  const regex = page.locator("summary", { hasText: "章节正则（高级）" });
  await expect(regex).toHaveCount(0);

  await byRules.click();
  await expect(page.getByText("3 章 · 1 卷 · 整理后")).toBeVisible({ timeout: 60_000 });
  await expect(notTitle).toBeVisible();
  await expect(regex).toBeVisible();

  await byToc.click();
  await expect(page.getByText("2 章 · 1 卷 · 整理后")).toBeVisible({ timeout: 60_000 });
  await expect(notTitle).toHaveCount(0);

  // 插图从浏览器里的 EPUB 字节显示（#360）。
  const picture = page.locator("img[data-epub-image]");
  await page.getByRole("button", { name: "第1章 起点", exact: true }).click();
  await expect(picture).toBeVisible();
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  // 注脚在段内原位置，注释列表不进正文（#365）；显示成朱印「注」，悬停打开、点一下固定、Esc 关闭（#367）。
  const note = page.getByRole("button", { name: "注 1：山岗：低矮的山。" });
  const bubble = page.getByRole("dialog").filter({ hasText: "注 1" });
  await expect(note).toBeVisible();
  await note.hover();
  await expect(bubble).toContainText("山岗：低矮的山。");
  await note.click();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await expect(bubble).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bubble).toHaveCount(0);
  // 同页两条注脚都命中：跳转后只有当前标记高亮，气泡跟着切换（#381）。
  await expect(page.locator("article").getByRole("button", { name: /^注 [12]：/ })).toHaveCount(2);
  const expectNoteHit = async (number: number, text: string) => {
    const active = page.locator("article button[data-highlight]");
    await expect(active).toHaveCount(1);
    await expect(active).toHaveAccessibleName(`注 ${number}：${text}`);
    const dialog = page.getByRole("dialog");
    await expect(dialog).toHaveCount(1);
    await expect(dialog.getByText(`注 ${number}`, { exact: true })).toBeVisible();
    await expect(dialog.locator("p")).toHaveText(text);
    await expect(dialog.locator("mark")).toHaveText("低矮");
  };
  await page.getByRole("searchbox").fill("低矮");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText("找到 2 处")).toBeVisible();
  await page.getByRole("listitem").getByRole("button", { name: /山岗：低矮/ }).click();
  await expectNoteHit(1, "山岗：低矮的山。");
  await page.getByRole("button", { name: "下一处", exact: true }).click();
  await expectNoteHit(2, "灌木：植株低矮的木本植物。");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "上一处", exact: true }).click();
  await expectNoteHit(1, "山岗：低矮的山。");
  await page.keyboard.press("Escape");
  // 编辑模式：段落里只显示标记（读屏读到注释），输入框保留原始标签。
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const para = page.getByRole("button", { name: /风吹过山岗.*（注：山岗：低矮的山。）/ });
  await expect(para).not.toContainText("<note>");
  await para.click();
  await expect(page.locator("article textarea")).toHaveValue(/风吹过山岗<note>山岗：低矮的山。<\/note>。/);
  await page.keyboard.press("Escape");
  // 插图行可编辑原始标签，缺图时回退到文字，清空保存后可撤销（#375）。
  const imageRow = page.getByRole("button", { name: "插图", exact: true });
  const editor = page.locator("article textarea");
  const undo = page.getByRole("button", { name: "撤销上一步" }).filter({ visible: true });
  await expect(picture).toHaveCSS("max-height", "240px");
  await imageRow.click();
  await expect(editor).toHaveValue('<img src="OEBPS/Images/pic.png">');
  const titleActions = page.locator("article").getByRole("button", { name: /^设为/ });
  await expect(titleActions).toHaveCount(0);
  await editor.press("Escape");
  await imageRow.click();
  await editor.fill('<img src="missing.png">');
  await expect(page.locator("#edit-paragraph-hint")).not.toContainText("设为标题");
  await editor.press("Enter");
  const missing = page.getByRole("button", { name: /missing\.png/ });
  await expect(missing).toBeEnabled();
  await missing.evaluate((row) => document.getSelection()!.selectAllChildren(row));
  await expect(page.getByRole("toolbar", { name: "选中的文字" }).getByText("复制")).toBeVisible();
  await expect(titleActions).toHaveCount(0);
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await missing.click();
  await editor.fill("");
  await expect(titleActions).toHaveCount(0);
  await editor.press("Enter");
  await expect(page.locator("article")).not.toContainText("missing.png");
  await undo.click();
  await expect(missing).toBeEnabled();
  await undo.click();
  await expect(imageRow).toBeVisible();
  await page.getByRole("button", { name: "退出编辑" }).click();
  // 手机宽度：点开。
  await page.setViewportSize({ width: 390, height: 844 });
  // 手机一步一屏：换到窄屏后停在书目信息，往下到章节预览。
  await page.getByRole("button", { name: "下一步" }).click();
  await note.click();
  await expect(bubble).toContainText("山岗：低矮的山。");
  const box = (await bubble.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.getByRole("button", { name: "导入这本书", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });
  // EPUB 的封面在导入后写入；分章依据记在版本的整理选项里。
  const bookId = new URL(page.url()).pathname.split("/").pop()!;
  const detail = (await (await page.request.get(`/api/admin/books/${bookId}`)).json()) as {
    book: { coverKey: string | null };
    version: { options: { chapterSource: string } };
  };
  expect(detail.book.coverKey).toBeTruthy();
  expect(detail.version.options.chapterSource).toBe("toc");

  // 书页的插图由服务端按当前版本给出。
  await page.getByRole("button", { name: "第1章 起点", exact: true }).click();
  await expect(picture).toHaveAttribute("src", new RegExp(`^/api/images/${bookId}/[^/]+/OEBPS/Images/pic\\.png$`));
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);

  // 下载整理稿（EPUB）：失败时说明原因、可以重试；导出的文件带插图、注脚与两级目录（#404）。
  const menuButton = page.getByRole("button", { name: "下载", exact: true });
  const exportItem = page.getByRole("button", { name: "下载整理稿（EPUB）" });
  await page.route("**/original", (route) => route.fulfill({ status: 500, json: { error: "original_missing" } }), { times: 1 });
  await menuButton.click();
  await exportItem.click();
  await expect(page.getByRole("alert")).toHaveText("EPUB 没有生成：原稿文件丢失。");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/original", async (route) => (await held, route.continue()), { times: 1 });
  await menuButton.click();
  const saving = page.waitForEvent("download");
  await exportItem.click();
  await expect(page.getByRole("button", { name: "正在生成 EPUB…" })).toBeFocused();
  // 期间打开「编辑信息」会卸载菜单，生成不中断。
  await page.getByRole("button", { name: "编辑信息" }).click();
  release();
  const exported = await saving;
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(menuButton).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(exported.suggestedFilename()).toBe("EPUB 测试书 - 测试作者.epub");
  const exportedBytes = Buffer.concat(await (await exported.createReadStream()).toArray());

  // 重新整理时再转换一次原稿 EPUB，分章依据沿用已保存的选项。
  await page.goto(`/books/${bookId}/reprocess`);
  await expect(page.getByText("当前 2 章 · 1 卷 → 新版本 2 章 · 1 卷", { exact: false })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("group", { name: "分章依据" }).getByRole("button", { name: "EPUB 目录" })).toHaveAttribute("aria-pressed", "true");
  // 宽屏底栏是普通一行，不抬高章节翻页栏；手机上底栏固定，才留出它的高度。
  const barHeight = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--phone-bar-h"));
  expect(await barHeight()).toBe("");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(barHeight).toMatch(/^[1-9]\d*px$/);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(barHeight).toBe("");

  // 导出的 EPUB 能再导入，目录、插图与注脚都还在。
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "导出.epub", mimeType: "application/epub+zip", buffer: exportedBytes });
  await expect(page.locator("#author")).toHaveValue("测试作者");
  await page.getByRole("button", { name: "第1章 起点", exact: true }).click();
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  await expect(note).toBeVisible();
});

test("batch import takes EPUB metadata; a one-entry TOC falls back to rules (#359)", async ({ page }) => {
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles([
    { name: "批量一.epub", mimeType: "application/epub+zip", buffer: testEpub({ title: "EPUB 批量书" }) },
    { name: "批量二.txt", mimeType: "text/plain", buffer: Buffer.from("第1章 开端\n　　正文。\n\n第2章 结尾\n　　正文。") },
  ]);
  const item = page.getByRole("list", { name: "批量导入的书" }).getByRole("listitem", { name: "批量一.epub" });
  await expect(item).toContainText("可导入", { timeout: 60_000 });
  await expect(item.getByRole("textbox", { name: "书名：批量一.epub" })).toHaveValue("EPUB 批量书");
  await page.getByRole("button", { name: /^导入全部可导入的/ }).click();
  await expect(item).toContainText("已导入", { timeout: 60_000 });
  const { books } = (await (await page.request.get("/api/admin/books")).json()) as { books: { id: string; title: string; coverKey: string | null }[] };
  const book = books.find((b) => b.title === "EPUB 批量书")!;
  expect(book.coverKey).toBeTruthy();
  const detail = (await (await page.request.get(`/api/admin/books/${book.id}`)).json()) as { book: { author: string; intro: string } };
  expect(detail.book).toMatchObject({ author: "测试作者", intro: "一段测试简介。" });

  // 目录只有 1 项：分章依据锁在规则识别，并提示。
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "单项目录.epub", mimeType: "application/epub+zip", buffer: testEpub({ oneTocEntry: true, title: "单项目录" }) });
  await expect(page.getByText("这本 EPUB 的目录不足 2 项，已改用规则识别。")).toBeVisible({ timeout: 60_000 });
  const source = page.getByRole("group", { name: "分章依据" });
  await expect(source.getByRole("button", { name: "规则识别" })).toHaveAttribute("aria-pressed", "true");
  await expect(source.getByRole("button", { name: "EPUB 目录" })).toBeDisabled();
  // 规则识别下第 2 章正文里像标题的行成为一章。
  await expect(page.getByRole("button", { name: "第九章 这不是标题", exact: true })).toBeVisible();
});

test("volumes fold their chapters and unfold on a jump", async ({ page }) => {
  // 第二卷缺第 2 章，异常面板可以跳到「第1章 雨夜」。
  const text = ["第一卷 风起", "第1章 开端", "　　正文。", "第2章 继续", "　　正文。", "第二卷 云涌", "第1章 雨夜", "　　正文。", "第3章 天明", "　　正文。"].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "分卷测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  // 确认导入一步同时显示章节数与卷数。
  await expect(page.getByText("4 章 · 2 卷 · 整理后")).toBeVisible({ timeout: 60_000 });

  const list = page.locator("ol").filter({ has: page.locator("[data-order]") });
  // 「第1章 雨夜」在缺号前，列表中带异常提示，按阅读顺序定位。
  const rainyNight = list.locator('button[data-order="2"]');
  const volume = list.getByRole("button", { name: /第二卷 云涌/ });
  await expect(volume).toHaveAttribute("aria-expanded", "true");
  await expect(volume).toContainText("2 章");
  await volume.click();
  await expect(volume).toHaveAttribute("aria-expanded", "false");
  await expect(rainyNight).toHaveCount(0);
  await expect(list.getByRole("button", { name: "第1章 开端", exact: true })).toBeVisible();
  // 收起的卷内有异常章节时，卷名行仍提示。
  // 缺号只供参考，卷名行用中性的提示图标，不用警告图标。
  await expect(volume).toContainText("供参考");
  await expect(volume).not.toContainText("含序号异常");

  // 跳到收起的卷中的章节时，这一卷自动展开。
  const panel = page.locator("section").filter({ hasText: "章节异常" });
  await panel.getByRole("button", { name: "第1章 雨夜", exact: true }).click();
  await expect(volume).toHaveAttribute("aria-expanded", "true");
  await expect(rainyNight).toBeVisible();
  await expect(page.locator("article[data-chapter-scroll] h2")).toHaveText("第1章 雨夜");

  // 重新整理页同时比较新旧版本的章节数与卷数。
  await page.locator("#title").fill("分卷测试");
  await page.getByRole("button", { name: "导入这本书", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });
  await page.goto(`${new URL(page.url()).pathname}/reprocess`);
  await expect(page.getByText("当前 4 章 · 2 卷 → 新版本 4 章 · 2 卷 · 整理后", { exact: false })).toBeVisible({ timeout: 60_000 });
});

test("the book page lists empty chapters; title-only author notices are not empty chapters", async ({ page }) => {
  const text = ["第1章 甲", "　　正文。", "第2章 乙", "第3章 丙", "　　正文。", "上架感言", "第4章 丁", "　　正文。"].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "空章节测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("5 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  await page.locator("#title").fill("空章节测试");
  await page.getByRole("button", { name: "导入这本书", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });

  const notice = page.getByRole("region", { name: "供参考的章节异常" });
  await expect(notice).toContainText("1 个空章节");
  await expect(notice).not.toContainText("上架感言");
  await notice.getByRole("button", { name: "第2章 乙", exact: true }).click();
  await expect(page.locator("article[data-chapter-scroll] h2")).toHaveText("第2章 乙");
  await expect(page.locator("ol button").filter({ hasText: "第2章 乙" })).toContainText("供参考");

  await page.goto("/");
  await expect(page.getByRole("listitem").filter({ hasText: "空章节测试" })).toContainText("供参考：1 个空章节");
});

test("searches titles and text and jumps to the highlighted match", async ({ page }) => {
  // 第2章很长，搜索词在第 2 页，跳转后要打开这一页并高亮。
  const filler = Array.from({ length: 1500 }, (_, k) => `　　填充第${k}段，没有要找的词。`).join("\n");
  const text = ["第1章 灯塔", "　　正文。", "第2章 海边", filler, "　　远处有一座旧灯塔。", "第3章 归来", "　　正文。"].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "搜索测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("3 章 · 整理后")).toBeVisible({ timeout: 60_000 });

  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).fill("灯塔");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText("找到 2 处")).toBeVisible();
  const results = page.getByRole("search").locator("xpath=following-sibling::div");
  await results.getByRole("button", { name: /远处有一座旧灯塔/ }).click();
  const article = page.locator("article[data-chapter-scroll]");
  await expect(article.locator("h2")).toHaveText("第2章 海边");
  await expect(article.locator("mark[data-highlight]")).toHaveText("灯塔");
  await expect(article.locator("mark[data-highlight]")).toBeInViewport();
  await expect(article.getByText(/第 2 \/ \d+ 页/)).toBeVisible();
  // 跳过去后列表收起，不盖住标出的那一处；只留一行「第几处」与上一处、下一处（#248）。
  await expect(page.getByText("第 2 / 2 处").filter({ visible: true })).toBeVisible();
  await expect(results.getByRole("button", { name: /远处有一座旧灯塔/ })).toHaveCount(0);

  // 下一处到头后回到第一处（章节标题）。
  await page.getByRole("button", { name: "下一处" }).click();
  await expect(page.getByText("第 1 / 2 处").filter({ visible: true })).toBeVisible();
  await expect(article.locator("h2")).toHaveText("第1章 灯塔");
  await expect(article.locator("mark[data-highlight]")).toHaveCount(0);
  await page.getByRole("button", { name: "结果列表" }).click();
  await expect(results.getByRole("button", { name: /章节标题/ }).locator("mark")).toHaveText("灯塔");

  // 窄屏同样收起列表，标出的那一处在视口内、不被盖住（#248）。
  // 窄屏的导入页一步一屏，回到第 3 步再搜一次。
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("navigation", { name: "导入步骤" }).getByRole("button", { name: "下一步", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).fill("灯塔");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await results.getByRole("button", { name: /远处有一座旧灯塔/ }).click();
  await expect(page.getByText("第 2 / 2 处").filter({ visible: true })).toBeVisible();
  await expect(article.locator("mark[data-highlight]")).toBeInViewport();
  await expect(results.getByRole("listitem")).toHaveCount(0);
});

test("a chapter number typo is fixed by rewriting the title number", async ({ page }) => {
  // 两个第六章、没有第七章：第二个第六章应为第七章。每章两行正文，避免清洗合并重复标题。
  const body = ["　　第一段。", "　　第二段。"];
  const text = ["第五章 开端", ...body, "第六章 黄昏", ...body, "第六章 选择", ...body, "第八章 结尾", ...body].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "笔误测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("4 章 · 整理后")).toBeVisible({ timeout: 60_000 });

  const panel = page.locator("section").filter({ hasText: "章节异常" });
  await expect(panel.getByRole("tab", { name: "序号笔误 1" })).toBeVisible();
  await expect(panel.getByRole("tab", { name: /^缺号/ })).toHaveCount(0);
  await expect(panel.getByRole("tab", { name: /^重复编号/ })).toHaveCount(0);
  // 只提示，不挡住导入。
  await expect(page.getByRole("button", { name: "导入这本书", exact: true })).toBeEnabled();

  await panel.getByRole("button", { name: "修复", exact: true }).click();
  const status = panel.locator('[role="status"][aria-live="polite"]');
  await expect(status).toHaveText("已修复：第六章 选择");
  const list = page.locator("ol").filter({ has: page.locator("[data-order]") });
  await expect(list.getByRole("button", { name: "第七章 选择", exact: true })).toBeVisible({ timeout: 30_000 });
  await panel.getByRole("tab", { name: /^已处理/ }).click();
  await expect(panel.getByText("序号笔误：「第六章 选择」已改为第 7 章")).toBeVisible();
  await expect(panel.getByText("已修复", { exact: true })).toBeVisible();
  // 批量撤销把它放回待处理。
  await panel.getByRole("checkbox", { name: "全选" }).click();
  await panel.getByRole("button", { name: /^批量撤销/ }).click();
  await expect(status).toHaveText("已撤销：第七章 选择");
  await expect(list.locator('button[data-order="2"]')).toContainText("第六章 选择", { timeout: 30_000 });
  await expect(panel.getByRole("tab", { name: "待处理 1" })).toBeVisible();
  // 忽略同样通过 aria-live 播报。
  await panel.getByRole("tab", { name: "待处理 1" }).click();
  await panel.getByRole("button", { name: "忽略", exact: true }).click();
  await expect(status).toHaveText("已忽略：第六章 选择");
});

test("jumping from a numbering anomaly shows the neighbouring chapters around it (#327)", async ({ page }) => {
  // 乙较长：中间折叠。甲在前、丙在后，都有多段，先显示挨着接缝的 3 段。
  const paras = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `　　${tag}${i + 1}。`);
  const text = ["第一章 起", ...paras("甲", 8), "第二章 承", ...paras("乙", 12), "第二章 转", ...paras("丙", 8), "第三章 合", ...paras("丁", 2)].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "接缝测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("4 章 · 整理后")).toBeVisible({ timeout: 60_000 });

  const panel = page.locator("section").filter({ hasText: "章节异常" });
  await panel.getByRole("button", { name: "第二章 承", exact: true }).click();
  const before = page.getByRole("region", { name: "上一章结尾：第一章 起" });
  const after = page.getByRole("region", { name: "下一章开头：第二章 转" });
  await expect(before).toContainText("甲6。");
  await expect(before).not.toContainText("甲5。");
  await expect(after).toContainText("丙3。");
  await expect(after).not.toContainText("丙4。");
  // 本章开头 3 段、结尾 3 段，中间 6 段折叠。
  const article = page.locator("article");
  await expect(article).toContainText("乙3。");
  await expect(article).not.toContainText("乙4。");
  await expect(article).toContainText("乙10。");

  // 往上加载更多时，接缝（本章标题）不跟着往下跑。
  const heading = page.getByRole("heading", { name: "第二章 承", level: 2 });
  const top = (await heading.boundingBox())!.y;
  await before.getByRole("button", { name: "加载更多（还有 5 段）" }).click();
  await expect(before).toContainText("甲1。");
  await expect(before.getByRole("status")).toHaveText("已加载上一章 8 段");
  expect(Math.abs((await heading.boundingBox())!.y - top)).toBeLessThan(2);
  await after.getByRole("button", { name: "加载更多（还有 5 段）" }).click();
  await expect(after).toContainText("丙8。");
  await article.getByRole("button", { name: /展开中间 6 段/ }).click();
  await expect(article).toContainText("乙4。");

  // 点邻章标题，对照那一章的前后文。
  await after.getByRole("button", { name: "第二章 转" }).click();
  await expect(page.getByRole("region", { name: "上一章结尾：第二章 承" })).toBeVisible();
  await page.getByRole("button", { name: "对照前后文", pressed: true }).click();
  await expect(page.getByRole("region", { name: /^上一章结尾/ })).toHaveCount(0);
  await expect(article).toContainText("丙4。");
  await expect(page.getByRole("heading", { name: "第二章 转", level: 2 })).toBeFocused();

  // 在列表点当前章、进入编辑，都退出对照。
  await panel.getByRole("button", { name: "第二章 承", exact: true }).click();
  await expect(before).toBeVisible();
  await page.locator("ol button[data-order='1']").click();
  await expect(before).toHaveCount(0);
  await panel.getByRole("button", { name: "第二章 承", exact: true }).click();
  await expect(before).toBeVisible();
  await editToggle(page).click();
  await expect(before).toHaveCount(0);
  await expect(page.getByRole("button", { name: "对照前后文" })).toHaveCount(0);
  await editToggle(page).click();
  await expect(before).toHaveCount(0);

  // 底栏开关（#329）：有序号异常的章节默认关闭，打开后对照，再点关掉；没有异常的章节没有开关。
  const toggle = page.getByRole("button", { name: "对照前后文" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(before).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(before).toHaveCount(0);
  await page.locator("ol button[data-order='3']").click();
  await expect(page.getByRole("heading", { name: "第三章 合", level: 2 })).toBeVisible();
  await expect(toggle).toHaveCount(0);
});

test("search can be scoped to the current chapter, and replace-all follows the scope (#356)", async ({ page }) => {
  const text = ["第一章 起", "　　他推开柴门。", "第二章 承", "　　他关上木门。", "第三章 转", "　　门外有人。"].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "本章搜索.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("3 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  const search = page.getByRole("searchbox", { name: "搜索章节标题和正文" });
  const scope = page.getByRole("group", { name: "搜索范围" });
  const found = (n: number) => page.getByText(`找到 ${n} 处`).filter({ visible: true });
  await search.fill("门");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(found(3)).toBeVisible();
  // 选第二章，切到「本章」：按原搜索词只在这一章里重新查找。
  await page.keyboard.press("Escape");
  await page.locator("ol button[data-order='1']").click();
  await scope.getByRole("button", { name: "本章" }).click();
  await expect(found(1)).toBeVisible();

  // 编辑模式：「全部替换」也只换这一章。
  await editToggle(page).click();
  await page.getByRole("textbox", { name: "替换为" }).fill("窗");
  await page.getByRole("button", { name: "全部替换（1 处）" }).click();
  await expect(page.getByRole("status", { name: "编辑状态" }).filter({ visible: true })).toHaveText("已全部替换「门」为「窗」", { timeout: 30_000 });
  await expect(page.locator("article").getByText("他关上木窗。")).toBeVisible();
  // 回到「全书」：另外两章的「门」还在。
  await scope.getByRole("button", { name: "全书" }).click();
  await expect(found(2)).toBeVisible({ timeout: 30_000 });
  // 换了范围，同一对词可以再全部替换。
  await expect(page.getByRole("button", { name: "全部替换（2 处）" })).toBeEnabled();
});

test("expanding a long folded middle in the compare view keeps the page height (#352)", async ({ page }) => {
  const paras = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `　　${tag}${i + 1}。`);
  const text = ["第一章 起", ...paras("甲", 8), "第二章 承", ...paras("乙", 300), "第二章 转", ...paras("丙", 8), "第三章 合", ...paras("丁", 2)].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "长折叠测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("4 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  await page.locator("section").filter({ hasText: "章节异常" }).getByRole("button", { name: "第二章 承", exact: true }).click();
  // 中间超过 200 段，一次展开 200 段。
  await page.locator("article").getByRole("button", { name: /^展开 200 段/ }).click();
  await expect(page.locator("article")).toContainText("乙150。");
  // 下一章开头里的 sr-only 状态行不能按整页定位，把页面撑出一大块空白。
  const heights = await page.evaluate(() => ({ doc: document.documentElement.scrollHeight, body: document.body.scrollHeight }));
  expect(heights.doc).toBeLessThanOrEqual(heights.body);
});

test("the scrape dialog groups sources and tells which requests cost points", async ({ page }) => {
  // 只拦截本应用的刮削接口：看起来已配置 DaoSearch 与阅评说；「归藏」的搜索已缓存，其他没有；第一个候选的详情已缓存；推书君出错。
  const sources = [
    { id: "daosearch", enabled: true, available: true },
    { id: "ypshuo", enabled: true, available: true },
    { id: "tuishujun", enabled: true, available: true },
  ];
  await page.route("**/api/admin/settings/scrape", (route) =>
    route.fulfill({ json: { configured: true, source: "daosearch", keyHint: "ds_t…abcd", sources } }),
  );
  await page.route("**/api/admin/scrape/search/status?*", (route) => {
    const q = new URL(route.request().url()).searchParams.get("q");
    return route.fulfill({ json: { status: q === "归藏" ? "fresh" : "none" } });
  });
  const candidate = (source: string, ref: string, title: string, cached: string) => ({ source, ref, url: "", title, author: "无名氏", coverUrl: null, platform: "qidian", cached });
  // 搜索晚一点回来，好看到读取中的提示。
  await page.route("**/api/admin/scrape/search?*", async (route) =>
    new Promise((r) => setTimeout(r, 400)).then(() => route.fulfill({
      json: {
        groups: [
          [candidate("daosearch", "qidian/1", "归藏", "fresh"), candidate("ypshuo", "47", "归藏", "none")],
          [candidate("daosearch", "qidian/2", "归藏外传", "none")],
        ],
        failures: [{ source: "tuishujun", kind: "network" }],
      },
    })),
  );
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "归藏.txt", mimeType: "text/plain", buffer: Buffer.from("第一章 开端\n　　正文。") });
  await page.getByRole("button", { name: "刮削", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("搜索关键词").fill("归藏");
  await expect(dialog.getByText("DaoSearch 搜索：已缓存，不消耗点数")).toBeVisible();
  await dialog.getByLabel("搜索关键词").fill("别的书");
  await expect(dialog.getByText("DaoSearch 搜索：消耗 5 点")).toBeVisible();
  await dialog.getByLabel("搜索关键词").fill("归藏");
  await dialog.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(dialog.getByRole("status").filter({ hasText: "正在搜索…" })).toBeVisible();
  const other = dialog.getByRole("button").filter({ hasText: "归藏外传" });
  await expect(other).toBeVisible();
  const first = dialog.getByRole("button").filter({ hasText: "归藏" }).filter({ hasNotText: "外传" });
  // 详情已缓存只写在 DaoSearch 的标签上。
  await expect(first.getByLabel("刮削源")).toHaveText("DaoSearch · 已缓存阅评说");
  await expect(other.getByLabel("刮削源")).toHaveText("DaoSearch");
  await expect(other).not.toContainText("已缓存");
  await expect(dialog.getByText("推书君：无法连接刮削源。其他刮削源的结果照常显示。")).toBeVisible();
});

test("the scrape detail switches sources, keeps per-field picks and picks tags one by one (#308)", async ({ page }) => {
  const sources = [
    { id: "daosearch", enabled: true, available: true },
    { id: "ypshuo", enabled: true, available: true },
    { id: "tuishujun", enabled: false, available: true },
  ];
  await page.route("**/api/admin/settings/scrape", (route) =>
    route.fulfill({ json: { configured: true, source: "daosearch", keyHint: "ds_t…abcd", sources } }),
  );
  await page.route("**/api/admin/scrape/search/status?*", (route) => route.fulfill({ json: { status: "fresh" } }));
  const hit = (source: string, ref: string) => ({ source, ref, url: "", title: "归藏", author: "无名氏", coverUrl: null, platform: "qidian", cached: "fresh" });
  await page.route("**/api/admin/scrape/search?*", (route) =>
    route.fulfill({ json: { groups: [[hit("daosearch", "qidian/1"), hit("ypshuo", "47")]], failures: [] } }),
  );
  const snapshot = { metrics: [], scoreScale: null, rankings: [], ratingCount: null, commentCount: null, booklistCount: null, pace: null, availability: null, refreshedAt: null };
  const book = (source: string, ref: string, extra: object) => ({
    ...hit(source, ref), intro: null, tags: [], wordCount: null, status: null, released: null, genre: null, subgenre: null, aliases: [],
    authorEn: null, sourceUpdatedAt: null, facets: [], mature: null, sourceUrl: null, alsoOn: [], snapshot, ...extra,
  });
  await page.route("**/api/admin/scrape/books?*", async (route) => {
    const source = new URL(route.request().url()).searchParams.get("source");
    // 阅评说晚一点回来，好看到切换时表格不缩。
    if (source === "ypshuo") await new Promise((r) => setTimeout(r, 500));
    return route.fulfill({
      json: {
        book: source === "daosearch"
          ? book("daosearch", "qidian/1", { intro: "道的简介" + "\n续".repeat(30), tags: ["悬疑", "仙侠"], genre: "玄幻", wordCount: 3695493, coverUrl: "http://cover.test/c.png" })
          : book("ypshuo", "47", { intro: "阅的简介", tags: ["仙侠", "群像"] }),
      },
    });
  });
  // 1×1 的 PNG：封面下方写出像素尺寸。
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await page.route("http://cover.test/**", (route) => route.fulfill({ contentType: "image/png", body: png }));
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "归藏.txt", mimeType: "text/plain", buffer: Buffer.from("第一章 开端\n　　正文。") });
  await page.getByRole("button", { name: "刮削", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "搜索", exact: true }).click();
  await dialog.getByRole("button").filter({ hasText: "无名氏" }).click();
  // 字数写精确值；封面写像素尺寸；长简介在格子里滚动。
  await expect(dialog.getByText("3,695,493 字").first()).toBeVisible();
  await expect(dialog.getByText("1×1").first()).toBeVisible();
  const intro = dialog.getByRole("region", { name: "简介" }).first();
  expect(await intro.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  // 新书：预览整列填优先级最高的源；没有「取自××」。
  const switcher = dialog.getByRole("group", { name: "查看刮削源" });
  await expect(switcher.getByRole("button", { name: "DaoSearch" })).toHaveAttribute("aria-pressed", "true");
  const previewTags = dialog.getByRole("list", { name: "预览的标签" });
  await expect(previewTags).toContainText("悬疑");
  await expect(dialog.getByText(/^取自/)).toHaveCount(0);
  // 源的标签逐个点选：点掉「悬疑」，预览里也没有了。
  const daoTags = dialog.getByRole("group", { name: "DaoSearch的标签" });
  await expect(daoTags.getByRole("button", { name: "悬疑" })).toHaveAttribute("aria-pressed", "true");
  await daoTags.getByRole("button", { name: "悬疑" }).click();
  await expect(daoTags.getByRole("button", { name: "悬疑" })).toHaveAttribute("aria-pressed", "false");
  await expect(previewTags).not.toContainText("悬疑");
  // 在预览里删掉最后一项：焦点移到这一行的「←」。
  await dialog.getByRole("button", { name: "删掉标签「仙侠」" }).click();
  await expect(dialog.getByRole("button", { name: "用DaoSearch的标签" })).toBeFocused();
  await daoTags.getByRole("button", { name: "仙侠" }).click();
  // 书名两边相同：没有「←」，按钮说明相同。
  await expect(dialog.getByRole("button", { name: "与DaoSearch的书名相同" })).toBeVisible();
  // 对话框打开时自动聚焦不弹提示，只有键盘聚焦才弹。
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "用DaoSearch的书名" })).toHaveCount(0);

  // 切到还没读的源：右边照旧（上一个源的内容变淡），表头写读取中。
  await switcher.getByRole("button", { name: "阅评说" }).click();
  await expect(dialog.getByRole("status").filter({ hasText: "读取阅评说…" })).toBeVisible();
  await expect(dialog.getByText("阅的简介")).toBeVisible();
  // 「←」把阅评说的简介填进预览；分类仍是 DaoSearch 的；垃圾桶清空、再填回来。
  // 悬停按钮有说明；列表字段写明不重复添加。
  await dialog.getByRole("button", { name: "用阅评说的简介" }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("用阅评说的简介替换预览");
  await dialog.getByRole("button", { name: "用阅评说的标签" }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("把阅评说的标签加到预览，已有的不重复添加");
  await dialog.getByRole("button", { name: "用阅评说的简介" }).click();
  await expect(dialog.getByText("道的简介")).toHaveCount(0);
  await expect(dialog.getByRole("group", { name: "分类" })).toContainText("玄幻");
  await dialog.getByRole("button", { name: "清空简介" }).click();
  await expect(dialog.getByText("阅的简介")).toHaveCount(1);
  // 按钮还在、只是不可用：焦点留在原处。
  await expect(dialog.getByRole("button", { name: "简介：已经是空的" })).toBeFocused();
  await dialog.getByRole("button", { name: "用阅评说的简介" }).click();
  // 同名标签显示为已在预览中；再点选一个新标签。
  const ypTags = dialog.getByRole("group", { name: "阅评说的标签" });
  await expect(ypTags.getByRole("button", { name: "仙侠" })).toHaveAttribute("aria-pressed", "true");
  await ypTags.getByRole("button", { name: "群像" }).click();
  await dialog.getByRole("button", { name: "写入", exact: true }).click();

  await expect(dialog).toBeHidden();
  await expect(page.locator("#intro")).toHaveValue("阅的简介");
  // 刮削预览卡片：导入后书页上的样子（#336）。
  const card = page.getByRole("region", { name: "刮削预览" });
  await expect(card.getByRole("list", { name: "刮削来源" })).toHaveText(/DaoSearch.*阅评说/);
  await expect(card).toContainText("玄幻");
  await expect(card).toContainText("群像");
  await expect(card).toContainText("369.5 万字");
  await expect(card.getByText("1×1")).toBeVisible();
  await expect(page.getByRole("button", { name: "刮削", exact: true })).toHaveCount(0);

  // 「修改」直接回到对比页，不再搜索；预览是上次记下的结果（#332）。
  await card.getByRole("button", { name: "修改" }).click();
  await expect(dialog.getByLabel("搜索关键词")).toHaveCount(0);
  await expect(dialog.getByRole("list", { name: "预览的标签" })).toContainText("群像");
  await expect(dialog.getByRole("group", { name: "分类" })).toContainText("玄幻");
  await expect(dialog.getByRole("button", { name: "只记下来源" })).toBeVisible();
  await page.keyboard.press("Escape");

  // 导入后写入的请求：分类取 DaoSearch；标签是最终列表，每项带着来源，点掉的不在里面。
  let sent: { refs: object; fields: Record<string, string>; lists: { tags: { source: string; id: string }[] } } | null = null;
  // 封面没下载下来：其余照常写入，只提示封面（#346）。
  await page.route("**/api/admin/books/*/scrape", (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, coverFailed: true } });
  });
  await page.locator("#title").fill("混选刮削测试");
  await page.getByRole("button", { name: "导入这本书", exact: true }).click();
  const notice = page.getByText("书已导入，但写入刮削的封面失败：封面下载失败，其他刮削信息已写入。");
  await expect(notice).toBeVisible({ timeout: 60_000 });
  expect(sent).toMatchObject({ refs: { daosearch: "qidian/1", ypshuo: "47" }, fields: { genre: "daosearch" } });
  expect(sent!.fields).not.toHaveProperty("intro");
  expect(sent!.lists.tags).toEqual([{ source: "daosearch", id: "仙侠" }, { source: "ypshuo", id: "群像" }]);

  // 书页重新刮削：同样只提示封面。
  await notice.getByRole("link", { name: "书详情页" }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/);
  await page.locator("section").getByRole("button", { name: "刮削", exact: true }).click();
  await dialog.getByRole("button", { name: "搜索", exact: true }).click();
  await dialog.getByRole("button").filter({ hasText: "无名氏" }).click();
  await dialog.getByRole("button", { name: /^写入（/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("alert").filter({ hasText: "封面下载失败，其他刮削信息已写入" })).toBeVisible();
});

test("the header stays on one line on phones", async ({ page }) => {
  await login(page);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const header = page.locator("header");
    await expect(header.getByRole("img", { name: "Novarium 归藏" })).toBeVisible();
    // 每个导航项的文字只占一行：文字范围的行框只有一个（同一行内的多个片段顶边相同）。
    for (const item of await header.locator("nav a").all()) {
      const lines = await item.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
      });
      expect(lines, await item.textContent() ?? "").toBe(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const logout = header.getByRole("button", { name: "退出登录" });
    const box = (await logout.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    // 导航不压到右侧的主题按钮上。
    const nav = (await header.locator("nav").boundingBox())!;
    const theme = (await header.getByRole("button", { name: /^主题/ }).boundingBox())!;
    expect(nav.x + nav.width).toBeLessThanOrEqual(theme.x);
  }
});

test("phones import one step per screen", async ({ page }) => {
  const body = ["　　第一段。", "　　第二段。"];
  // 第 1 章很长（分成多页），用来检查翻页栏不被底栏挡住。
  const long = Array.from({ length: 1200 }, (_, k) => `　　这是第1章的第${k + 1}段，用来测试手机上的翻页栏。`);
  const text = ["第1章 开端", ...long, "第2章 继续", ...body].join("\n");
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.goto("/import");
  const bar = page.getByRole("navigation", { name: "导入步骤" });
  const next = bar.getByRole("button", { name: "下一步", exact: true });
  const heading = (name: string) => page.getByRole("heading", { level: 2, name });
  await page.locator("#file").setInputFiles({ name: "一步一屏.txt", mimeType: "text/plain", buffer: Buffer.from(text) });

  // 选好原稿后停在书目信息，其他步骤不显示；操作栏吸底。
  await expect(bar).toContainText("2 / 4 书目信息");
  await expect(heading("2书目信息")).toBeVisible();
  await expect(heading("1原稿")).toBeHidden();
  await expect(heading("3检查章节")).toBeHidden();
  const box = (await bar.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(844 - 2);

  // 清空书名：检查章节一步的下一步禁用，并说明原因。
  await page.locator("#title").fill("");
  await next.click();
  await expect(heading("3检查章节")).toBeVisible();
  await expect(heading("3检查章节")).toBeFocused();
  await expect(page.getByRole("button", { name: "第1章 开端", exact: true })).toBeVisible();
  await expect(next).toBeDisabled();
  await expect(next).toHaveAccessibleDescription(/填写书名后才能导入/);

  // 回到书目信息填书名，换步不丢状态；旋转屏幕也不丢。
  await bar.getByRole("button", { name: "上一步", exact: true }).click();
  await page.locator("#title").fill("一步一屏");
  await next.click();
  await page.setViewportSize({ width: 844, height: 390 });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(bar).toContainText("3 / 4 检查章节");
  await page.getByRole("button", { name: "第1章 开端", exact: true }).click();
  await expect(page.locator("article[data-chapter-scroll] h2")).toBeVisible();
  // 读到章节中间时，翻页栏停在底栏上方，可以直接点（被挡住时点击会失败）。
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.locator("article[data-chapter-scroll]").getByRole("button", { name: "下一页" }).click();
  await expect(page.getByText(/第 2 \/ \d 页/)).toBeVisible();
  // 在长正文中间不需要滚回顶部，可以直接通过吸底工具栏返回章节列表。
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
  await page.locator("article[data-chapter-scroll]").getByRole("button", { name: "章节列表", exact: true }).click();
  await expect(page.locator("article[data-chapter-scroll]")).toBeHidden();
  await expect(page.getByRole("button", { name: "第1章 开端", exact: true })).toBeVisible();
  await next.click();
  await expect(page.locator("#title")).toBeHidden();
  await bar.getByRole("button", { name: "上一步", exact: true }).click();
  await bar.getByRole("button", { name: "上一步", exact: true }).click();
  await expect(page.locator("#title")).toHaveValue("一步一屏");
  await next.click();
  await next.click();
  await expect(page.getByText("2 章 · 整理后")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await bar.getByRole("button", { name: "导入这本书", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });
  await expect(page.getByText("一步一屏").first()).toBeVisible();
});

test("deletes a book and manages tokens through accessible confirmation dialogs", async ({ page }) => {
  await login(page);

  // 导入一本测试书，验证通过可访问 Dialog 取消与确认删除。
  await page.goto("/import");
  await page.locator("#file").setInputFiles({
    name: "待删测试书.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("第1章 开端\n　　测试正文。\n"),
  });
  await expect(page.getByText("1 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "导入这本书", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });

  // 封面操作只在编辑信息时显示。
  await expect(page.getByText("上传封面", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "编辑信息", exact: true }).click();
  await expect(page.getByText("上传封面", { exact: true })).toBeVisible();
  // 上传超过 5 MB 的封面时在卡片内用 role="alert" 提示，不弹原生 alert。
  await page.locator('input[type="file"][accept^="image/"]').setInputFiles({
    name: "oversized.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
  });
  await expect(page.getByRole("alert")).toHaveText("封面不能超过 5 MB。");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByText("上传封面", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);

  const deleteBookBtn = page.getByRole("button", { name: "删除这本书", exact: true });
  await expect(deleteBookBtn).toHaveAttribute("data-variant", "destructive");
  await deleteBookBtn.click();
  const bookDialog = page.getByRole("dialog", { name: "删除《待删测试书》？" });
  await expect(bookDialog).toBeVisible();
  await expect(bookDialog).toContainText("移到回收站，保留 30 天");
  // 按 Escape 关闭弹窗不删除。
  await page.keyboard.press("Escape");
  await expect(bookDialog).toBeHidden();
  await expect(page).toHaveURL(/\/books\/[^/]+$/);

  await deleteBookBtn.click();
  await expect(bookDialog).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: "待删测试书" });
  const deleted = page.getByRole("status").filter({ hasText: "《待删测试书》已移到回收站" });
  await bookDialog.getByRole("button", { name: "移到回收站", exact: true }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
  await expect(row).toHaveCount(0);

  await test.step("undo, then restore and purge from the recycle bin (#398)", async () => {
    await deleted.getByRole("button", { name: "撤销" }).click();
    await expect(row).toBeVisible();
    await expect(deleted).toHaveCount(0);

    const remove = async () => {
      await row.getByRole("link").click();
      await deleteBookBtn.click();
      await bookDialog.getByRole("button", { name: "移到回收站", exact: true }).click();
      await expect(deleted).toBeVisible();
      await page.getByRole("link", { name: /^回收站（\d+）$/ }).click();
    };
    await remove();
    await expect(row).toContainText("还剩 30 天");
    await page.route("**/api/admin/trash/*/restore", (route) => route.abort(), { times: 1 });
    await row.getByRole("button", { name: "恢复《待删测试书》" }).click();
    await expect(page.getByRole("alert")).toContainText("《待删测试书》恢复失败");
    await row.getByRole("button", { name: "恢复《待删测试书》" }).click();
    await expect(page.getByRole("status")).toContainText("《待删测试书》已放回书库");
    await expect(row).toHaveCount(0);

    await page.getByRole("main").getByRole("link", { name: "书库" }).click();
    await remove();
    await row.getByRole("button", { name: "彻底删除《待删测试书》" }).click();
    const purge = page.getByRole("dialog", { name: "彻底删除《待删测试书》？" });
    await expect(purge).toContainText("不能恢复");
    await purge.getByRole("button", { name: "彻底删除", exact: true }).click();
    await expect(purge).toBeHidden();
    await expect(row).toHaveCount(0);

    // 清空其余的书后，书库不再显示入口。
    const empty = page.getByRole("button", { name: "清空回收站" });
    if (await empty.isVisible()) {
      await empty.click();
      await page.getByRole("dialog").getByRole("button", { name: "彻底删除", exact: true }).click();
    }
    await expect(page.getByText("回收站是空的")).toBeVisible();
    await page.getByRole("main").getByRole("link", { name: "书库" }).click();
    await expect(page.getByRole("link", { name: "导入" })).toBeVisible();
    await expect(page.getByRole("link", { name: /^回收站/ })).toHaveCount(0);
  });

  // 访问令牌页：删除强于撤销；撤销与删除均通过 Dialog 确认。
  await page.goto("/tokens");
  await page.locator("#token-name").fill("测试令牌");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  const tokenCard = page.getByRole("listitem").filter({ hasText: "测试令牌" });
  await expect(tokenCard).toBeVisible();
  const address = tokenCard.locator("input[readonly]");
  const legado = tokenCard.getByRole("button", { name: "阅读（Legado）" });
  await expect(legado).toHaveAttribute("aria-pressed", "true");
  const originalUrl = await address.inputValue();
  await tokenCard.getByRole("button", { name: "轻悦时光" }).click();
  await expect(address).toHaveValue(`${originalUrl}/qysg.json`);
  await expect(tokenCard.getByText("书源 JSON")).toHaveCount(0);
  const openLegado = tokenCard.getByRole("link", { name: "在阅读中打开" });
  await expect(openLegado).toHaveCount(0);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await tokenCard.getByRole("button", { name: "复制导入地址" }).click();
  await expect(tokenCard.getByText("已复制")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await address.inputValue());
  await legado.click();
  await expect(address).toHaveValue(originalUrl);
  await expect(openLegado).toBeVisible();
  await expect(tokenCard.getByText("复制导入地址")).toBeVisible();
  await page.evaluate(async () => {
    await navigator.clipboard.writeText("等待复制");
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  });
  await tokenCard.getByRole("button", { name: "轻悦时光" }).click();
  await tokenCard.getByRole("button", { name: "复制导入地址" }).click();
  await expect(tokenCard.getByText("已复制")).toBeVisible();
  await page.evaluate(() => Reflect.deleteProperty(navigator, "clipboard"));
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await address.inputValue());
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error("denied");
    };
  });
  await tokenCard.getByRole("button", { name: "已复制" }).click();
  await expect(tokenCard.getByRole("alert")).toContainText("请手动复制");
  await legado.click();
  await expect(tokenCard.getByRole("alert")).toHaveCount(0);
  // 切换客户端后才完成的复制不能让新地址显示「已复制」。
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => new Promise<void>((resolve) => {
      window.addEventListener("finish-copy", () => resolve(), { once: true });
    });
  });
  await tokenCard.getByRole("button", { name: "复制导入地址" }).click();
  await tokenCard.getByRole("button", { name: "轻悦时光" }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("finish-copy")));
  await expect(tokenCard.getByText("复制导入地址")).toBeVisible();
  const revokeBtn = tokenCard.getByRole("button", { name: "撤销", exact: true });
  const deleteTokenBtn = tokenCard.getByRole("button", { name: "删除", exact: true });
  await expect(revokeBtn).toHaveAttribute("data-variant", "outline");
  await expect(deleteTokenBtn).toHaveAttribute("data-variant", "destructive");

  await revokeBtn.click();
  const revokeDialog = page.getByRole("dialog", { name: "撤销「测试令牌」？" });
  await expect(revokeDialog).toBeVisible();
  await expect(revokeDialog).toContainText("立即无法读取书库");
  await revokeDialog.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(revokeDialog).toBeHidden();
  await expect(tokenCard.getByText("已撤销")).toBeVisible();

  await deleteTokenBtn.click();
  const deleteDialog = page.getByRole("dialog", { name: "删除「测试令牌」？" });
  await expect(deleteDialog).toBeVisible();
  await expect(deleteDialog).toContainText("不能恢复");
  await deleteDialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect(deleteDialog).toBeHidden();
  await expect(tokenCard).toHaveCount(0);
});

test("asks to refresh when the processing worker of an outdated page is gone", async ({ page }) => {
  await login(page);
  await page.goto("/import");
  // 部署新版本后，旧页面引用的 Worker 脚本已不存在，线上按单页应用返回首页 HTML。
  await page.route(/process\.worker/, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html>" }));
  await page.locator("#file").setInputFiles({ name: "旧页面.txt", mimeType: "text/plain", buffer: Buffer.from("第1章 开端\n　　正文。") });
  await expect(page.getByText("网页已更新到新版本，请刷新页面后再试。")).toBeVisible({ timeout: 60_000 });
});

test("guards leaving an unsaved import and shows a one-time success message after import", async ({ page }) => {
  await login(page);

  // 没有载入原稿时直接离开，不弹窗。
  await page.goto("/import");
  const beforeUnloadEmpty = await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(beforeUnloadEmpty).toBe(false);
  await page.getByRole("main").getByRole("link", { name: "书库", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  // 载入并整理出预览后离开，必须先确认。
  await page.goto("/import");
  await page.locator("#file").setInputFiles({
    name: "离开拦截测试.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("第1章 开端\n　　第一段。\n"),
  });
  await expect(page.getByText("1 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  const beforeUnloadUnsaved = await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(beforeUnloadUnsaved).toBe(true);

  await page.getByRole("main").getByRole("link", { name: "书库", exact: true }).click();
  const leaveDialog = page.getByRole("dialog", { name: "离开导入页？" });
  await expect(leaveDialog).toBeVisible();
  await leaveDialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(leaveDialog).toBeHidden();
  await expect(page).toHaveURL(/\/import$/);

  // 确认离开后跳转回书库。
  await page.getByRole("main").getByRole("link", { name: "书库", exact: true }).click();
  await expect(leaveDialog).toBeVisible();
  await leaveDialog.getByRole("button", { name: "离开", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  // 完成导入后跳转书详情页不拦截，且只显示一次导入成功提示与下一步入口。
  await page.goto("/import");
  await page.locator("#file").setInputFiles({
    name: "导入提示测试.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("第1章 开端\n　　第一段。\n"),
  });
  await expect(page.getByText("1 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "导入这本书", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });
  await expect(leaveDialog).toHaveCount(0);

  const banner = page.getByRole("status").filter({ hasText: "已导入《导入提示测试》" });
  await expect(banner).toBeVisible();
  await expect(banner.getByRole("link", { name: "配置书源" })).toBeVisible();
  await expect(banner.getByRole("link", { name: "配置刮削" })).toBeVisible();

  // 刷新后不再重复显示。
  await page.reload();
  await expect(page.getByText("导入提示测试").first()).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "已导入《导入提示测试》" })).toHaveCount(0);
});

test("phones keep book chapter list within two screens and show tab scroll hints", async ({ page }) => {
  const viewport = { width: 390, height: 844 };
  await page.setViewportSize(viewport);
  await login(page);

  await page.goto("/import");
  const text = [
    "第1章 开始",
    "第3章 缺号",
    "第4章 正常",
    "第5章 正常",
    "第6章 正常",
    "第70章 笔误",
    "第8章 正常",
    "第9章 重复甲",
    "第9章 重复乙",
    "第10章 正常",
    "第12章 乱序前",
    "第11章 乱序后",
    "第13章 结尾",
    "第1章 新卷",
    "第2章 新卷续",
  ]
    .map((title, index) => `${title}\n　　第 ${index + 1} 段正文内容。`)
    .join("\n\n");
  await page.locator("#file").setInputFiles({
    name: "手机紧凑测试.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(text),
  });

  // 步骤 2 填入长简介，再推进到步骤 3 验证横向滚动标签提示。
  const bar = page.getByRole("navigation", { name: "导入步骤" });
  await expect(bar).toContainText("2 / 4 书目信息", { timeout: 60_000 });
  const longIntro = Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 行长简介内容，用来验证手机端默认折叠并在展开后显示全文。`).join("\n");
  await page.getByLabel("简介").fill(longIntro);
  await bar.getByRole("button", { name: "下一步", exact: true }).click();
  await expect(bar).toContainText("3 / 4 检查章节");

  // 类型标签行在 390px 上横向溢出时显示右侧渐隐提示，滚到最右后切换为左侧提示。
  // Linux CI 无中文字体时标签更窄，用 320px 窄手机宽度确保类型标签行稳定溢出。
  await page.setViewportSize({ width: 320, height: 844 });
  await page.getByRole("tab", { name: /^全部 / }).click();
  for (const list of await page.getByRole("tablist").all()) {
    const overflowY = await list.evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(overflowY).toBe(false);
  }
  const kindList = page.getByRole("tablist").nth(1);
  const kindWrap = kindList.locator("..");
  await expect(kindWrap.locator('[data-scroll-hint="right"]')).toBeVisible();
  await expect(kindWrap.locator('[data-scroll-hint="left"]')).toHaveCount(0);
  await kindList.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
    el.dispatchEvent(new Event("scroll"));
  });
  await expect(kindWrap.locator('[data-scroll-hint="left"]')).toBeVisible();
  await expect(kindWrap.locator('[data-scroll-hint="right"]')).toHaveCount(0);
  await page.setViewportSize(viewport);

  // 忽略阻断项后完成导入，检查书页在 390px 下的紧凑布局。
  await page.getByRole("tab", { name: /^待处理 / }).click();
  await page.getByRole("checkbox", { name: "全选" }).click();
  await page.getByRole("button", { name: /^批量忽略/ }).click();
  await bar.getByRole("button", { name: "下一步", exact: true }).click();
  await bar.getByRole("button", { name: "导入这本书", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });

  const title = page.getByRole("heading", { level: 1, name: "手机紧凑测试" });
  await expect(title).toBeVisible();
  const expand = page.getByRole("button", { name: "展开", exact: true });
  await expect(expand).toBeVisible();

  const chapterList = page.locator("ol").first();
  const collapsedTop = (await chapterList.boundingBox())!.y;
  expect(collapsedTop).toBeLessThan(viewport.height * 2);

  await expand.click();
  const collapse = page.getByRole("button", { name: "收起", exact: true });
  await expect(collapse).toBeVisible();
  const expandedTop = (await chapterList.boundingBox())!.y;
  expect(expandedTop).toBeGreaterThan(collapsedTop);

  await collapse.click();
  await expect(expand).toBeVisible();
});

test("admin UI polish: 24h dates, collapsed details, unified settings save, and no-AI leave-note hint", async ({ page }) => {
  await login(page);

  // 书库不再显示「服务状态」页脚。
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "书库" })).toBeVisible();
  await expect(page.getByText("服务状态")).toHaveCount(0);

  // 访问令牌：24 小时制日期，书源 JSON 默认折叠、网络导入直接可见。
  await page.goto("/tokens");
  await page.locator("#token-name").fill("格式验证");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page.getByText(/创建于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/)).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "网络导入" })).toBeVisible();
  const jsonSummary = page.locator("summary", { hasText: "书源 JSON" });
  await expect(jsonSummary).toBeVisible();
  await expect(page.getByRole("button", { name: "复制书源 JSON" })).toBeHidden();
  await jsonSummary.click();
  await expect(page.getByRole("button", { name: "复制书源 JSON" })).toBeVisible();

  // 设置页：每张卡片底部的保存按钮未修改时禁用，修改后可保存并内联显示「已保存」。
  await page.goto("/settings");
  const saveButtons = page.getByRole("button", { name: "保存", exact: true });
  // DaoSearch 密钥的保存按钮在折叠的密钥表单里，不算。
  await expect(saveButtons).toHaveCount(3);
  for (const button of await saveButtons.all()) {
    await expect(button).toBeDisabled();
  }
  await page.getByLabel("段首缩进").click();
  await expect(saveButtons.first()).toBeEnabled();
  await saveButtons.first().click();
  await expect(page.getByText("已保存")).toBeVisible();
  await expect(saveButtons.first()).toBeDisabled();

  // 无 AI 且正文中含独立请假条时，异常面板提示一次；导入后书页「整理选项」默认折叠。
  await page.goto("/import");
  await page.locator("#file").setInputFiles({
    name: "请假条提示测试.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("第1章 开端\n　　第一段正文。\n请假条\n　　今天停更一天。\n第2章 继续\n　　第二段正文。\n"),
  });
  await expect(page.getByText(/正文中发现 \d+ 处疑似请假条或作者公告短行/)).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "导入这本书", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });
  const optionsSummary = page.locator("summary", { hasText: "整理选项" });
  await expect(optionsSummary).toBeVisible();
  await expect(page.getByText(/章节正则：内置规则/)).toBeHidden();
  await optionsSummary.click();
  await expect(page.getByText(/章节正则：内置规则/)).toBeVisible();

  // 非破坏性操作按钮（编辑信息、重新整理）在同一操作区。
  const editBtn = page.getByRole("button", { name: "编辑信息", exact: true });
  await expect(editBtn).toBeVisible();
  await expect(editBtn.locator("..").getByRole("link", { name: "重新整理", exact: true })).toBeVisible();

  // 筛选面板的「有异常」隐藏正常的书，「正常」保留它。书库里要有一本有异常（缺第 2 章）的书，才有这个选项。
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  const [gapId, gapVersion] = [crypto.randomUUID(), crypto.randomUUID()];
  await page.request.put(`/api/admin/books/${gapId}/original`, { data: Buffer.from("原稿") });
  await page.request.put(`/api/admin/books/${gapId}/versions/${gapVersion}/text`, { data: Buffer.from("正文一。正文三。") });
  const chapters = [1, 3].map((number, order) => ({ order, title: `第${number}章`, number, byteOffset: order * 12, byteLength: 12 }));
  expect((await page.request.post("/api/admin/books", { data: { id: gapId, versionId: gapVersion, title: "筛选缺章测试", originalName: "a.txt", options, chapters } })).status()).toBe(201);
  await page.goto("/");
  await page.getByRole("button", { name: /^筛选/ }).click();
  const issuesToggle = page.getByRole("group", { name: "整理" }).getByRole("button", { name: /^有异常/ });
  await expect(issuesToggle).toHaveAttribute("aria-pressed", "false");
  await issuesToggle.click();
  await expect(issuesToggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "筛选（1）" })).toBeVisible();
  await expect(page.getByRole("link", { name: "筛选缺章测试" })).toBeVisible();
  await expect(page.getByRole("link", { name: "请假条提示测试" })).toHaveCount(0);
  await issuesToggle.click();
  await expect(page.getByRole("link", { name: "请假条提示测试" })).toBeVisible();
  const cleanToggle = page.getByRole("group", { name: "整理" }).getByRole("button", { name: /^正常/ });
  await cleanToggle.click();
  await expect(cleanToggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("link", { name: "请假条提示测试" })).toBeVisible();
  await expect(page.getByRole("link", { name: "筛选缺章测试" })).toHaveCount(0);
  await cleanToggle.click();
});

test("the theme follows the browser until the owner picks one", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await login(page);
  const html = page.locator("html");
  const toggle = page.getByRole("button", { name: /^主题：/ });
  await expect(html).toHaveClass(/dark/);
  await expect(toggle).toHaveAccessibleName("主题：跟随系统，点击切换为浅色");
  // 跟随系统时，浏览器换成浅色，页面立即跟着变。
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html).not.toHaveClass(/dark/);

  await toggle.click();
  await expect(toggle).toHaveAccessibleName(/^主题：浅色/);
  await toggle.click();
  await expect(html).toHaveClass(/dark/);
  // 手动选的深色在刷新后保留，且不受浏览器设置影响。
  await page.reload();
  await expect(html).toHaveClass(/dark/);
  await expect(toggle).toHaveAccessibleName(/^主题：深色/);
  await toggle.click();
  await expect(html).not.toHaveClass(/dark/);
});

test("the library filters by scraped genre, status, platform, audience and tags", async ({ page }) => {
  const book = (id: string, title: string, extra: Record<string, unknown>) => ({
    id, title, author: "", aliases: [], chapterCount: 10, textSize: 1000, coverKey: null,
    createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", processedAt: "2026-12-01T00:00:00Z",
    health: { anomalies: {}, emptyChapters: 0 }, genre: null, subgenre: null, serialStatus: null, scrapeRef: null, facets: null, tags: [],
    ...extra,
  });
  // 只拦截书库列表：三本合成的书，刮削字段各不相同。
  await page.route("**/api/admin/books", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { books: [
          book("a", "甲书", { genre: "玄幻", serialStatus: "completed", scrapeRef: "qidian/1",
            tags: ["系统", "穿越", "标1", "标2", "标3", "标4", "标5", "标6", "标7", "标8", "标9", "标10", "标11"],
            facets: [{ key: "audience", label: "Audience", value: "Male", raw: "male" }] }),
          book("b", "乙书", { genre: "言情", serialStatus: "ongoing", scrapeRef: "jjwxc/2", tags: ["穿越"] }),
          book("c", "丙书", {}),
        ] } })
      : route.fallback(),
  );
  await login(page);
  await page.goto("/");
  const titles = page.getByRole("listitem").locator("span.font-medium");
  const toggle = page.getByRole("button", { name: /^筛选/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  const panel = page.getByRole("region", { name: "筛选书库" });
  await expect(panel.getByRole("group", { name: "读者" })).toContainText("男频");
  // 标签只列 12 个，其余收进「更多」。
  const tags = panel.getByRole("group", { name: "标签" });
  await expect(tags.locator("button[aria-pressed]")).toHaveCount(12);
  await tags.getByRole("button", { name: "更多（1）" }).click();
  await expect(tags.locator("button[aria-pressed]")).toHaveCount(13);
  await tags.getByRole("button", { name: "收起" }).click();

  await panel.getByRole("group", { name: "标签" }).getByRole("button", { name: /^穿越/ }).click();
  await expect(titles).toHaveText(["甲书", "乙书"]);
  await expect(page.getByText("显示 2 / 3 本")).toBeVisible();
  // 不同组同时满足。
  await panel.getByRole("group", { name: "平台" }).getByRole("button", { name: /^晋江/ }).click();
  await expect(titles).toHaveText(["乙书"]);
  await expect(toggle).toHaveAccessibleName("筛选（2）");
  // 跨组组合后没有书的值变淡，仍可点。
  await expect(panel.getByRole("group", { name: "读者" }).getByRole("button", { name: /^男频/ })).toHaveClass(/opacity-50/);
  // 返回书库时搜索词和筛选都还在；收起面板后已选摘要里可以单独移除。
  const search = page.getByRole("searchbox", { name: "搜索书库" });
  await search.fill("乙");
  await page.reload();
  await expect(search).toHaveValue("乙");
  await expect(titles).toHaveText(["乙书"]);
  await search.fill("");
  await page.getByRole("button", { name: "移除筛选：平台 晋江" }).click();
  await expect(titles).toHaveText(["甲书", "乙书"]);
  await toggle.click();
  await panel.getByRole("group", { name: "平台" }).getByRole("button", { name: /^晋江/ }).click();
  await panel.getByRole("group", { name: "读者" }).getByRole("button", { name: /^男频/ }).click();
  await expect(page.getByText("没有符合所选筛选的书。")).toBeVisible();
  await page.getByRole("button", { name: "清除筛选" }).click();
  await expect(titles).toHaveCount(3);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // 手机上排序是下拉，分段控件隐藏。
  await expect(page.getByRole("group", { name: "排序" })).toBeHidden();
  const sortSelect = page.getByRole("combobox", { name: "排序" });
  await sortSelect.selectOption({ label: "书名" });
  await page.reload();
  await expect(sortSelect).toHaveValue("title");
});

test("a page that throws offers a refresh and a way back to the library", async ({ page }) => {
  await login(page);
  const broken = "**/api/admin/books";
  await page.route(broken, (route) => route.fulfill({ json: { books: {} } }));
  await page.goto("/");
  const alert = page.getByRole("alert");
  await expect(alert.getByRole("heading", { name: "页面出错了" })).toBeVisible();
  await page.getByText("错误信息", { exact: true }).click();
  await expect(page.getByText(/^TypeError: /)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.unroute(broken);
  await page.getByRole("button", { name: "刷新页面" }).click();
  await expect(page.getByRole("heading", { name: "书库", exact: true })).toBeVisible();
  await expect(alert).toHaveCount(0);
  await page.route(broken, (route) => route.fulfill({ json: { books: {} } }));
  await page.goto("/stats");
  await expect(alert).toBeVisible();
  await page.unroute(broken);
  await page.getByRole("link", { name: "回书库" }).click();
  await expect(page.getByRole("heading", { name: "书库", exact: true })).toBeVisible();
  // 会话都读不到时，两个出口也在。
  await page.route("**/api/auth/session", (route) => route.fulfill({ status: 500, json: {} }));
  await page.reload();
  await expect(alert).toBeVisible();
  await expect(page.getByRole("link", { name: "回书库" })).toBeVisible();
});

test("the statistics page links to books and to the filtered library", async ({ page, context }) => {
  const book = (id: string, title: string, author: string, released: string | null, tags: string[]) => ({
    id, title, author, aliases: [], chapterCount: 10, textSize: 1000, coverKey: null,
    createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", processedAt: "2026-12-01T00:00:00Z",
    health: { anomalies: {}, emptyChapters: 0 }, genre: null, subgenre: null, serialStatus: null, scrapeRef: null, facets: null, reading: null,
    released: released && { date: released, precision: "day", estimated: false }, tags,
  });
  await context.route("**/api/admin/books", (route) =>
    route.fulfill({ json: { books: [
      book("a", "甲书", "张三", "2001-05-01", ["穿越"]),
      book("b", "乙书", "张三", "2005", ["穿越", "2021"]),
      book("c", "丙书", "李四", "2021-02", ["2021"]),
      book("d", "丁书", "王五", null, []),
    ] } }),
  );
  await context.route("**/api/admin/groups", (route) => route.fulfill({ json: { groups: [{ id: "g", name: "空分组" }] } }));
  await login(page);
  await page.goto("/");
  const titles = page.getByRole("listitem").locator("span.font-medium");
  const search = page.getByRole("searchbox", { name: "搜索书库" });
  const open = async (name: string | RegExp) => {
    await page.getByRole("link", { name: "统计", exact: true }).click();
    await page.getByRole("link", { name, exact: true }).click();
  };

  // 换掉书库里原有的分组、搜索词与筛选，网址参数随后去掉。
  await page.getByRole("tab", { name: "空分组" }).click();
  await search.fill("丁");
  await open("标签「穿越」，2 本，在书库查看");
  await expect(titles).toHaveText(["甲书", "乙书"]);
  await expect(search).toHaveValue("");
  await expect(page).toHaveURL(/\/$/);
  // 后退回到统计页。
  await page.goBack();
  await expect(page).toHaveURL(/\/stats$/);
  // 像数字的标签也能带过去。
  await open("标签「2021」，2 本，在书库查看");
  await expect(titles).toHaveText(["乙书", "丙书"]);
  await open(/张三.*甲书、乙书/);
  await expect(titles).toHaveText(["甲书", "乙书"]);
  // 「更早」带上所有更早的年份；之后改的筛选刷新后还在。
  await open("更早首发，2 本，在书库查看");
  await expect(titles).toHaveText(["甲书", "乙书"]);
  await page.getByRole("button", { name: "移除筛选：首发年份 2005 年" }).click();
  await page.reload();
  await expect(titles).toHaveText(["甲书"]);
  // 写错的网址参数不起作用，也不清掉记住的筛选。
  for (const wrong of ["/?tag=abc", "/?utm=1"]) {
    await page.goto(wrong);
    await expect(titles).toHaveText(["甲书"]);
  }
  await page.getByRole("button", { name: /^筛选/ }).click();
  const panel = page.getByRole("region", { name: "筛选书库" });
  await expect(panel.getByRole("group", { name: "首发年份" }).getByRole("button")).toHaveText(["2021 年", "2005 年", "2001 年"]);
  await expect(panel.getByRole("group", { name: "作者" }).getByRole("button")).toHaveText(["张三"]);

  // 没有书的年份不能点；书名打开详情。
  await page.getByRole("link", { name: "统计", exact: true }).click();
  await expect(page.getByRole("link", { name: /^2010/ })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "书库之最" }).getByRole("link").first()).toHaveAttribute("href", "/books/a");
  // 在新标签页打开也一样。
  const href = await page.getByRole("link", { name: "2021 年首发，1 本，在书库查看" }).getAttribute("href");
  const tab = await context.newPage();
  await tab.goto(href!);
  await expect(tab.getByRole("listitem").locator("span.font-medium")).toHaveText(["丙书"]);
  await page.getByRole("link", { name: "《甲书》" }).click();
  await expect(page).toHaveURL(/\/books\/a$/);
});

test("imports several TXT files in one batch", async ({ page }) => {
  await login(page);
  await page.goto("/import");
  const txt = (name: string, titles: string[]) => ({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(titles.map((t, i) => `${t}\n　　第 ${i + 1} 段正文。`).join("\n\n")),
  });
  const files = [
    txt("批量甲.txt", ["第1章 开端", "第2章 继续", "第3章 结尾"]),
    txt("批量乙.txt", ["第1章 开端", "第3章 乱序前", "第2章 乱序后", "第4章 结尾"]),
    { name: "封面.jpg", mimeType: "image/jpeg", buffer: Buffer.from("x") },
  ];
  await page.locator("#file").setInputFiles(files);

  await expect(page.getByRole("heading", { name: "批量导入 2 本" })).toBeVisible();
  await expect(page.getByText("封面.jpg：不是 TXT 或 EPUB 文件")).toBeVisible();
  const list = page.getByRole("list", { name: "批量导入的书" });
  const a = list.getByRole("listitem", { name: "批量甲.txt" });
  const b = list.getByRole("listitem", { name: "批量乙.txt" });
  await expect(a).toContainText("可导入", { timeout: 60_000 });
  await expect(a).toContainText("3 章");
  await expect(b).toContainText("需检查", { timeout: 60_000 });
  await expect(a.getByRole("textbox", { name: "书名：批量甲.txt" })).toHaveValue("批量甲");
  const importAll = page.getByRole("button", { name: /^导入全部可导入的/ });
  await expect(importAll).toHaveText("导入全部可导入的（1）");

  // 「检查」里忽略乱序后，这本也可以导入。
  await b.getByRole("button", { name: "检查", exact: true }).click();
  await b.getByRole("tab", { name: /^待处理 / }).click();
  await b.getByRole("checkbox", { name: "全选" }).click();
  await b.getByRole("button", { name: /^批量忽略/ }).click();
  await expect(b).toContainText("可导入");
  await expect(importAll).toHaveText("导入全部可导入的（2）");

  // 离开前确认。
  await page.getByRole("main").getByRole("link", { name: "书库", exact: true }).click();
  const leave = page.getByRole("dialog", { name: "离开导入页？" });
  await expect(leave).toContainText("还有 2 本没有导入");
  await leave.getByRole("button", { name: "取消", exact: true }).click();

  await importAll.click();
  await expect(a).toContainText("已导入", { timeout: 60_000 });
  await expect(b).toContainText("已导入", { timeout: 60_000 });
  await expect(b.getByRole("link", { name: "查看" })).toBeVisible();

  // 再导入同一份原稿：重名，默认跳过；可改为仍导入为新书。
  await page.getByRole("button", { name: "重新选择文件" }).click();
  await page.locator("#file").setInputFiles([files[0]!, txt("批量丙.txt", ["第1章 开端"])]);
  const again = page.getByRole("list", { name: "批量导入的书" }).getByRole("listitem", { name: "批量甲.txt" });
  await expect(again).toContainText("重名", { timeout: 60_000 });
  await expect(page.getByRole("button", { name: /^导入全部可导入的/ })).toHaveText("导入全部可导入的（1）");
  await again.getByRole("button", { name: "仍导入为新书" }).click();
  await expect(page.getByRole("button", { name: /^导入全部可导入的/ })).toHaveText("导入全部可导入的（2）");

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("edit mode edits, splits and deletes paragraphs, blocks on orphaned edits, and the book page opens it", async ({ page }) => {
  const text = ["第一章 开端", "　　第一段。", "　　第二段。", "　　他说，", "　　好的。", "第二章 结尾", "　　完。"].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "编辑测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("2 章 · 整理后")).toBeVisible({ timeout: 60_000 });

  const article = page.locator("article[data-chapter-scroll]");
  const toggle = editToggle(page);
  // 其他测试都用 data-edit-toggle 找开关；读屏名字只在这里断言（#294）。
  await expect(toggle).toHaveAccessibleName("编辑");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  // 编辑时按钮写动作「退出编辑」，读屏名字跟着看得见的文字（#260、#268、#285）。
  await expect(toggle).toHaveText("退出编辑");
  await expect(toggle).toHaveAccessibleName("退出编辑");
  // 宽屏编辑工具栏一行放得下，搜索框不被挤窄（#274）。
  expect((await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).boundingBox())!.width).toBeGreaterThanOrEqual(160);
  // 进入编辑时页面在滚动：同一时刻量两个按钮的顶边。
  const tops = await page.evaluate(() =>
    ["[data-edit-toggle]", "button[aria-describedby='import-status']"].map((s) => [...document.querySelectorAll<HTMLElement>(s)].find((el) => el.offsetParent)!.getBoundingClientRect().top),
  );
  expect(Math.abs(tops[0]! - tops[1]!)).toBeLessThan(4);
  const field = article.getByRole("textbox", { name: "修改这一段" });

  // 改一段并拆成两段（Shift+Enter 在输入框中换行），Enter 保存。
  // 输入框保留段首缩进（#274）。段首有没有空白取决于默认整理选项（别的测试可能改过），按这一段实际的来。
  const lead = await article.getByRole("button", { name: /第一段。/ }).evaluate((el) => /^\s/.test(el.textContent ?? ""));
  await article.getByRole("button", { name: /第一段。/ }).click();
  await expect(field).toHaveCSS("text-indent", lead ? /^[1-9]/ : "0px");
  // 字数离上限远时不显示（#260）。
  await expect(article.getByText("/10,000 字", { exact: false })).toHaveCount(0);
  await field.fill("改过的一段。");
  await field.press("Shift+Enter");
  await field.pressSequentially("拆出的一段。");
  await field.press("Enter");
  await expect(article.getByRole("button", { name: /拆出的一段。/ })).toBeVisible({ timeout: 30_000 });
  // 整理期间这一段先显示新文字并标「整理中…」；等整理完再做下一步。
  await expect(article.getByText("整理中…")).toHaveCount(0, { timeout: 30_000 });
  await expect(article.getByRole("button", { name: /改过的一段。/ })).toBeVisible();
  // 保存后焦点回到这一段；整理期间按钮只是 aria-disabled，焦点不丢。
  await expect(article.getByRole("button", { name: /改过的一段。/ })).toBeFocused();
  // 有了修改，「前一处 / 后一处修改」也在工具栏里：最挤的时候仍是一行（#274）。
  await expect(page.getByRole("button", { name: "后一处修改" })).toBeVisible();
  const topsWithNav = await page.evaluate(() =>
    ["[data-edit-toggle]", "button[aria-describedby='import-status']"].map((s) => [...document.querySelectorAll<HTMLElement>(s)].find((el) => el.offsetParent)!.getBoundingClientRect().top),
  );
  expect(Math.abs(topsWithNav[0]! - topsWithNav[1]!)).toBeLessThan(4);

  // 清空后保存删除这一段；Esc 取消不改。
  await article.getByRole("button", { name: /第二段。/ }).click();
  await field.fill("");
  await field.press("Enter");
  await expect(article.getByRole("button", { name: /第二段。/ })).toHaveCount(0, { timeout: 30_000 });
  await article.getByRole("button", { name: /他说，好的。/ }).click();
  await field.fill("不算数");
  await field.press("Escape");
  await expect(article.getByRole("button", { name: /他说，好的。/ })).toBeVisible();
  await expect(article.getByRole("button", { name: /他说，好的。/ })).toBeFocused();

  // 切到别的窗口时输入框失焦，不保存，回来后还在编辑。
  await article.getByRole("button", { name: /他说，好的。/ }).click();
  await field.fill("改到一半");
  await page.evaluate(() => {
    Object.defineProperty(document, "hasFocus", { value: () => false, configurable: true });
    (document.activeElement as HTMLElement).blur();
  });
  await expect(field).toHaveValue("改到一半");
  await page.evaluate(() => Reflect.deleteProperty(document, "hasFocus"));
  await field.press("Escape");

  // 关掉智能分段后「他说，好的。」不再是一段，指向它的修改失效，挡住导入，删除后恢复。
  await article.getByRole("button", { name: /他说，好的。/ }).click();
  await field.fill("他答应了。");
  await field.press("Enter");
  await expect(article.getByRole("button", { name: /他答应了。/ })).toBeVisible({ timeout: 30_000 });
  // 编辑模式保留空行间距，去掉后段落太挤（所有者决定）。
  const gaps = await article.locator("[data-line]").evaluateAll((els) =>
    els.slice(1).map((el, i) => el.getBoundingClientRect().top - els[i]!.getBoundingClientRect().bottom),
  );
  expect(Math.max(...gaps)).toBeGreaterThanOrEqual(24);
  await page.getByText("整理选项", { exact: true }).click();
  const indent = page.getByRole("checkbox", { name: "段首缩进" });
  // 默认值可能被前面的设置测试改过，记下来，重新打开智能分段后对比。
  const indentWas = await indent.isChecked();
  await page.getByRole("checkbox", { name: "智能分段" }).click();
  // 段首缩进只在智能分段里生效：关掉时显示未勾、不可选（#298）。
  await expect(indent).not.toBeChecked();
  await expect(indent).toBeDisabled();
  const orphans = page.getByRole("region", { name: /^失效的手动修改/ });
  await expect(orphans.getByRole("heading", { name: "失效的手动修改 1 处" })).toBeVisible({ timeout: 30_000 });
  await expect(orphans.getByText("把 「他说，好的。」 改为 「他答应了。」")).toBeVisible();
  // 写明是哪项整理选项造成的（#263）。
  await expect(orphans).toContainText("改了「智能分段」后");
  // 工具栏里也提醒，点「查看」回到失效说明；修改记录里标出失效的那条（#254）。
  const staleAlert = page.getByRole("alert").filter({ hasText: "1 处失效" }).filter({ visible: true });
  // 宽屏提醒紧挨着变灰的导入按钮，一眼看出为什么不能导入（#286）。
  const importBox = (await page.getByRole("button", { name: "导入这本书" }).filter({ visible: true }).boundingBox())!;
  const alertBox = (await staleAlert.boundingBox())!;
  expect(Math.abs(alertBox.y + alertBox.height / 2 - (importBox.y + importBox.height / 2))).toBeLessThan(4);
  expect(importBox.x - (alertBox.x + alertBox.width)).toBeLessThan(24);
  // 宽屏工具栏在失效时也不叠：撤销不压在「搜索」上（#277）。
  // 量整组（撤销、状态、查看、导入）和搜索框的外框，宽屏刚过断点时也量一次。
  const apart = async () => {
    const a = (await page.getByRole("button", { name: "撤销上一步" }).filter({ visible: true }).locator("..").boundingBox())!;
    const b = (await page.getByRole("search").boundingBox())!;
    return a.x >= b.x + b.width || a.y >= b.y + b.height || b.y >= a.y + a.height;
  };
  expect(await apart()).toBe(true);
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 800, height: 800 });
  expect(await apart()).toBe(true);
  await page.setViewportSize(wide);
  // 宽屏第 4 步里的失效提示也是琥珀色、能点（#282）。
  const stepStatus = page.locator("#import-status").getByRole("button", { name: "还有 1 处失效的手动修改" });
  await expect(stepStatus).toHaveClass(/text-amber-700/);
  await stepStatus.click();
  await expect(orphans.getByRole("heading", { name: "失效的手动修改 1 处" })).toBeFocused();
  await staleAlert.getByRole("button", { name: "查看" }).click();
  await expect(orphans.getByRole("heading", { name: "失效的手动修改 1 处" })).toBeFocused();
  // 手机吸顶栏里只写一短行，不撑宽页面（#263）。
  const desktop = page.viewportSize()!;
  // 手机上导入页一步一屏，预览与编辑在第 3 步；编辑时步骤栏收起，先退出编辑再翻到第 3 步。
  await toggle.click();
  await page.setViewportSize({ width: 390, height: 844 });
  const stepBar = page.getByRole("navigation", { name: "导入步骤" });
  await stepBar.getByRole("button", { name: "下一步" }).click();
  // 步骤栏里的失效提示是琥珀色的按钮，点了回到失效说明（#276）。
  const stepStale = stepBar.getByRole("button", { name: "还有 1 处失效的手动修改" });
  await expect(stepStale).toHaveClass(/text-amber-700/);
  await stepStale.click();
  await expect(orphans.getByRole("heading", { name: "失效的手动修改 1 处" })).toBeFocused();
  await toggle.click();
  // 压在正文上的只剩吸顶编辑栏（#264）。
  await expect(stepBar).toBeHidden();
  const phoneAlert = page.getByRole("alert").filter({ hasText: "失效" }).filter({ visible: true });
  await expect(phoneAlert).toHaveText(/^1 处失效\s*查看$/, { useInnerText: true });
  // 吸顶小栏不横向溢出，「查看」在屏幕内（#277）。
  await expect(phoneAlert.getByRole("button", { name: "查看" })).toBeInViewport({ ratio: 1 });
  for (const name of ["撤销上一步", "重做上一步"]) await expect(page.getByRole("button", { name }).filter({ visible: true })).toBeInViewport({ ratio: 1 });
  // 手机上修改记录按钮写出「记录」（#268）。
  await expect(page.getByRole("button", { name: /^修改记录 \(/ }).filter({ visible: true })).toHaveText(/^记录 \d+$/);
  expect((await phoneAlert.boundingBox())!.height).toBeLessThanOrEqual(48);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // 编辑态的段落不用悬停也带底色，看得出能点（#264）。
  const tint = await article.locator("[data-line]").first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(tint).not.toBe("rgba(0, 0, 0, 0)");
  // 手机上「替换为」独占一行，不挤在窄列里（#270）。
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).fill("段");
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).press("Enter");
  // 结果浮层在替换栏下方，不盖住它（#270）。
  const replaceBox = (await page.getByRole("button", { name: /^全部替换/ }).boundingBox())!;
  const popover = page.getByRole("button", { name: "收起搜索结果" }).locator("..");
  expect((await popover.boundingBox())!.y).toBeGreaterThanOrEqual(replaceBox.y + replaceBox.height);
  await page.getByRole("button", { name: "收起搜索结果" }).click();
  expect((await page.getByRole("textbox", { name: "替换为" }).boundingBox())!.width).toBeGreaterThan(300);
  // 选中一处后，逐处替换的小栏浮在屏幕底部，章节翻页栏停在它上方（#278）。
  await page.getByRole("button", { name: "下一处" }).filter({ visible: true }).click();
  const floatBar = page.getByRole("group", { name: "逐处替换" });
  await expect(floatBar).toContainText("第 1 /");
  // 行内那一排在手机上收起，焦点跟到浮动栏里的「下一处」（#278）。
  await expect(floatBar.getByRole("button", { name: "下一处" })).toBeFocused();
  await expect(floatBar.getByRole("button", { name: "替换并查找下一个" })).toBeInViewport({ ratio: 1 });
  const floatTop = (await floatBar.boundingBox())!.y;
  const footer = (await page.getByText(/^本章 .* 字$/).filter({ visible: true }).boundingBox())!;
  expect(footer.y + footer.height).toBeLessThanOrEqual(floatTop + 1);
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).fill("");
  await page.setViewportSize(desktop);
  // 重新进入编辑时整理选项收起了，展开它接着测。
  await page.getByText("整理选项", { exact: true }).click();
  await page.getByRole("button", { name: /修改记录/ }).click();
  const staleEntry = page.getByRole("dialog", { name: "修改记录" }).getByRole("listitem").filter({ hasText: "他答应了" });
  await expect(staleEntry).toContainText("失效");
  // 失效的那条没有去处，不给「跳转」，给「查看失效说明」（#276）。
  await expect(staleEntry.getByRole("button", { name: "跳转" })).toHaveCount(0);
  // 和失效区一样叫「放弃」（#282）。
  await expect(staleEntry.getByRole("button", { name: "放弃", exact: true })).toBeVisible();
  await staleEntry.getByRole("button", { name: "查看失效说明" }).click();
  await expect(orphans.getByRole("heading", { name: "失效的手动修改 1 处" })).toBeFocused();
  // 宽屏编辑时只有编辑工具栏里一个「导入这本书」（#249、#260）。
  const importButton = page.getByRole("button", { name: "导入这本书", exact: true });
  await expect(importButton).toHaveCount(1);
  await expect(importButton).toBeDisabled();
  // 一键改回造成失效的选项：修改恢复，可以保存；再关一次，这回还原修改（#263）。
  await orphans.getByRole("button", { name: "恢复刚才的整理选项" }).click();
  await expect(orphans).toHaveCount(0, { timeout: 30_000 });
  // 恢复选项也能撤销：选项改回去，失效说明重新出现（#276）。
  await page.getByRole("button", { name: "撤销上一步" }).filter({ visible: true }).click();
  await expect(orphans.getByRole("heading", { name: "失效的手动修改 1 处" })).toBeVisible({ timeout: 30_000 });
  await orphans.getByRole("button", { name: "恢复刚才的整理选项" }).click();
  await expect(orphans).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByRole("checkbox", { name: "智能分段" })).toBeChecked();
  // 重新打开智能分段，段首缩进回到原来的值（#298）。
  await expect(indent).toBeChecked({ checked: indentWas });
  await expect(indent).toBeEnabled();
  await expect(article.getByRole("button", { name: /他答应了。/ })).toBeVisible({ timeout: 30_000 });
  await expect(importButton).toBeEnabled();
  await page.getByRole("checkbox", { name: "智能分段" }).click();
  await expect(orphans.getByRole("heading", { name: "失效的手动修改 1 处" })).toBeVisible({ timeout: 30_000 });
  // 桌面测试模拟不了粗指针，只确认触屏放大的样式在（#264）。
  const discard = orphans.getByRole("button", { name: "放弃这条修改" });
  await expect(discard).toHaveClass(/pointer-coarse:h-11/);
  // 放弃失效的修改可以撤销（#276）。
  await discard.click();
  await expect(orphans).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole("button", { name: "撤销上一步" }).filter({ visible: true }).click();
  await expect(orphans.getByRole("heading", { name: "失效的手动修改 1 处" })).toBeVisible({ timeout: 30_000 });
  await discard.click();
  await expect(orphans).toHaveCount(0, { timeout: 30_000 });
  await expect(importButton).toBeEnabled();

  // 保存后，书详情页的「编辑」打开重新整理页并直接进入编辑模式，修改仍在。
  await importButton.click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });
  await page.getByRole("link", { name: "编辑", exact: true }).click();
  await expect(page).toHaveURL(/\/reprocess\?edit=true$/);
  // 从「编辑」进来：整理选项收起，编辑区在首屏（#241）。
  await expect(page.getByRole("checkbox", { name: "智能分段" })).toBeHidden();
  await expect(editToggle(page)).toBeInViewport({ timeout: 60_000 });
  await expect(editToggle(page)).toHaveAttribute("aria-pressed", "true", { timeout: 60_000 });
  await expect(page.locator("article[data-chapter-scroll]").getByRole("button", { name: /拆出的一段。/ })).toBeVisible();

  // 没有改动时直接离开；改过以后离开或刷新要先确认，取消留在本页（#240）。
  const unloadBlocked = () =>
    page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
  expect(await unloadBlocked()).toBe(false);
  const back = page.getByRole("link", { name: "编辑测试" });
  await back.click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/);
  await page.getByRole("link", { name: "编辑", exact: true }).click();
  const reprocessArticle = page.locator("article[data-chapter-scroll]");
  await reprocessArticle.getByRole("button", { name: /拆出的一段。/ }).click({ timeout: 60_000 });
  await reprocessArticle.getByRole("textbox", { name: "修改这一段" }).fill("又改了一次。");
  await reprocessArticle.getByRole("textbox", { name: "修改这一段" }).press("Enter");
  await expect(reprocessArticle.getByRole("button", { name: /又改了一次。/ })).toBeVisible({ timeout: 30_000 });
  expect(await unloadBlocked()).toBe(true);
  await back.click();
  const leave = page.getByRole("dialog", { name: "离开重新整理页？" });
  await expect(leave).toBeVisible();
  await leave.getByRole("button", { name: "取消", exact: true }).click();
  await expect(leave).toBeHidden();
  await expect(page).toHaveURL(/\/reprocess/);
  await expect(reprocessArticle.getByRole("button", { name: /又改了一次。/ })).toBeVisible();
  await back.click();
  await leave.getByRole("button", { name: "离开", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/);

  // 改过并保存为新版本：保存后跳回书详情页，不弹离开确认。
  await page.getByRole("link", { name: "编辑", exact: true }).click();
  await reprocessArticle.getByRole("button", { name: /拆出的一段。/ }).click({ timeout: 60_000 });
  await reprocessArticle.getByRole("textbox", { name: "修改这一段" }).fill("保存的一段。");
  await reprocessArticle.getByRole("textbox", { name: "修改这一段" }).press("Enter");
  await expect(reprocessArticle.getByRole("button", { name: /保存的一段。/ })).toBeVisible({ timeout: 30_000 });
  // 手机：保存固定在底栏；编辑时隐藏整理选项、过滤词与没有待处理时的异常摘要，给正文腾地方（#249）。
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "保存为新版本", exact: true }).filter({ visible: true })).toBeInViewport();
  await expect(page.getByText("整理选项", { exact: true })).toBeHidden();
  await expect(page.getByText(/当前版本使用 \d+ 个过滤词/)).toBeHidden();
  await expect(page.getByText("章节异常：没有待处理", { exact: false })).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 720 });
  // 编辑工具栏里的「保存为新版本」吸顶，改到正文深处也够得着（#249）。
  const saveInToolbar = page.getByRole("button", { name: "保存为新版本", exact: true }).last();
  await expect(saveInToolbar).toBeInViewport();
  await saveInToolbar.click();
  // 弹窗拦住时 URL 不会变；这一句只是写明保存后不弹窗。
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });
  await expect(leave).toHaveCount(0);
  expect(await unloadBlocked()).toBe(false);
});

const MENU_BOOK = [
  "第一卷 风起",
  "第一章 开端",
  "　　他推开门走了进去。",
  "第二章 继续",
  "　　他说，好的，我们走吧。",
  "　　她在窗边看书。",
  "第二卷 云涌",
  "第三章 渡河",
  "　　他们沿着河岸往前走。",
  "第四章 结尾",
  "　　完。",
].join("\n");

test("edit menus rename, cancel and set kinds from the chapter list, and the selection toolbar sets part of a line", async ({ page }) => {
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "菜单测试.txt", mimeType: "text/plain", buffer: Buffer.from(MENU_BOOK) });
  await expect(page.getByText("4 章 · 2 卷 · 整理后")).toBeVisible({ timeout: 60_000 });
  const list = page.locator("ol").filter({ hasText: "第一章 开端" });
  // 「⋯」的名字也含标题，按开头区分行本身。
  const row = (title: string) => list.getByRole("button", { name: new RegExp(`^${title}`) });
  const article = page.locator("article[data-chapter-scroll]");
  await editToggle(page).click();
  const settled = () => expect(article.getByText("整理中…")).toHaveCount(0, { timeout: 30_000 });
  const menuItem = (name: string) => page.getByRole("menuitem", { name, exact: true });

  // 右键章节行：重命名为不像标题的文字，仍是章节。
  await row("第二章 继续").click({ button: "right" });
  await menuItem("重命名").click();
  const name = page.getByRole("textbox", { name: "新名称" });
  await expect(name).toHaveValue("第二章 继续");
  await name.fill("插曲");
  await page.getByRole("button", { name: "重命名", exact: true }).click();
  await expect(row("插曲")).toBeVisible({ timeout: 30_000 });

  // 「⋯」：取消分章，标题行并入上一章的正文。
  await row("第三章 渡河").hover();
  await list.getByRole("button", { name: "「第三章 渡河」的操作" }).click();
  await menuItem("取消分章（并入上一章）").click();
  await expect(row("第三章 渡河")).toHaveCount(0, { timeout: 30_000 });

  // 键盘：Shift+F10 打开同一个菜单。
  await row("第一章 开端").focus();
  await page.keyboard.press("Shift+F10");
  await menuItem("设为作者公告").click();
  await expect(list.getByRole("button", { name: /^第一章 开端.*作者公告/ })).toBeVisible({ timeout: 30_000 });
  // 作者公告章节的菜单给出「设为章节」，不放灰掉的「设为作者公告」（#274）。
  await row("第一章 开端").focus();
  await page.keyboard.press("Shift+F10");
  await expect(menuItem("设为作者公告")).toHaveCount(0);
  await expect(menuItem("设为章节")).toBeVisible();
  await page.keyboard.press("Escape");

  // 卷名行：取消分卷后，这一卷的章节并入上一卷。
  // 卷首有了正文（原来的第三章标题行），多出一个同名的卷首章节；卷名行在前。
  await row("第二卷 云涌").first().click({ button: "right" });
  await menuItem("取消分卷").click();
  await expect(row("第二卷 云涌")).toHaveCount(0, { timeout: 30_000 });
  await settled();

  // 选中一行中的一部分设为章节：这一行拆开，选中的部分成为新的一章。
  await row("插曲").click();
  // 从 from 的开头选到 to 的结尾；各自在含它的那一段中定位（默认整理选项可能被前面的用例改过，缩进不一定有）。
  const select = (from: string, to: string) =>
    page.evaluate(
      ([from, to]) => {
        const node = (text: string) => [...document.querySelectorAll("article [data-line]")].find((e) => e.textContent!.includes(text))!.firstChild!;
        const range = document.createRange();
        range.setStart(node(from!), node(from!).textContent!.indexOf(from!));
        range.setEnd(node(to!), node(to!).textContent!.indexOf(to!) + to!.length);
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(range);
      },
      [from, to],
    );
  const toolbar = article.getByRole("toolbar", { name: "选中的文字" });
  await select("好的，我们走吧。", "她在窗边");
  await expect(toolbar.getByText("只能选择一行中的文字")).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "设为章节" })).toBeDisabled();
  await select("好的，我们走吧。", "好的，我们走吧。");
  await expect(toolbar.getByText("只能选择一行中的文字")).toHaveCount(0);
  await toolbar.getByRole("button", { name: "设为章节" }).click();
  await expect(row("好的，我们走吧。")).toBeVisible({ timeout: 30_000 });
  await expect(article.getByRole("button", { name: /他说，$/ })).toBeVisible();
});

test("a long press on a chapter row opens its menu on a phone", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "长按测试.txt", mimeType: "text/plain", buffer: Buffer.from(MENU_BOOK) });
  // 手机上一步一屏：从书目信息走到检查章节。
  const bar = page.getByRole("navigation", { name: "导入步骤" });
  await expect(bar).toContainText("2 / 4 书目信息", { timeout: 60_000 });
  await bar.getByRole("button", { name: "下一步", exact: true }).click();
  await expect(bar).toContainText("3 / 4");
  // 先展开整理选项，进入编辑时它会收起（#243）。
  await page.getByText("整理选项", { exact: true }).click();
  await editToggle(page).click();
  await expect(page.getByText("整理选项", { exact: true }).locator("xpath=ancestor::details")).not.toHaveAttribute("open");
  // 触屏上的提示只写点「⋯」，不写右键和快捷键（#242、#256）。
  await expect(page.getByText("点一段修改 · 选中文字可设为标题 · 点章节旁的「⋯」打开菜单")).toBeVisible();
  await expect(page.getByText("右键", { exact: false })).toHaveCount(0);
  // 编辑开关、修改记录、撤销并在一条吸顶小栏里，章节列表从屏幕上半部开始（#256）。
  // 量到吸顶小栏顶部的距离：进入编辑时页面滚到小栏，短页面滚不动时用相对距离。
  const barTop = (await editToggle(page).boundingBox())!.y;
  expect((await page.locator("ol").getByRole("button", { name: /^第一章 开端/ }).boundingBox())!.y - barTop).toBeLessThan(844 / 2);
  // 编辑时步骤栏收起；触屏上搜索框与搜索按钮够 44px（#264）。
  await expect(bar).toBeHidden();
  for (const control of [page.getByRole("searchbox", { name: "搜索章节标题和正文" }), page.getByRole("button", { name: "搜索", exact: true })])
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  const row = page.locator("ol").getByRole("button", { name: /^第二章 继续/ });
  const cdp = await context.newCDPSession(page);
  // 每次按下前把这一行滚到视口中间再取位置：贴着视口底部时会被吸底的步骤栏挡住；并确认手指落在这一行上。
  const rowPoint = async () => {
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const box = (await row.boundingBox())!;
    const p = { x: box.x + 40, y: box.y + box.height / 2 };
    expect(await row.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), p)).toBe(true);
    return p;
  };
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: { x: number; y: number }[]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  // 手指移动即取消。横向移动：纵向拖动会让页面惯性滚动，下一次按下只会停住滚动、不算长按。
  const point = await rowPoint();
  await touch("touchStart", [point]);
  await touch("touchMove", [{ x: point.x + 30, y: point.y }]);
  await page.waitForTimeout(700);
  await touch("touchEnd", []);
  await expect(page.getByRole("menu")).toHaveCount(0);
  // 按住约半秒打开菜单（按住到菜单出现，CI 较慢时计时器会晚到），松手后菜单还在，也不打开这一章。
  await touch("touchStart", [await rowPoint()]);
  await expect(page.getByRole("menuitem", { name: "设为分卷", exact: true })).toBeVisible();
  await touch("touchEnd", []);
  await page.waitForTimeout(300);
  await expect(page.getByRole("menuitem", { name: "设为分卷", exact: true })).toBeVisible();
  await expect(page.locator("article[data-chapter-scroll]")).toBeHidden();
  await page.getByRole("menuitem", { name: "设为分卷", exact: true }).tap();
  await expect(page.locator("ol").getByRole("button", { name: /^第二章 继续.*章$/ })).toBeVisible({ timeout: 30_000 });
  // 在章节列表里操作后，不打开正文也能看到状态、点到撤销（#249）。
  const phoneStatus = page.getByRole("status", { name: "编辑状态" }).filter({ visible: true });
  // 状态写明改了哪一行（#260）。
  await expect(phoneStatus).toHaveText("已把「第二章 继续」设为卷名");
  // 改完后也提示先退出编辑再导入（#285）。
  await expect(page.locator("[data-exit-hint]").filter({ visible: true })).toHaveText(" · 退出编辑后导入这本书");
  await expect(phoneStatus).toBeInViewport();
  await expect(page.getByRole("button", { name: "撤销上一步" }).filter({ visible: true })).toBeInViewport();
  await expect(page.locator("article[data-chapter-scroll]")).toBeHidden();
  // 手机上点行尾常显的「⋯」也能打开菜单；从「⋯」开始滑动不打开（#256）。
  const dots = page.getByRole("button", { name: "「第三章 渡河」的操作" });
  await dots.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const dotsBox = (await dots.boundingBox())!;
  const dotsPoint = { x: dotsBox.x + dotsBox.width / 2, y: dotsBox.y + dotsBox.height / 2 };
  await touch("touchStart", [dotsPoint]);
  await touch("touchMove", [{ x: dotsPoint.x - 30, y: dotsPoint.y }]);
  await touch("touchEnd", []);
  await page.waitForTimeout(300);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await dots.tap();
  await expect(page.getByRole("menuitem", { name: "重命名", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator("article[data-chapter-scroll]")).toBeHidden();

  // 选中文字后用手指点工具条：点下去时选区被清掉，工具条仍然响应。
  await page.locator("ol").getByRole("button", { name: /^第三章 渡河/ }).tap();
  const article = page.locator("article[data-chapter-scroll]");
  await expect(article.getByRole("button", { name: /他们沿着河岸往前走。/ })).toBeVisible();
  // 打开一章后正文第一段离吸顶小栏不到半屏（#256）；测试页面短、滚不动，量相对距离。
  const editBarTop = (await editToggle(page).boundingBox())!.y;
  expect((await article.getByRole("button", { name: /他们沿着河岸往前走。/ }).boundingBox())!.y - editBarTop).toBeLessThan(844 / 2);
  await page.evaluate(() => {
    const el = [...document.querySelectorAll("article [data-line]")].find((e) => e.textContent!.includes("往前走"))!;
    const range = document.createRange();
    const node = el.firstChild!;
    range.setStart(node, node.textContent!.indexOf("往前走"));
    range.setEnd(node, node.textContent!.indexOf("往前走") + 3);
    // 先清掉点「整理选项」留下的光标，否则已有选区时 addRange 不生效。
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
  });
  const setChapter = article.getByRole("toolbar", { name: "选中的文字" }).getByRole("button", { name: "设为章节" });
  // 触屏上选区工具条的按钮够 44px（#264）。
  expect((await setChapter.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await setChapter.evaluate((el) => el.addEventListener("pointerdown", () => document.getSelection()!.removeAllRanges()));
  await setChapter.tap();
  // 窄屏正在看正文，章节列表隐藏，只检查新的一章已经出现。
  await expect(page.locator("ol").getByRole("button", { name: /^往前走/, includeHidden: true })).toHaveCount(1, { timeout: 30_000 });
  // 读正文时撤销也够得着：在吸顶小栏里（#241、#249）。
  const undoOnPhone = page.getByRole("button", { name: "撤销上一步" }).filter({ visible: true });
  await expect(undoOnPhone).toBeInViewport();
  await undoOnPhone.tap();
  await expect(page.locator("ol").getByRole("button", { name: /^往前走/, includeHidden: true })).toHaveCount(0, { timeout: 30_000 });
  // 触屏上对话框的关闭按钮不小于 44px（#250）。
  await page.getByRole("button", { name: /修改记录/ }).tap();
  const close = page.getByRole("dialog", { name: "修改记录" }).getByRole("button", { name: "关闭" });
  expect((await close.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await close.tap();
  // 触屏上点「取消」时输入框可能先失焦；失焦不能被当成保存（#241）。
  await article.getByRole("button", { name: /他们沿着河岸往前走。/ }).tap();
  const input = article.getByRole("textbox", { name: "修改这一段" });
  await input.fill("不算数。");
  const cancel = article.getByRole("button", { name: "取消", exact: true });
  // 在 window 的冒泡阶段失焦：晚于 React 的处理，和浏览器在 pointerdown 之后才挪走焦点的顺序一致。
  await page.evaluate(() => window.addEventListener("pointerdown", () => (document.activeElement as HTMLElement | null)?.blur(), { once: true }));
  await cancel.tap();
  await expect(input).toHaveCount(0);
  await expect(article.getByRole("button", { name: /他们沿着河岸往前走。/ })).toBeVisible();
  await expect(article.getByRole("button", { name: /不算数/ })).toHaveCount(0);
  // 触屏上回车也是保存，不悄悄拆段；拆段用「拆段」按钮（#285）。
  await article.getByRole("button", { name: /他们沿着河岸往前走。/ }).tap();
  await input.fill("沿河走。");
  await input.press("Enter");
  await expect(input).toHaveCount(0);
  await expect(article.getByRole("button", { name: /^沿河走。$/ })).toBeVisible({ timeout: 30_000 });
  await article.getByRole("button", { name: /^沿河走。$/ }).tap();
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 2));
  await article.getByRole("button", { name: "拆段", exact: true }).tap();
  await expect(input).toHaveValue("沿河\n走。");
  await input.press("Enter");
  await expect(article.getByRole("button", { name: /^走。$/ })).toBeVisible({ timeout: 30_000 });
  // 退出编辑后步骤栏回来，焦点落在下一步；再进编辑时吸顶小栏提示先退出编辑再导入（#285）。
  await editToggle(page).tap();
  await expect(bar).toBeVisible();
  await expect(bar.getByRole("button", { name: "下一步", exact: true })).toBeFocused();
  await editToggle(page).tap();
  await expect(page.locator("[data-exit-hint]").filter({ visible: true })).toHaveText("退出编辑后导入这本书");
  await context.close();
});

test("find and replace: one hit becomes a text edit, replace-all edits every hit and keeps manual edits valid", async ({ page }) => {
  const text = ["第一章 开端", "　　他推开木门。", "　　门外有风。", "第二章 结尾", "　　他关上木门。"].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "替换测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("2 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  // 只读时没有替换。
  await expect(page.getByRole("textbox", { name: "替换为" })).toHaveCount(0);
  await editToggle(page).click();
  const article = page.locator("article[data-chapter-scroll]");
  const settled = () => expect(article.getByText("整理中…")).toHaveCount(0, { timeout: 30_000 });
  // 没有搜索结果时不显示替换栏；机制说明在「?」里（#242）。
  await expect(page.getByRole("textbox", { name: "替换为" })).toHaveCount(0);
  await page.getByRole("button", { name: "编辑说明" }).click();
  await expect(page.getByRole("dialog").getByText("撤销一次就全部退回", { exact: false })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // 编辑时 Ctrl+F 跳到搜索框，有结果后 Ctrl+H 跳到「替换为」（#260）。
  // 关掉「编辑说明」后马上按：焦点不被弹层抢回「?」（#282）。
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.getByRole("searchbox", { name: "搜索章节标题和正文" })).toBeFocused();
  await page.waitForTimeout(300);
  await expect(page.getByRole("searchbox", { name: "搜索章节标题和正文" })).toBeFocused();
  // 只按 Esc 时焦点仍回到「?」。
  await page.getByRole("button", { name: "编辑说明" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "编辑说明" })).toBeFocused();
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).fill("木门");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText("找到 2 处")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+h");
  await expect(page.getByRole("textbox", { name: "替换为" })).toBeFocused();
  const replaceOne = page.getByRole("button", { name: "替换", exact: true });
  await expect(replaceOne).toBeDisabled();
  // 还没选中一处时写明原因；「替换并查找下一个」先跳到第一处（#270）。
  await expect(replaceOne).toHaveAccessibleDescription(/先选一处再替换/);

  // 编辑模式下点结果，正文中标出这一处；「替换并查找下一个」换完跳到下一处并标出（#243）。
  const results = page.getByRole("search").locator("..");
  await page.getByRole("textbox", { name: "替换为" }).fill("柴门");
  await page.getByRole("button", { name: "替换并查找下一个" }).click();
  await expect(page.getByText("第 1 / 2 处").filter({ visible: true })).toBeVisible();
  await expect(article.locator("mark[data-highlight]")).toHaveText("木门");
  await expect(replaceOne).toBeEnabled();
  await page.getByRole("button", { name: "结果列表" }).click();
  await results.getByRole("button", { name: /他推开木门/ }).click();
  await expect(article.locator("mark[data-highlight]")).toHaveText("木门");
  await page.getByRole("button", { name: "替换并查找下一个" }).click();
  await expect(page.getByText("第 1 / 1 处").filter({ visible: true })).toBeVisible({ timeout: 30_000 });
  await settled();
  await expect(article.getByRole("heading", { name: "第二章 结尾" })).toBeVisible();
  await expect(article.getByRole("button", { name: /他关上木门/ }).locator("mark[data-highlight]")).toHaveText("木门");
  await expect(results.getByRole("button", { name: /他推开柴门/ })).toHaveCount(0);

  // 「替换」只换选中的一处（第二章那处）。
  // 宽屏跳到这一处只滚正文栏，窗口不动（#248）。
  // 先把窗口滚到正文栏露出一半的位置，原来的 scrollIntoView 会把窗口滚到高亮处居中。
  await article.evaluate((el) => window.scrollTo({ top: window.scrollY + el.getBoundingClientRect().top - innerHeight / 3 }));
  const windowY = await page.evaluate(() => window.scrollY);
  expect(windowY).toBeGreaterThan(0);
  const prev = page.getByRole("button", { name: "上一处" });
  await prev.click();
  await expect(article.locator("mark[data-highlight]")).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(windowY);
  // 焦点留在按钮上，可以接着按（#248）。
  await expect(prev).toBeFocused();
  await page.getByRole("textbox", { name: "替换为" }).fill("铁门");
  await replaceOne.click();
  await expect(page.getByText("没有找到「木门」")).toBeVisible({ timeout: 30_000 });
  await settled();
  await expect(article.getByRole("button", { name: /他关上铁门。/ })).toBeVisible();

  // 「全部替换」是一次性的：每处各记一条正文修改，手动改过的两处也照常换，不失效（#254）。
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).fill("门");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await page.getByRole("textbox", { name: "替换为" }).fill("窗");
  // 「全部替换」写明处数，换完说已替换，不说「没有找到」（#248）。
  // 宽屏上替换栏和结果导航排成一行，吸顶工具栏只有两行（#255）。
  const replaceAllButton = page.getByRole("button", { name: "全部替换（3 处）" });
  const middle = async (l: Locator) => {
    const box = (await l.boundingBox())!;
    return box.y + box.height / 2;
  };
  const row = await middle(replaceAllButton);
  expect(Math.abs((await middle(page.getByRole("textbox", { name: "替换为" }))) - row)).toBeLessThan(3);
  expect(Math.abs((await middle(page.getByRole("searchbox", { name: "搜索章节标题和正文" }))) - (await middle(page.getByRole("button", { name: "撤销上一步" }).filter({ visible: true }))))).toBeLessThan(3);
  await replaceAllButton.click();
  // 只留工具栏状态一条消息，不写处数（#255）。
  await expect(page.getByRole("status", { name: "编辑状态" }).filter({ visible: true })).toHaveText("已全部替换「门」为「窗」", { timeout: 30_000 });
  await expect(page.getByText(/已全部替换 \d+ 处/)).toHaveCount(0);
  await expect(page.getByText("没有找到「门」")).toHaveCount(0);
  await settled();
  await expect(article.getByRole("button", { name: /他关上铁窗。/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /失效的手动修改/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "导入这本书", exact: true }).first()).toBeEnabled();
  await expect(page.getByRole("button", { name: "修改记录 (5)" })).toBeVisible();
  // 撤销一次，三处一起退回。
  await page.getByRole("button", { name: "撤销上一步" }).filter({ visible: true }).click();
  await settled();
  await expect(article.getByRole("button", { name: /他关上铁门。/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "修改记录 (2)" })).toBeVisible();

  // 替换词含查找词（「他」→「他们」）：连按「替换并查找下一个」不会把「他们」再换成「他们们」，
  // 换完后「全部替换」没有可换的（#262）。
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).fill("他");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await page.getByRole("textbox", { name: "替换为" }).fill("他们");
  await results.getByRole("button", { name: /他推开柴门/ }).click();
  const replaceNext = page.getByRole("button", { name: "替换并查找下一个" });
  await replaceNext.click();
  await settled();
  await expect(article.getByRole("button", { name: /他关上铁门/ }).locator("mark[data-highlight]")).toHaveText("他", { timeout: 30_000 });
  await replaceNext.click();
  await settled();
  await expect(page.getByText(/剩下的 2 处都已是「他们」的一部分/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "全部替换（0 处）" })).toBeDisabled();
  await expect(replaceNext).toBeDisabled();
  await expect(page.getByText(/他们们/)).toHaveCount(0);
  await expect(article.getByRole("button", { name: /他们关上铁门。/ })).toBeVisible();
});

test("keyboard only: set a paragraph, or the part selected in the edit box, as a chapter (#256)", async ({ page }) => {
  const text = ["第一章 开端", "　　他推开门。", "　　风雪夜归人。", "　　门外有风。"].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "键盘测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("1 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  await editToggle(page).click();
  const article = page.locator("article[data-chapter-scroll]");
  const settled = () => expect(article.getByText("整理中…")).toHaveCount(0, { timeout: 30_000 });
  // 整段设为章节：Enter 打开，Tab 到按钮（不保存、不关），Enter 按下。
  await article.getByRole("button", { name: /风雪夜归人/ }).focus();
  await page.keyboard.press("Enter");
  const field = article.getByRole("textbox", { name: "修改这一段" });
  await expect(field).toBeFocused();
  const setChapter = article.getByRole("button", { name: "设为章节" });
  while (!(await setChapter.evaluate((el) => el === document.activeElement))) await page.keyboard.press("Tab");
  await expect(field).toBeVisible();
  await page.keyboard.press("Enter");
  await settled();
  await expect(page.getByText("2 章 · 整理后")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("ol").getByRole("button", { name: /^风雪夜归人。/ })).toBeVisible();
  await expect(page.getByRole("status", { name: "编辑状态" }).filter({ visible: true })).toHaveText("已把「风雪夜归人。」设为章节");
  // 「查看」跳到新章的标题（#263）。
  await page.getByRole("button", { name: "查看", exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: /^风雪夜归人。/ })).toBeVisible();
  // 用 Shift+方向键选中一段的开头，设为分卷：拆出选中的部分。
  await page.locator("ol").getByRole("button", { name: /^风雪夜归人。/ }).click();
  await article.getByRole("button", { name: /门外有风/ }).focus();
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  const setVolume = article.getByRole("button", { name: "设为分卷" });
  while (!(await setVolume.evaluate((el) => el === document.activeElement))) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await settled();
  await expect(page.locator("ol").getByRole("button", { name: "门外 1 章" })).toBeVisible({ timeout: 30_000 });
  // 改过文字时要先保存。
  await page.locator("ol").getByRole("button", { name: /^第一章 开端/ }).click();
  await article.getByRole("button", { name: /他推开门/ }).click();
  await field.fill("他推开了门。");
  await expect(setChapter).toHaveAttribute("aria-disabled", "true");
  await expect(article.getByText("先保存修改，再设为标题", { exact: false })).toBeVisible();
  // 点灰掉的按钮什么也不做：不保存、不关掉输入框。
  await setChapter.click({ force: true });
  await expect(field).toHaveValue("他推开了门。");
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  // 点到编辑框外自动保存时，状态写明（#260）。
  await article.getByRole("button", { name: /他推开门/ }).click();
  await field.fill("他推开了门。");
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).click();
  await expect(page.getByRole("status", { name: "编辑状态" }).filter({ visible: true })).toHaveText("已自动保存「第一章 开端」中的一段，可撤销");
  // 这一段旁边也写明，并能直接撤销（#269）。
  const note = article.locator("[data-auto-saved]");
  await expect(note).toContainText("已自动保存这一段");
  await note.getByRole("button", { name: "撤销" }).click();
  await expect(article.getByRole("button", { name: /^他推开门。/ })).toBeVisible({ timeout: 30_000 });
  await expect(note).toHaveCount(0);
  // 再自动保存一次，改用工具栏撤销：这一段旁的撤销随之消失，不会再退一步（#269）。
  await article.getByRole("button", { name: /^他推开门。/ }).click();
  await field.fill("他推开了门。");
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).click();
  await expect(note).toContainText("已自动保存这一段", { timeout: 30_000 });
  await page.getByRole("button", { name: "撤销上一步" }).filter({ visible: true }).click();
  await expect(article.getByRole("button", { name: /^他推开门。/ })).toBeVisible({ timeout: 30_000 });
  await expect(note).toHaveCount(0);
});

test("the edit limit error opens the usage in the history drawer (#269)", async ({ page }) => {
  // 全部替换要记的处数超过正文修改的上限：一处也不记，报错并给出「查看用量」。
  const text = ["第一章 开端", ...Array.from({ length: 5001 }, (_, i) => `　　第${i}行广告。`)].join("\n");
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "上限测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByText("1 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  await editToggle(page).click();
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).fill("广告");
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).press("Enter");
  await page.getByRole("button", { name: "收起搜索结果" }).click();
  await page.getByRole("textbox", { name: "替换为" }).fill("");
  await page.getByRole("button", { name: /^全部替换/ }).click();
  // 处数多时先确认（#287）。
  await page.getByRole("dialog", { name: "删除全部「广告」？" }).getByRole("button", { name: /^全部替换/ }).click();
  const error = page.getByRole("alert").filter({ hasText: "手动修改已达上限" }).filter({ visible: true });
  await expect(error).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "查看用量" }).filter({ visible: true }).click();
  await expect(page.getByRole("dialog", { name: "修改记录" })).toContainText("这次修改会超出上限：正文修改 0 / 5,000");
});

test("undo/redo manual edits, and the edit history drawer lists, jumps, restores and shows usage", async ({ page }) => {
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({ name: "撤销测试.txt", mimeType: "text/plain", buffer: Buffer.from(MENU_BOOK) });
  await expect(page.getByText("4 章 · 2 卷 · 整理后")).toBeVisible({ timeout: 60_000 });
  await editToggle(page).click();
  await expect(page.getByText("整理选项", { exact: true }).locator("xpath=ancestor::details")).not.toHaveAttribute("open");
  const list = page.locator("ol").filter({ hasText: "第一章 开端" });
  const article = page.locator("article[data-chapter-scroll]");
  const settled = () => expect(article.getByText("整理中…")).toHaveCount(0, { timeout: 30_000 });
  const undoButton = page.getByRole("button", { name: "撤销上一步" });
  const redoButton = page.getByRole("button", { name: "重做上一步" });
  const status = page.getByRole("status", { name: "编辑状态" }).filter({ visible: true });
  await expect(undoButton).toBeDisabled();
  // 撤销、重做与编辑开关同高（#250）。
  const height = async (l: import("@playwright/test").Locator) => (await l.boundingBox())!.height;
  expect(await height(undoButton)).toBe(await height(editToggle(page)));

  // 选中一行的一部分设为章节：拆行与设为章节是一步。
  await list.getByRole("button", { name: /^第二章 继续/ }).click();
  await page.evaluate(() => {
    const node = [...document.querySelectorAll("article [data-line]")].find((e) => e.textContent!.includes("我们走吧"))!.firstChild!;
    const range = document.createRange();
    range.setStart(node, node.textContent!.indexOf("好的"));
    range.setEnd(node, node.textContent!.length);
    document.getSelection()!.addRange(range);
  });
  await article.getByRole("toolbar", { name: "选中的文字" }).getByRole("button", { name: "设为章节" }).click();
  await expect(list.getByRole("button", { name: /^好的，我们走吧。/ })).toBeVisible({ timeout: 30_000 });
  await settled();

  // 键盘撤销：新章节消失，这一行恢复原样；重做再回来。
  await page.locator("body").press("ControlOrMeta+z");
  await expect(list.getByRole("button", { name: /^好的，我们走吧。/ })).toHaveCount(0, { timeout: 30_000 });
  await settled();
  await expect(article.getByRole("button", { name: /他说，好的，我们走吧。/ })).toBeVisible();
  await page.locator("body").press("ControlOrMeta+Shift+z");
  await expect(list.getByRole("button", { name: /^好的，我们走吧。/ })).toBeVisible({ timeout: 30_000 });
  await settled();

  // 改一段：「取消」不改，「保存」记录；工具栏状态写明刚做了什么；再用按钮撤销、重做（#241）。
  await list.getByRole("button", { name: /^第三章 渡河/ }).click();
  await article.getByRole("button", { name: /他们沿着河岸往前走。/ }).click();
  await article.getByRole("textbox", { name: "修改这一段" }).fill("不算数。");
  await article.getByRole("button", { name: "取消", exact: true }).click();
  await expect(article.getByRole("button", { name: /他们沿着河岸往前走。/ })).toBeVisible();
  await article.getByRole("button", { name: /他们沿着河岸往前走。/ }).click();
  await article.getByRole("textbox", { name: "修改这一段" }).fill("他们沿着河岸往回走。");
  await article.getByRole("button", { name: "保存", exact: true }).click();
  // 整理完成后，刚改的一段旁短暂显示「已记录」；段落不再关联长说明（#242）。
  await expect(article.getByText("已记录")).toBeVisible({ timeout: 30_000 });
  await expect(article.getByRole("button", { name: /往回走/ })).not.toHaveAttribute("aria-describedby");
  await settled();
  await expect(status).toHaveText("已修改「第三章 渡河」中的一段");
  await expect(article.getByRole("button", { name: /往回走/ })).toBeVisible();
  await undoButton.click();
  await settled();
  await expect(status).toHaveText("已撤销上一步");
  await expect(article.getByRole("button", { name: /往前走/ })).toBeVisible();
  await redoButton.click();
  await settled();
  await expect(status).toHaveText("已重做");
  await expect(article.getByRole("button", { name: /往回走/ })).toBeVisible();
  // 「已记录」消失后，改过的段仍标着；工具栏逐处跳到改过的段（#268）。
  await expect(article.getByText("已记录")).toHaveCount(0, { timeout: 10_000 });
  await expect(article.getByRole("button", { name: /往回走/ })).toHaveAttribute("data-edited", "true");
  await expect(article.getByRole("button", { name: /往回走/ })).toHaveAccessibleDescription("已修改");
  await list.getByRole("button", { name: /^第一章/ }).click();
  await expect(article.getByRole("button", { name: /他推开门/ })).not.toHaveAttribute("data-edited");
  // 按章节顺序：先是拆出来设为章节的那一处，再是第三章改的一段；前一处回到上一处（#268）。
  // 逐处看修改写出位置，用左右箭头，和搜索的上下箭头分开（#284）。
  const editNav = page.getByRole("group", { name: "逐处查看修改" });
  await expect(editNav).toHaveText(/位置 –\/2/);
  await page.getByRole("button", { name: "后一处修改" }).click();
  await expect(article.getByRole("heading", { level: 2 })).toHaveText("好的，我们走吧。");
  await expect(editNav).toHaveText(/位置 1\/2/);
  await page.getByRole("button", { name: "后一处修改" }).click();
  await expect(article.getByRole("heading", { level: 2 })).toHaveText(/第三章 渡河/);
  await page.getByRole("button", { name: "前一处修改" }).click();
  await expect(article.getByRole("heading", { level: 2 })).toHaveText("好的，我们走吧。");
  // 按钮一行放得下，状态单独占工具栏下方一行（#284）。
  await expect(status).not.toBeEmpty();
  const tops = await Promise.all(
    [page.locator("[data-edit-toggle]"), page.getByRole("button", { name: "后一处修改" }), page.getByRole("button", { name: "撤销上一步" }), page.getByRole("button", { name: "导入这本书" })].map(
      async (l) => (await l.filter({ visible: true }).boundingBox())!,
    ),
  );
  for (const box of tops) expect(Math.abs(box.y - tops[0]!.y)).toBeLessThan(4);
  expect((await status.boundingBox())!.y).toBeGreaterThan(tops[0]!.y + tops[0]!.height - 1);

  // 编辑时异常面板收成一行，保存与撤销前后编辑器不移动（#243）。
  await expect(page.getByText("章节异常：", { exact: false })).toHaveText(/退出编辑后查看和处理/);
  await expect(page.getByRole("tab", { name: /待处理/ })).toHaveCount(0);
  const y = async () => (await article.boundingBox())!.y;
  const before = await y();
  await undoButton.click();
  await settled();
  expect(await y()).toBe(before);
  await redoButton.click();
  await settled();
  expect(await y()).toBe(before);

  // 「修改记录」抽屉：每次操作一条，用量、改动处、跳转、逐条还原（#243）。
  await page.getByRole("button", { name: "修改记录 (2)" }).click();
  const drawer = page.getByRole("dialog", { name: "修改记录" });
  // 平时只写条数，接近上限才显示用量（#260）。
  await expect(drawer.getByText("共 2 条修改")).toBeVisible();
  await expect(drawer.getByText("接近上限", { exact: false })).toHaveCount(0);
  const entries = drawer.getByRole("list", { name: "修改记录" });
  // 拆行和设为章节是一次操作，一条记录。
  await expect(entries.getByRole("listitem")).toHaveCount(2);
  const edit = entries.getByRole("listitem").filter({ hasText: "往回走" });
  // 最新的在前，写出所在章节（#268）。
  await expect(entries.getByRole("listitem").first()).toContainText("往回走");
  await expect(edit).toContainText("正文修改 · 第三章 渡河");
  await expect(edit.locator("del")).toHaveText("前");
  await expect(edit.locator("ins")).toHaveText("回");
  await entries.getByRole("listitem").filter({ hasText: "设为章节" }).getByRole("button", { name: "跳转" }).click();
  await expect(drawer).toHaveCount(0);
  await expect(article.getByRole("heading", { name: "好的，我们走吧。" })).toBeVisible();
  // 关闭抽屉不把焦点还给「修改记录」按钮。
  await expect(page.getByRole("button", { name: /修改记录/ })).not.toBeFocused();
  await page.getByRole("button", { name: "修改记录 (2)" }).click();
  await edit.getByRole("button", { name: "还原" }).click();
  await expect(entries.getByRole("listitem")).toHaveCount(1, { timeout: 30_000 });
  await expect(drawer.getByText("共 1 条修改")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "修改记录 (1)" })).toBeVisible();
  // 退出编辑后写明修改还没生效（#268）。
  await editToggle(page).click();
  const note = page.getByText("1 条修改，导入这本书后生效");
  await expect(note).toBeVisible();
  // 一行写完，不折成窄列（#274）：文字的行框只有一个。
  const lines = await note.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
  });
  expect(lines).toBe(1);
  // 和「修改记录」按钮齐平；搜索下方出现状态行时也不跟着下沉（#348）。
  const middle = async (l: Locator) => {
    const b = (await l.boundingBox())!;
    return b.y + b.height / 2;
  };
  const history = page.getByRole("button", { name: "修改记录 (1)" });
  expect(Math.abs((await middle(note)) - (await middle(history)))).toBeLessThanOrEqual(1);
  await page.getByPlaceholder("搜索章节标题和正文").fill("查无此词");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText("没有找到「查无此词」")).toBeVisible();
  expect(Math.abs((await middle(note)) - (await middle(history)))).toBeLessThanOrEqual(1);
});

test("restores unsaved edits after a reload, clears them on import, and confirms a large replace-all (#287)", async ({ page }) => {
  await login(page);
  // 草稿条数。刷新会中断还没提交的 IndexedDB 事务，刷新前先等它写进去。
  const drafts = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const req = indexedDB.open("novarium-drafts");
          req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains("drafts")) return resolve(0);
            const count = db.transaction("drafts").objectStore("drafts").count();
            count.onsuccess = () => resolve(count.result);
          };
        }),
    );
  await page.goto("/import");
  const text = ["第一章 开端", ...Array.from({ length: 60 }, (_, i) => `　　他走了第 ${i + 1} 步。`)].join("\n");
  const file = { name: "草稿测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) };
  await page.locator("#file").setInputFiles(file);
  await expect(page.getByText("1 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  await editToggle(page).click();
  const article = page.locator("article[data-chapter-scroll]");
  await article.getByRole("button", { name: /他走了第 1 步。/ }).click();
  await article.getByRole("textbox", { name: "修改这一段" }).fill("他停下了。");
  await article.getByRole("textbox", { name: "修改这一段" }).press("Enter");
  await expect(article.getByRole("button", { name: /^他停下了。$/ })).toBeVisible({ timeout: 30_000 });
  await expect.poll(drafts).toBe(1);

  // 模拟局域网 HTTP（#379）：缺少安全上下文接口时，仍能读取原生 SHA-256 写下的草稿并完成导入。
  await page.addInitScript(() => {
    Object.defineProperties(crypto, { subtle: { value: undefined }, randomUUID: { value: undefined } });
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  // 刷新后再选同一份原稿：提示恢复，恢复后修改回来。
  page.on("dialog", (d) => void d.accept());
  await page.reload();
  await page.locator("#file").setInputFiles(file);
  const offer = page.getByRole("region", { name: "未导入的修改" });
  await expect(offer.or(page.getByText(/出了意外错误/).first())).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/出了意外错误/)).toHaveCount(0);
  await expect(offer).toContainText("上次打开这份原稿时有 1 条手动修改没有导入", { timeout: 60_000 });
  await offer.getByRole("button", { name: "恢复修改" }).click();
  await expect(offer).toHaveCount(0);
  await expect(page.getByRole("button", { name: "修改记录 (1)" })).toBeVisible({ timeout: 30_000 });

  await editToggle(page).click();
  // 没有异步剪贴板时，选中文字的「复制」改用浏览器复制命令（#422）；失败时不显示「已复制」。
  const row = page.locator("article [data-line]").first();
  const rowText = await row.innerText();
  await row.evaluate((el) => document.getSelection()!.selectAllChildren(el));
  const copy = page.getByRole("toolbar", { name: "选中的文字" }).getByRole("button", { name: /复制$/ });
  await page.evaluate(() => (document.execCommand = () => false));
  await copy.click();
  await expect(copy).toHaveText("复制");
  await page.evaluate(() => delete (document as Partial<Document>).execCommand);
  await copy.click();
  await expect(copy).toHaveText("已复制");
  const searchBox = page.getByRole("searchbox", { name: "搜索章节标题和正文" });
  await searchBox.press("ControlOrMeta+v");
  await expect(searchBox).toHaveValue(rowText);
  // 点过工具条后的 400 毫秒内不理会选区变化，等它收起再选下一段。
  await expect(copy).toHaveCount(0);
  // 触屏上点按钮时选区可能先被清掉：仍然复制原来选中的文字。
  const next = page.locator("article [data-line]").nth(1);
  const nextText = await next.innerText();
  expect(nextText).not.toBe(rowText);
  await next.evaluate((el) => document.getSelection()!.selectAllChildren(el));
  await page.evaluate(() => document.addEventListener("click", () => document.getSelection()!.removeAllRanges(), { capture: true, once: true }));
  await copy.click();
  await searchBox.fill("");
  await searchBox.press("ControlOrMeta+v");
  await expect(searchBox).toHaveValue(nextText);

  // 超过 50 处的全部替换先确认，写明处数与章数；取消就不替换。
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).fill("走了");
  await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).press("Enter");
  await page.getByRole("textbox", { name: "替换为" }).fill("跑了");
  await page.getByRole("button", { name: /^全部替换/ }).filter({ visible: true }).click();
  const confirm = page.getByRole("dialog", { name: "把「走了」全部替换为「跑了」？" });
  await expect(confirm).toContainText("共 59 处，分布在 1 章");
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("button", { name: "修改记录 (1)" })).toBeVisible();
  await page.getByRole("button", { name: /^全部替换/ }).filter({ visible: true }).click();
  await confirm.getByRole("button", { name: /^全部替换/ }).click();
  await expect(page.getByRole("status", { name: "编辑状态" }).filter({ visible: true })).toHaveText("已全部替换「走了」为「跑了」", { timeout: 30_000 });

  // 导入后草稿删掉：再选同一份原稿不再提示。
  await editToggle(page).click();
  await page.locator("#title").fill("草稿测试");
  await page.getByRole("button", { name: "导入这本书", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/, { timeout: 60_000 });
  await page.goto("/import");
  await page.locator("#file").setInputFiles(file);
  await expect(page.getByText("1 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  await expect(offer).toHaveCount(0);

  // 提示挂着时动手改：提示收起，存的是新修改；点「放弃」后不再提示。
  const editFirst = async (to: string) => {
    await editToggle(page).click();
    await article.getByRole("button", { name: /他走了第 2 步。/ }).click();
    await article.getByRole("textbox", { name: "修改这一段" }).fill(to);
    await article.getByRole("textbox", { name: "修改这一段" }).press("Enter");
    await expect(article.getByRole("button", { name: new RegExp(`^${to}$`) })).toBeVisible({ timeout: 30_000 });
  };
  await editFirst("第一次。");
  await expect.poll(drafts).toBe(1);
  await page.reload();
  await page.locator("#file").setInputFiles(file);
  await expect(offer).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("1 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  await editFirst("第二次。");
  await expect(offer).toHaveCount(0);
  // 新修改存进来，盖掉旧草稿。
  await expect.poll(() => page.evaluate(() => new Promise<string>((resolve) => {
    const req = indexedDB.open("novarium-drafts");
    req.onsuccess = () => {
      const all = req.result.transaction("drafts").objectStore("drafts").getAll();
      all.onsuccess = () => resolve(JSON.stringify(all.result));
    };
  }))).toContain("第二次。");
  await page.reload();
  await page.locator("#file").setInputFiles(file);
  await expect(offer).toBeVisible({ timeout: 60_000 });
  await offer.getByRole("button", { name: "恢复修改" }).click();
  await expect(article).toContainText("第二次。", { timeout: 30_000 });
  await expect(article).not.toContainText("第一次。");
  await expect.poll(drafts).toBe(1);
  await page.reload();
  await page.locator("#file").setInputFiles(file);
  await offer.getByRole("button", { name: "放弃" }).click();
  await expect.poll(drafts).toBe(0);
  await page.reload();
  await page.locator("#file").setInputFiles(file);
  await expect(page.getByText("1 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  await expect(offer).toHaveCount(0);
});

test("the DaoSearch key form shows the current key and keeps focus after clearing (#319)", async ({ page }) => {
  const sources = (key: boolean) => [
    { id: "daosearch", enabled: true, available: key },
    { id: "ypshuo", enabled: true, available: true },
    { id: "tuishujun", enabled: true, available: true },
  ];
  await page.route("**/api/admin/settings/scrape", (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ json: { configured: false, source: "daosearch", keyHint: null, sources: sources(false) } })
      : route.fulfill({ json: { configured: true, source: "daosearch", keyHint: "ds_t…abcd", sources: sources(true) } }),
  );
  await login(page);
  await page.goto("/settings");
  await page.getByRole("button", { name: "管理密钥" }).click();
  await expect(page.getByText("当前密钥：ds_t…abcd")).toBeVisible();
  await page.getByLabel("新密钥").fill("未保存的输入");
  // 收起再展开，没保存的输入不留。
  await page.getByRole("button", { name: "管理密钥" }).click();
  await page.getByRole("button", { name: "管理密钥" }).click();
  await expect(page.getByLabel("新密钥")).toHaveValue("");
  await page.getByRole("button", { name: "清除密钥" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "清除密钥" }).click();
  await expect(page.getByLabel("API 密钥")).toBeFocused();
});

test("settings enable and order the scrape sources (#306)", async ({ page }) => {
  await login(page);
  await page.goto("/settings");
  const list = page.getByRole("list", { name: "刮削源（按优先级）" });
  const names = async () => (await list.getByRole("listitem").locator("label").allInnerTexts()).map((t) => t.trim());
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect.poll(names).toEqual(["DaoSearch", "阅评说", "推书君"]);
  // 密钥只属于 DaoSearch：状态写在它那一行，点开才有密钥表单。
  const daoRow = list.getByRole("listitem").filter({ hasText: "DaoSearch" });
  await expect(daoRow).toContainText("未设置密钥");
  await expect(page.locator("#daosearch-key")).toHaveCount(0);
  await daoRow.getByRole("button", { name: "设置密钥" }).click();
  await expect(daoRow.getByLabel("API 密钥")).toBeVisible();
  await expect(list.getByRole("listitem").filter({ hasText: "阅评说" }).getByRole("button", { name: /密钥/ })).toHaveCount(0);
  await daoRow.getByRole("button", { name: "设置密钥" }).click();
  // 没有密钥时 DaoSearch 不能勾选；另外两个默认启用。
  await expect(page.getByRole("checkbox", { name: /DaoSearch/ })).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: "阅评说" })).toBeChecked();
  // 按钮排序：焦点留在按钮上；拖动排序；停用；刷新后保留。
  const down = page.getByRole("button", { name: "下移 阅评说" });
  await down.click();
  await expect(down).toBeFocused();
  await expect(down).toHaveAttribute("aria-disabled", "true");
  await list.getByRole("listitem").filter({ hasText: "阅评说" }).locator("[draggable]").dragTo(list.getByRole("listitem").first());
  await page.getByRole("checkbox", { name: "推书君" }).click();
  await page.reload();
  await expect.poll(names).toEqual(["阅评说", "DaoSearch", "推书君"]);
  await expect(page.getByRole("checkbox", { name: "推书君" })).not.toBeChecked();
  // 恢复默认，不影响其他测试。
  await page.getByRole("checkbox", { name: "推书君" }).click();
  await page.getByRole("button", { name: "下移 阅评说" }).click();
  await expect(page.getByRole("button", { name: "上移 DaoSearch" })).toHaveAttribute("aria-disabled", "true");
});

test("acts on several books at once from the library (#416)", async ({ page }) => {
  await login(page);
  const ids: Record<string, string> = {};
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  // 「留在书库」不参与操作：书库空了就没有「选择」按钮，移走全部测试书后还要用它。
  for (const title of ["批量测试甲", "批量测试乙", "批量测试丙", "留在书库"]) {
    const [id, versionId] = [crypto.randomUUID(), crypto.randomUUID()];
    await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from(title) });
    await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from("正文一。") });
    const chapters = [{ order: 0, title: "第一章", number: 1, byteOffset: 0, byteLength: 12, volume: null, notice: false }];
    expect((await page.request.post("/api/admin/books", { data: { id, versionId, title, originalName: `${title}.txt`, options, chapters } })).status()).toBe(201);
    ids[title] = id;
  }
  const detail = async (title: string) => (await page.request.get(`/api/admin/books/${ids[title]}`)).json();
  await page.goto("/");
  const search = page.getByLabel("搜索书库");
  await search.fill("批量测试");
  await page.getByRole("button", { name: "选择", exact: true }).click();
  const bar = page.getByRole("region", { name: "批量操作" });
  const action = (name: string) => bar.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await expect(action("移到回收站")).toBeDisabled();

  await test.step("rows toggle instead of opening the book, hidden books are left out", async () => {
    await page.getByRole("listitem").filter({ hasText: "批量测试甲" }).getByText("佚名").click();
    await page.getByRole("checkbox", { name: "选择《批量测试乙》" }).click();
    await expect(bar.getByText("已选 2 本")).toBeVisible();
    await search.fill("批量测试甲");
    await expect(bar.getByText("已选 1 本")).toBeVisible();
    await search.fill("批量测试");
    await expect(bar.getByText("已选 2 本")).toBeVisible();
  });

  await test.step("adds tags, including text not yet turned into a tag", async () => {
    await action("添加标签").click();
    await dialog.getByRole("button", { name: "添加", exact: true }).click();
    await expect(dialog.getByRole("alert")).toHaveText("先输入或选一个标签。");
    await dialog.getByLabel("标签", { exact: true }).fill("批量");
    await dialog.getByRole("button", { name: "添加", exact: true }).click();
    await expect(bar.getByRole("status")).toHaveText("已给 2 本书添加标签：批量。");
    expect((await detail("批量测试甲")).book.tags).toEqual(["批量"]);
    expect((await detail("批量测试丙")).book.tags).toEqual([]);
  });

  await test.step("a book that would go over 20 tags stops the whole batch", async () => {
    await page.request.patch(`/api/admin/books/${ids["批量测试乙"]}`, { data: { tags: Array.from({ length: 20 }, (_, i) => `满${i}`) } });
    await action("添加标签").click();
    await dialog.getByLabel("标签", { exact: true }).fill("再加");
    await dialog.getByRole("button", { name: "添加", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("没有改动任何书：每本书最多 20 个标签");
    await expect(dialog.getByRole("alert")).toContainText("《批量测试乙》");
    await dialog.getByRole("button", { name: "取消" }).click();
    expect((await detail("批量测试甲")).book.tags).toEqual(["批量"]);
  });

  await test.step("marks finished; marking unread asks only when there is progress", async () => {
    // 处理中不能退出，否则看不到失败的说明。
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/admin/books/batch", async (route) => (await held, route.continue()), { times: 1 });
    await action("标为读完").click();
    await expect(action("完成")).toBeDisabled();
    release();
    await expect(bar.getByRole("status")).toHaveText("已把 2 本书标为读完。");
    await expect(action("完成")).toBeEnabled();
    await action("标为未读").click();
    await expect(dialog).toContainText("其中 2 本有阅读进度，标为未读后进度会清空，不能撤销。");
    await dialog.getByRole("button", { name: "标为未读" }).click();
    await expect(bar.getByRole("status")).toHaveText("已把 2 本书标为未读。");
    await expect(dialog).toHaveCount(0);
    // 没有进度时不问
    await action("标为未读").click();
    await expect(bar.getByRole("status")).toHaveText("已把 2 本书标为未读。");
    await expect(dialog).toHaveCount(0);
    // 页面还不知道的进度：不清空，刷新列表后再问
    await page.request.put(`/api/admin/books/${ids["批量测试甲"]}/reading`, { data: { status: "finished" } });
    await action("标为未读").click();
    await expect(bar.getByRole("alert")).toContainText("没有改动任何书：有书刚有了新的阅读进度");
    expect((await detail("批量测试甲")).reading.status).toBe("finished");
    await action("标为未读").click();
    await expect(dialog).toContainText("其中 1 本有阅读进度");
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(bar).toBeFocused();
    // 确认框打开后才出现的进度：关掉确认框，再点时用新的名单
    await action("标为未读").click();
    await page.request.put(`/api/admin/books/${ids["批量测试乙"]}/reading`, { data: { status: "finished" } });
    await dialog.getByRole("button", { name: "标为未读" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(bar.getByRole("alert")).toContainText("有书刚有了新的阅读进度");
    await action("标为未读").click();
    await expect(dialog).toContainText("其中 2 本有阅读进度");
    await dialog.getByRole("button", { name: "取消" }).click();
    await action("标为读完").click();
    await expect(bar.getByRole("status")).toHaveText("已把 2 本书标为读完。");
    expect((await detail("批量测试乙")).reading.status).toBe("finished");
  });

  await test.step("moves all shown books to the recycle bin and undoes it", async () => {
    await bar.getByRole("button", { name: "全选 3 本" }).click();
    await action("移到回收站").click();
    await expect(dialog).toContainText("把 3 本书移到回收站？");
    await dialog.getByRole("button", { name: "移到回收站" }).click();
    await expect(bar.getByRole("status")).toHaveText("已把 3 本书移到回收站，保留 30 天。");
    await expect(page.getByRole("checkbox", { name: /批量测试/ })).toHaveCount(0);
    // 离开选择模式后仍可撤销；失败时按钮还在
    await bar.getByRole("button", { name: "完成", exact: true }).click();
    await expect(page.getByRole("button", { name: "撤销" })).toBeVisible();
    await page.getByRole("button", { name: "选择", exact: true }).click();
    await page.route("**/api/admin/books/batch", (route) => route.abort(), { times: 1 });
    await bar.getByRole("button", { name: "撤销" }).click();
    await expect(bar.getByRole("alert")).toContainText("撤销失败");
    await bar.getByRole("button", { name: "撤销" }).click();
    await expect(bar.getByRole("status")).toHaveText("已放回 3 本书。");
    await expect(page.getByRole("checkbox", { name: /批量测试/ })).toHaveCount(3);
    expect((await detail("批量测试甲")).book.tags).toEqual(["批量"]);
  });

  await test.step("undo gives up when a book was already put back elsewhere", async () => {
    await page.getByRole("checkbox", { name: "选择《批量测试乙》" }).click();
    await page.getByRole("checkbox", { name: "选择《批量测试丙》" }).click();
    await action("移到回收站").click();
    await dialog.getByRole("button", { name: "移到回收站" }).click();
    await expect(bar.getByRole("button", { name: "撤销" })).toBeVisible();
    await page.request.post(`/api/admin/trash/${ids["批量测试乙"]}/restore`);
    await bar.getByRole("button", { name: "撤销" }).click();
    await expect(bar.getByRole("alert")).toContainText("没有撤销：有的书已经放回");
    await expect(bar.getByRole("button", { name: "撤销" })).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: /批量测试/ })).toHaveCount(2);
    await page.request.post(`/api/admin/trash/${ids["批量测试丙"]}/restore`);
    await page.reload();
    await page.getByRole("button", { name: "选择", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: /批量测试/ })).toHaveCount(3);
  });

  await test.step("a book removed elsewhere stops the batch and refreshes the list", async () => {
    await bar.getByRole("button", { name: "全选 3 本" }).click();
    await page.request.delete(`/api/admin/books/${ids["批量测试丙"]}`);
    await action("标为读完").click();
    await expect(bar.getByRole("alert")).toContainText("没有改动任何书：选中的书里有的刚被移走或放回");
    await expect(page.getByRole("checkbox", { name: /批量测试/ })).toHaveCount(2);
  });

  await bar.getByRole("button", { name: "完成", exact: true }).click();
  await expect(bar).toHaveCount(0);
  await page.getByRole("link", { name: /批量测试甲/ }).click();
  await expect(page).toHaveURL(new RegExp(ids["批量测试甲"]!));
  for (const title of ["批量测试甲", "批量测试乙", "留在书库"]) await page.request.delete(`/api/admin/books/${ids[title]}`);
  for (const id of Object.values(ids)) await page.request.delete(`/api/admin/trash/${id}`);
});

test("sorts books into groups, switches between them and manages them (#475)", async ({ page }) => {
  await login(page);
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  const ids: Record<string, string> = {};
  for (const title of ["分组测试甲", "分组测试乙", "分组测试丙"]) {
    const [id, versionId] = [crypto.randomUUID(), crypto.randomUUID()];
    await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from(title) });
    await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from("正文一。") });
    const chapters = [{ order: 0, title: "第一章", number: 1, byteOffset: 0, byteLength: 12, volume: null, notice: false }];
    expect((await page.request.post("/api/admin/books", { data: { id, versionId, title, originalName: `${title}.txt`, options, chapters } })).status()).toBe(201);
    ids[title] = id;
  }
  await page.goto("/");
  const books = page.locator("[data-book]").filter({ hasText: "分组测试" });
  const tabs = page.getByRole("tablist", { name: "分组" });
  const tab = (name: string) => tabs.getByRole("tab", { name, exact: true });
  const bar = page.getByRole("region", { name: "批量操作" });
  const dialog = page.getByRole("dialog");
  const pick = (title: string) => page.getByRole("checkbox", { name: `选择《${title}》` }).click();
  await expect(books).toHaveCount(3);
  await expect(tabs).toHaveCount(0);

  await test.step("creates a group while moving, and unchecks the moved books", async () => {
    await page.getByRole("button", { name: "选择", exact: true }).click();
    await pick("分组测试甲");
    await pick("分组测试乙");
    await bar.getByRole("button", { name: "移到分组" }).click();
    await expect(dialog.getByRole("heading", { name: "把 2 本书移到分组" })).toBeVisible();
    await dialog.getByRole("button", { name: "新建并移入" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("先输入名字。");
    await dialog.getByLabel("新分组的名字").fill("未分组");
    await dialog.getByRole("button", { name: "新建并移入" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("「未分组」是固定的，换一个名字。");
    await dialog.getByLabel("新分组的名字").fill("准备看");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(bar.getByText("已把 2 本书移到「准备看」。").last()).toBeVisible();
    await expect(bar.getByText("点书来选择")).toBeVisible();
    await expect(bar).toBeFocused();
    await expect(tabs.getByRole("tab")).toHaveText(["全部", "准备看", "未分组"]);
  });

  await test.step("tabs narrow the list; one click moves a book to another group or out", async () => {
    await tab("准备看").click();
    await expect(books).toHaveCount(2);
    await pick("分组测试乙");
    await bar.getByRole("button", { name: "移到分组" }).click();
    await expect(dialog.getByRole("heading", { name: "把《分组测试乙》移到分组" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "准备看", exact: true })).toHaveAttribute("aria-pressed", "true");
    await dialog.getByRole("button", { name: "未分组", exact: true }).click();
    await expect(bar.getByText("已把 1 本书移出分组。").last()).toBeVisible();
    await expect(books).toHaveText([/分组测试甲/]);
    await bar.getByRole("button", { name: "完成" }).click();
  });

  await test.step("search stays in the group and offers the whole library", async () => {
    await page.getByLabel("搜索书库").fill("分组测试丙");
    await expect(page.getByText("「准备看」里没有匹配的书。")).toBeVisible();
    await expect(page.getByText("显示 0 / 1 本")).toBeVisible();
    await page.getByRole("button", { name: "在全部书里找（1 本）" }).click();
    await expect(tab("全部")).toHaveAttribute("aria-selected", "true");
    await expect(books).toHaveText([/分组测试丙/]);
    await page.getByLabel("搜索书库").fill("");
  });

  await test.step("the current group survives a reload and works in the shelf, with the keyboard", async () => {
    await tab("全部").focus();
    await page.keyboard.press("ArrowRight");
    await expect(tab("准备看")).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "书架", exact: true }).click();
    await page.reload();
    await expect(tab("准备看")).toHaveAttribute("aria-selected", "true");
    await expect(books).toHaveCount(1);
    await page.getByRole("button", { name: "列表", exact: true }).click();
  });

  await test.step("the book page shows and changes the group", async () => {
    await page.goto(`/books/${ids["分组测试丙"]}`);
    await page.getByRole("button", { name: "分组：未分组" }).click();
    await dialog.getByLabel("新分组的名字").fill("准备看");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toHaveText("已经有这个分组了。");
    await dialog.getByLabel("新分组的名字").fill("搁置");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "分组：搁置" })).toBeFocused();
  });

  await test.step("manages groups: rename, order, create, delete", async () => {
    await page.goto("/");
    await page.getByRole("button", { name: "管理分组" }).click();
    const name = (group: string) => dialog.getByLabel(`分组名：${group}`, { exact: true });
    await name("搁置").fill("准备看");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toHaveText("已经有这个分组了。");
    await expect(name("搁置")).toHaveValue("搁置");
    await name("搁置").fill("以后再看");
    await page.keyboard.press("Enter");
    await expect(name("以后再看")).toBeFocused();
    await dialog.getByLabel("新分组的名字").fill("空的");
    await dialog.getByRole("button", { name: "新建", exact: true }).click();
    await expect(name("空的")).toBeVisible();
    await expect(dialog.getByLabel("新分组的名字")).toHaveValue("");
    // 连点两次：两次都生效，中途不跳回旧的顺序。
    await dialog.getByRole("button", { name: "上移 空的" }).click();
    await dialog.getByRole("button", { name: "上移 空的" }).click();
    await expect.poll(async () => (await (await page.request.get("/api/admin/groups")).json()).groups.map((g: { name: string }) => g.name)).toEqual(["空的", "准备看", "以后再看"]);
    await expect(dialog.getByRole("listitem").first()).toContainText("0 本");
    // 改名没有保存、紧接着的排序成功：改名的错误还在，名字变回去。
    await page.route("**/api/admin/groups/*", (route) => (route.request().method() === "PATCH" ? route.fulfill({ status: 409, json: { error: "group_exists" } }) : route.fallback()));
    await name("空的").fill("别处已有");
    await dialog.getByRole("button", { name: "下移 准备看" }).click();
    await expect.poll(async () => (await (await page.request.get("/api/admin/groups")).json()).groups.map((g: { name: string }) => g.name)).toEqual(["空的", "以后再看", "准备看"]);
    await expect(dialog.getByRole("alert")).toHaveText("没有保存：已经有这个分组了。");
    await expect(name("空的")).toBeVisible();
    await page.unroute("**/api/admin/groups/*");
    await dialog.getByRole("button", { name: "删除 以后再看" }).click();
    await expect(page.getByText("里面的 1 本书不会删除，会回到「未分组」。")).toBeVisible();
    await page.getByRole("button", { name: "删除分组", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "管理分组" })).toBeFocused();
    await expect(name("以后再看")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "管理分组" })).toBeFocused();
    await expect(tabs.getByRole("tab")).toHaveText(["全部", "空的", "准备看", "未分组"]);
    await tab("空的").click();
    await expect(page.getByText("这个分组还没有书。点「选择」勾选书，再点「移到分组」。")).toBeVisible();
    await tab("未分组").click();
    await expect(books).toHaveCount(2);
  });

  await test.step("fits a phone", async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    for (const name of ["二十个字的超长分组名会不会挤坏标签页呢", "睡前看", "通勤听书"]) await page.request.post("/api/admin/groups", { data: { name } });
    await page.reload();
    await expect(tab("未分组")).toHaveAttribute("aria-selected", "true");
    await expect(tab("未分组")).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "选择", exact: true }).click();
    await expect(bar.getByRole("button", { name: "移到分组" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  await test.step("deleting the last group hides the tabs and keeps the dialog", async () => {
    const { groups } = await (await page.request.get("/api/admin/groups")).json();
    for (const g of groups.slice(1)) await page.request.delete(`/api/admin/groups/${g.id}`);
    await page.reload();
    await page.getByRole("button", { name: "管理分组" }).click();
    await dialog.getByRole("button", { name: "删除 空的" }).click();
    await expect(page.getByText("这个分组里没有书。")).toBeVisible();
    await page.getByRole("button", { name: "删除分组", exact: true }).click();
    await expect(dialog.getByLabel("新分组的名字")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tabs).toHaveCount(0);
    await expect(page.getByRole("button", { name: "选择", exact: true })).toBeFocused();
    await expect(books).toHaveCount(3);
  });
});

test("the shelf selects books by dragging, ranges and keys (#463)", async ({ page }) => {
  await login(page);
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  const long = "书架测试：关于我在异世界图书馆当了三百年管理员之后终于发现所有藏书其实都是同一个人写的这件事";
  const ids: string[] = [];
  // 最近更新的在前：书 0 最后导入。
  for (let i = 13; i >= 0; i--) {
    const [id, versionId] = [crypto.randomUUID(), crypto.randomUUID()];
    await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from("原稿") });
    await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from("正文一。正文二。") });
    const chapters = [0, 1].map((order) => ({ order, title: `第${order + 1}章`, number: order + 1, byteOffset: order * 12, byteLength: 12 }));
    const title = i === 0 ? long : `书架测试${i}`;
    expect((await page.request.post("/api/admin/books", { data: { id, versionId, title, originalName: "a.txt", options, chapters } })).status()).toBe(201);
    ids.unshift(id);
    if (i === 1) await page.request.put(`/api/admin/books/${id}/reading`, { data: { status: "reading", versionId, order: 0 } });
  }
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "列表", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "书架", exact: true }).click();
  await page.getByLabel("搜索书库").fill("书架测试");
  const books = page.locator("[data-book]");
  await expect(books).toHaveCount(14);
  const bar = page.getByRole("region", { name: "批量操作" });
  const count = bar.locator("[aria-live=polite]");
  const mouse = page.mouse;
  // 拖动开始后布局不变（操作栏吸底），坐标只算一次。
  const box = async (i: number) => (await books.nth(i).boundingBox())!;
  const [b0, b1, b2, b5] = [await box(0), await box(1), await box(2), await box(5)];
  const left = { x: b0.x - 12, y: b0.y + 20 };
  const mid = (b: typeof b0) => ({ x: b.x + b.width / 2, y: b.y + 80 });
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }, release = true) => {
    await mouse.move(from.x, from.y);
    await mouse.down();
    await mouse.move(to.x, to.y, { steps: 5 });
    if (release) await mouse.up();
  };
  const gap = { x: b1.x - 8, y: b1.y + 80 };

  await test.step("cards show progress and the full title only when it is cut", async () => {
    await expect(page.getByRole("link", { name: "书架测试1，佚名，在读，第 1 / 2 章" })).toBeVisible();
    await mouse.move(mid(b1).x, mid(b1).y);
    await page.waitForTimeout(500);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await mouse.move(mid(b0).x, mid(b0).y);
    await expect(page.getByRole("tooltip")).toHaveText(long);
  });

  await test.step("dragging from blank space selects, again unselects, a mixed box selects all", async () => {
    await drag(mid(b1), mid(b2));
    await expect(bar).toHaveCount(0);
    await drag(left, mid(b1));
    await expect(count).toHaveText("已选 2 本");
    await drag(left, mid(b1));
    await expect(count).toHaveText("点书来选择");
    await drag(left, mid(b1));
    await drag(left, mid(b2), false);
    await expect(count).toHaveText("已选 3 本");
    await mouse.move(mid(b1).x, mid(b1).y, { steps: 3 });
    await expect(count).toHaveText("点书来选择");
    await mouse.move(mid(b2).x, mid(b2).y, { steps: 3 });
    await mouse.up();
    await expect(count).toHaveText("已选 3 本");
    await expect(page.locator("[data-marquee]")).toHaveCount(0);
  });

  await test.step("blank space clears and can be undone; Esc clears, then exits", async () => {
    await mouse.click(gap.x, gap.y);
    await expect(count).toHaveText("点书来选择");
    // 作废的拖动不影响恢复。
    await drag(left, mid(b5), false);
    await expect(count).toHaveText("已选 6 本");
    await page.keyboard.press("Escape");
    await mouse.up();
    await bar.getByRole("button", { name: "恢复刚才的 3 本" }).press("Enter");
    await expect(count).toHaveText("已选 3 本");
    await expect(bar).toBeFocused();
    // 拖动中按 Esc 只作废这次，在同一本书上松手也不误点。
    await drag(mid(b5), { x: mid(b5).x + 20, y: mid(b5).y + 20 }, false);
    await expect(count).toHaveText("已选 4 本");
    await page.keyboard.press("Escape");
    await expect(count).toHaveText("已选 3 本");
    await mouse.up();
    await expect(count).toHaveText("已选 3 本");
    // 对话框的遮罩和输入框里的 Esc 都不影响勾选。
    await bar.getByRole("button", { name: "移到回收站" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    // Radix 在打开后的下一个任务里才开始监听外面的点击。
    await page.waitForTimeout(50);
    await mouse.click(5, 400);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByLabel("搜索书库").press("End");
    await expect(count).toHaveText("已选 3 本");
    await bar.focus();
    await page.keyboard.press("Escape");
    await expect(count).toHaveText("点书来选择");
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    await expect(page.getByRole("button", { name: "选择", exact: true })).toBeFocused();
  });

  await test.step("the checkbox on a cover starts selecting; Shift picks a range; the shortcut picks all", async () => {
    await books.nth(1).hover();
    await page.getByRole("checkbox", { name: "选择《书架测试1》" }).click();
    await expect(count).toHaveText("已选 1 本");
    await expect(page.getByRole("checkbox", { name: "选择《书架测试1》" })).toBeFocused();
    await books.nth(4).getByText("书架测试4").last().click({ modifiers: ["Shift"] });
    await expect(count).toHaveText("已选 4 本");
    await page.keyboard.press("ControlOrMeta+a");
    await expect(count).toHaveText("已选 14 本");
    // 起点被「全不选」取消后，Shift 仍从那里勾选。
    await bar.getByRole("button", { name: "全不选" }).click();
    await books.nth(2).getByText("书架测试2").last().click({ modifiers: ["Shift"] });
    await expect(count).toHaveText("已选 2 本");
    await page.keyboard.press("ControlOrMeta+a");
    // 清空和恢复都只管看得到的书。
    await page.getByLabel("搜索书库").fill("书架测试1");
    await expect(count).toHaveText("已选 5 本");
    await bar.focus();
    await page.keyboard.press("Escape");
    await expect(bar.getByRole("button", { name: "恢复刚才的 5 本" })).toBeVisible();
    await page.getByLabel("搜索书库").fill("书架测试12");
    await bar.getByRole("button", { name: "恢复刚才的 1 本" }).click();
    await page.getByLabel("搜索书库").fill("书架测试");
    await expect(count).toHaveText("已选 10 本");
    await bar.getByRole("button", { name: "完成", exact: true }).click();
  });

  await test.step("scrolls near the edge while dragging", async () => {
    await page.setViewportSize({ width: 1100, height: 420 });
    await drag(left, { x: b5.x + 40, y: 410 }, false);
    await expect(count).toHaveText("已选 14 本");
    await mouse.up();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  });

  await test.step("the list works the same way, and the choice is remembered", async () => {
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.evaluate(() => scrollTo(0, 0));
    await page.getByRole("button", { name: "列表", exact: true }).click();
    await expect(count).toHaveText("已选 14 本");
    await page.getByRole("button", { name: "完成", exact: true }).first().click();
    await page.reload();
    await expect(page.getByRole("button", { name: "列表", exact: true })).toHaveAttribute("aria-pressed", "true");
    const row = await box(1);
    await drag({ x: row.x - 12, y: row.y + 5 }, { x: row.x + 40, y: row.y + row.height + 10 });
    await expect(count).toHaveText("已选 2 本");
    await page.getByRole("button", { name: "书架", exact: true }).click();
    await page.reload();
    await expect(page.getByRole("button", { name: "书架", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  });

  await test.step("leaving from the bar keeps the scroll position", async () => {
    for (const width of [390, 640, 820, 1100]) {
      await page.setViewportSize({ width, height: 500 });
      await page.getByRole("button", { name: "选择", exact: true }).click();
      // 栏里内容最多时（可以恢复勾选），「完成」仍在右端，栏不溢出。
      await page.getByRole("checkbox", { name: "选择《书架测试1》" }).click();
      await page.keyboard.press("Escape");
      await expect(bar.getByRole("button", { name: "恢复刚才的 1 本" })).toBeVisible();
      const done = bar.getByRole("button", { name: "完成", exact: true });
      const [outer, inner] = [(await bar.boundingBox())!, (await done.boundingBox())!];
      expect(outer.x + outer.width - inner.x - inner.width).toBeGreaterThan(0);
      expect(outer.x + outer.width - inner.x - inner.width).toBeLessThan(20);
      expect(await bar.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
      await page.evaluate(() => scrollTo(0, 300));
      await done.click();
      await expect(bar).toHaveCount(0);
      await expect(page.getByRole("button", { name: "选择", exact: true })).toBeFocused();
      expect(await page.evaluate(() => scrollY)).toBe(300);
    }
  });

  for (const id of ids) {
    await page.request.delete(`/api/admin/books/${id}`);
    await page.request.delete(`/api/admin/trash/${id}`);
  }
});

test("backs up books to a zip, resumes after a failure, and restores deleted books (#396)", async ({ page }, info) => {
  await login(page);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const text = "正文一。正文二。";
  const books: { id: string; title: string }[] = [];
  for (const title of ["备份测试甲", "备份测试乙", "备份测试丙"]) {
    const [id, versionId] = [crypto.randomUUID(), crypto.randomUUID()];
    await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from(`${title}的原稿`) });
    await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from(text) });
    const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
    const chapters = [0, 1].map((order) => ({ order, title: `第${order + 1}章`, number: order + 1, byteOffset: order * 12, byteLength: 12, volume: "卷一", notice: false }));
    expect((await page.request.post("/api/admin/books", { data: { id, versionId, title, originalName: `${title}.txt`, options, chapters } })).status()).toBe(201);
    await page.request.put(`/api/admin/books/${id}/cover`, { data: png });
    await page.request.patch(`/api/admin/books/${id}`, { data: { tags: ["备份"], intro: "简介" } });
    books.push({ id, title });
  }
  const read = async (id: string) => {
    const detail = await (await page.request.get(`/api/admin/books/${id}`)).json();
    // 恢复后版本 ID 与文件的键名是新的，其余都不变。
    return { ...detail, version: { ...detail.version, id: "" }, book: { ...detail.book, coverKey: null, originalKey: null, currentVersionId: "" } };
  };
  const unpicked = books.pop()!; // 丙不选，留在书库里
  const before = await Promise.all(books.map((b) => read(b.id)));

  await page.goto("/settings");
  const backup = page.getByRole("region", { name: "备份", exact: true });
  const restore = page.getByRole("region", { name: "恢复", exact: true });
  const words = page.locator("#filter-words");
  const originalWords = await words.inputValue();
  await expect(backup.getByText("还没有备份过")).toBeVisible();

  // 只选这两本；第二本读取失败一次后从那本继续。
  await backup.getByRole("button", { name: "只备份部分书" }).click();
  await backup.getByRole("button", { name: "全不选" }).click();
  await expect(backup.getByRole("button", { name: "下载备份" })).toBeDisabled();
  for (const b of books) await backup.getByText(b.title, { exact: true }).click();
  await expect(backup.getByText("已选 2 本")).toBeVisible();
  const url = `**/api/admin/books/${books[0]!.id}/original`; // 列表里新书在前，甲排第二
  await page.route(url, (route) => route.abort());
  await backup.getByRole("button", { name: "下载备份" }).click();
  await expect(backup.getByRole("alert")).toContainText("《备份测试甲》读取失败：网络连接中断");
  await expect(restore.getByRole("button", { name: "选择备份文件" })).toBeDisabled();
  await page.unroute(url);
  await test.step("a failed background refresh or a cancelled navigation keeps the backup", async () => {
    const options = "**/api/admin/settings/process-options";
    let failures = 0;
    await page.route(options, (route) => (failures++, route.fulfill({ status: 500, json: { error: "x" } })));
    await page.evaluate(() => (window.dispatchEvent(new Event("offline")), window.dispatchEvent(new Event("online"))));
    // 首次加 3 次重试都失败后，查询才进入错误状态。
    await expect.poll(() => failures, { timeout: 20_000 }).toBe(4);
    await page.waitForTimeout(500);
    await page.unroute(options);
    await expect(backup.getByRole("button", { name: "从这本继续" })).toBeVisible();
    await page.getByRole("navigation").getByRole("link").first().click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await expect(dialog).toContainText("备份还没有完成，要离开吗？");
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(page).toHaveURL(/\/settings$/);
  });
  const downloading = page.waitForEvent("download");
  // 离开确认框打开时备份完成：确认框收起，留在本页。
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(url, async (route) => (await held, route.continue()));
  await backup.getByRole("button", { name: "从这本继续" }).click();
  await page.getByRole("navigation").getByRole("link").first().click();
  await expect(page.getByText("备份还没有完成，要离开吗？")).toBeVisible();
  release();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^novarium-备份-\d{4}-\d\d-\d\d\.zip$/);
  await expect(backup.getByRole("status")).toContainText("（2 本，");
  await expect(page.getByText("要离开吗？")).toHaveCount(0);
  await page.unroute(url);
  // 还有其他书没备份，不算一次完整的备份。
  await expect(backup.getByText("还没有备份过")).toBeVisible();
  const zip = info.outputPath("backup.zip");
  await download.saveAs(zip);

  const chooser = page.getByLabel("备份文件", { exact: true });
  await test.step("a wrong file changes nothing", async () => {
    await chooser.setInputFiles({ name: "x.zip", mimeType: "application/zip", buffer: Buffer.from("不是 zip") });
    await expect(restore.getByRole("alert")).toContainText("这不是归藏的备份文件");
  });

  await test.step("books still in the library are skipped", async () => {
    await chooser.setInputFiles(zip);
    await expect(restore.getByText("备份里的书都已在书库中，不需要恢复。")).toBeVisible();
    await restore.getByRole("button", { name: "关闭" }).click();
  });

  await test.step("deleted books come back unchanged, settings only when ticked", async () => {
    for (const b of books) await page.request.delete(`/api/admin/books/${b.id}`);
    // 还在回收站里的书不从备份恢复。
    await chooser.setInputFiles(zip);
    await expect(restore.getByText("有 2 本在回收站里，请到那里恢复，这里会跳过。")).toBeVisible();
    await expect(restore.getByRole("button", { name: /^恢复 \d+ 本$/ })).toHaveCount(0);
    await restore.getByRole("button", { name: "关闭" }).click();
    for (const b of books) await page.request.delete(`/api/admin/trash/${b.id}`);
    await words.fill("备份后加的词");
    await words.locator("xpath=ancestor::*[@data-slot='card']").getByRole("button", { name: "保存" }).click();
    await expect(page.getByText("已保存", { exact: true })).toBeVisible();
    await chooser.setInputFiles(zip);
    await expect(restore.getByText("将加入 2 本")).toBeVisible();
    await restore.getByRole("checkbox").click();
    await page.route("**/api/admin/books/restore", (route) => route.abort(), { times: 1 });
    await restore.getByRole("button", { name: "恢复 2 本" }).click();
    await expect(restore.getByRole("alert")).toContainText("恢复失败：网络连接中断");
    await restore.getByRole("button", { name: "从这本继续" }).click();
    await expect(restore.getByRole("status")).toContainText("已恢复 2 本，以及默认整理选项和过滤词表");
    await expect(words).toHaveValue(originalWords);
    expect(await Promise.all(books.map((b) => read(b.id)))).toEqual(before);
    expect((await page.request.get(`/api/admin/books/${books[0]!.id}/cover`)).status()).toBe(200);
    expect(await (await page.request.get(`/api/admin/books/${books[0]!.id}/original`)).text()).toBe("备份测试甲的原稿");
  });

  await test.step("a full backup records the time, later edits show as changed", async () => {
    await backup.getByRole("button", { name: "下载备份" }).click();
    await expect(backup.getByText(/^上次备份 [\d-]+ [\d:]+$/)).toBeVisible();
    await page.request.patch(`/api/admin/books/${unpicked.id}`, { data: { intro: "改过" } });
    await page.reload();
    await expect(backup.getByText("，之后 1 本书有变化")).toBeVisible();
    await backup.getByRole("button", { name: "只备份部分书" }).click();
    await expect(backup.getByText("已选 1 本")).toBeVisible();
  });

  await test.step("a backup from days ago shows how long it has been", async () => {
    const { now, books: all } = (await (await page.request.get("/api/admin/backup")).json()) as { now: number; books: { id: string }[] };
    await page.request.put("/api/admin/backup", { data: { at: now - 21 * 86_400_000, ids: all.map((b) => b.id) } });
    await page.reload();
    await expect(backup.getByText(`已 21 天没备份，${all.length} 本书有变化`)).toBeVisible();
  });
  books.push(unpicked);

  for (const b of books) await page.request.delete(`/api/admin/books/${b.id}`);
});

test("rolls back to an old version and forward again (#398, #434)", async ({ page }) => {
  await login(page);
  await page.goto("/import");
  await page.locator("#file").setInputFiles({
    name: "回退测试书.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("第一章 开端\n　　他推门走了进去。\n第二章 继续\n　　雨一直没有停。\n"),
  });
  await expect(page.getByText("2 章 · 整理后")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "导入这本书", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+$/, { timeout: 60_000 });
  const open = page.getByRole("button", { name: "回退版本" });
  await expect(page.getByText("2 章 · 原稿")).toBeVisible();
  await expect(open).toHaveCount(0);

  // 保存一个只有一章的新版本。
  const id = page.url().split("/").pop()!;
  const { version } = await (await page.request.get(`/api/admin/books/${id}`)).json();
  const versionId = crypto.randomUUID();
  await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from("全部正文") });
  const chapters = [{ order: 0, title: "整本", number: null, byteOffset: 0, byteLength: 12, volume: "卷一" }];
  expect((await page.request.post(`/api/admin/books/${id}/versions`, { data: { versionId, options: version.options, chapters } })).status()).toBe(201);
  await page.reload();
  await expect(page.getByText("1 章 · 原稿")).toBeVisible();

  const dialog = page.getByRole("dialog", { name: "回退到哪一版？" });
  await open.click();
  await expect(dialog.getByRole("row", { name: "章节" })).toHaveText("章节1 章2 章");
  await expect(dialog.getByRole("row", { name: "分卷" })).toHaveText("分卷1 卷没有");
  await expect(dialog.getByRole("radio", { name: /2 章 · 保留到 \d\d-\d\d/ })).toBeChecked();
  await expect(dialog.getByText("最早")).toHaveCount(0);
  await dialog.getByRole("button", { name: "回退版本" }).click();
  await expect(page.getByRole("status").filter({ hasText: "已换到" })).toBeVisible();
  await expect(page.getByText("2 章 · 原稿")).toBeVisible();
  await expect(page.getByText("他推门走了进去。")).toBeVisible();

  // 再换回来；另一个页面已经换过时不会换错，给出说明。
  await open.click();
  await expect(dialog).toBeVisible();
  await page.request.post(`/api/admin/books/${id}/previous`, { data: { versionId } });
  await dialog.getByRole("button", { name: "回退版本" }).click();
  await expect(dialog.getByRole("alert")).toContainText("没有回退");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.getByText("1 章 · 原稿")).toBeVisible();
  await expect(page.getByText("全部正文")).toBeVisible();

  // 重新整理页打开期间，另一个页面回退了版本：不保存，说明原因。
  await page.getByRole("link", { name: "重新整理", exact: true }).click();
  const save = page.getByRole("button", { name: "保存为新版本" }).first();
  await expect(save).toBeEnabled({ timeout: 60_000 });
  await page.request.post(`/api/admin/books/${id}/previous`, { data: { versionId: version.id } });
  await save.click();
  await expect(page.getByRole("alert")).toContainText("这本书刚在别的页面改过，没有保存");

  // 再保存一个三章的版本，有两个旧版本可选；对比跟着选中的变，回退到较早的一个。
  const third = crypto.randomUUID();
  await page.request.put(`/api/admin/books/${id}/versions/${third}/text`, { data: Buffer.from("甲乙丙") });
  const three = ["一", "二", "三"].map((title, order) => ({ order, title, number: null, byteOffset: order * 3, byteLength: 3 }));
  expect((await page.request.post(`/api/admin/books/${id}/versions`, { data: { versionId: third, options: version.options, chapters: three } })).status()).toBe(201);
  await page.goto(`/books/${id}`);
  await open.click();
  await expect(dialog.getByRole("radio")).toHaveCount(2);
  await expect(dialog.getByRole("radio", { name: /最近/ })).toBeChecked();
  await expect(dialog.getByRole("row", { name: "章节" })).toHaveText("章节3 章1 章");
  await dialog.getByRole("radio", { name: /最早/ }).check();
  await expect(dialog.getByRole("row", { name: "章节" })).toHaveText("章节3 章2 章");
  await dialog.getByRole("button", { name: "回退版本" }).click();
  await expect(page.getByText("2 章 · 原稿")).toBeVisible();
  await page.request.delete(`/api/admin/books/${id}`);
});

test("reading progress reported by a client shows in the library and on the book page (#406)", async ({ page }) => {
  await login(page);
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  for (const [i, id] of ids.entries()) {
    const versionId = crypto.randomUUID();
    await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from("原稿") });
    await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from("正文".repeat(4)) });
    const chapters = Array.from({ length: 4 }, (_, order) => ({ order, title: `第${order + 1}章 标题`, number: order + 1, byteOffset: order * 6, byteLength: 6 }));
    const data = { id, versionId, title: `进度测试${i + 1}`, originalName: "a.txt", options, chapters };
    expect((await page.request.post("/api/admin/books", { data })).status()).toBe(201);
  }
  const created = await (await page.request.post("/api/admin/tokens", { data: { name: "进度测试" } })).json();
  const report = (order: number) =>
    page.request.post(`/api/source/books/${ids[0]}/progress`, { headers: JSON.parse(created.bookSource.header), data: { order, title: `第${order + 1}章 标题` } });
  expect((await report(1)).status()).toBe(200);

  await page.goto("/");
  await page.getByRole("searchbox", { name: "搜索书库" }).fill("进度测试");
  const row = page.getByRole("listitem").filter({ hasText: "进度测试1" });
  const progress = row.getByText("在读 · 第 2 / 4 章").filter({ visible: true });
  await expect(progress).toHaveCount(1);
  await expect(page.getByRole("listitem").filter({ hasText: "进度测试2" })).not.toContainText("未读");
  const titles = page.getByRole("listitem").getByText(/^进度测试\d$/).and(page.locator("p > span"));
  await expect(titles).toHaveText(["进度测试2", "进度测试1"]);
  await page.getByRole("button", { name: "最近阅读" }).click();
  await expect(titles).toHaveText(["进度测试1", "进度测试2"]);
  await page.getByRole("button", { name: /^筛选/ }).click();
  await page.getByRole("group", { name: "阅读", exact: true }).getByRole("button", { name: "未读" }).click();
  await expect(titles).toHaveText(["进度测试2"]);
  await page.getByRole("button", { name: "清除", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(progress).toHaveCount(1);

  await row.getByRole("link").click();
  const card = page.getByRole("region", { name: "阅读进度" });
  await expect(card).toContainText("读到「第2章 标题」");
  await card.getByRole("button", { name: "标为读完" }).click();
  await expect(card).toContainText("读完");
  await expect(card.getByRole("button", { name: "标为读完" })).toHaveCount(0);
  await card.getByRole("button", { name: "标为未读" }).click();
  await expect(card).toContainText("未读");
  await expect(card.getByRole("button", { name: "标为未读" })).toHaveCount(0);

  await test.step("the position can be set to a chosen chapter (#461)", async () => {
    const dialog = page.getByRole("dialog", { name: "读到哪一章" });
    const open = card.getByRole("button", { name: "选择章节" });
    const find = dialog.getByRole("searchbox", { name: "查找章节" });
    await open.click();
    await find.fill("没有这章");
    await expect(dialog).toContainText("没有找到「没有这章」");
    await find.fill("3");
    await expect(dialog.getByRole("listitem")).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await dialog.getByRole("button", { name: "第3章 标题" }).press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(card).toContainText("在读 · 第 3 / 4 章");
    await expect(open).toBeFocused();
    await open.click();
    await expect(dialog.getByRole("button", { name: /第3章/ })).toHaveAttribute("aria-current", "true");
    await dialog.getByRole("button", { name: "第4章 标题" }).click();
    await expect(card).toContainText("读完");
    // 期间重新整理过：不写入，在弹窗里说明。
    await page.route("**/reading", (route) => route.fulfill({ status: 409, json: { error: "book_changed" } }), { times: 1 });
    await open.click();
    const first = dialog.getByRole("button", { name: "第1章 标题" });
    await first.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("请刷新页面后再试");
    await expect(first).toBeFocused();
    await page.keyboard.press("Escape");
    await card.getByRole("button", { name: "标为未读" }).click();
    await expect(card).toContainText("未读");
  });

  await test.step("the opened chapters show on the statistics page, also after marking unread (#418)", async () => {
    await report(3);
    await page.getByRole("link", { name: "统计", exact: true }).click();
    await expect(page.getByRole("heading", { name: "统计", exact: true })).toBeVisible();
    const reading = page.getByRole("region", { name: "阅读", exact: true });
    await expect(reading).toContainText("今天翻开了 2 章。");
    await expect(reading).toContainText("本月读完 1 本。");
    // 只读过一天：不画图，列出读的书（#430）。
    await expect(reading.getByRole("img", { name: /天在读/ })).toHaveCount(0);
    await expect(reading.getByRole("link", { name: /进度测试1.*2 章/ })).toHaveAttribute("href", `/books/${ids[0]}`);
    await expect(page.getByRole("region", { name: "书库之最" }).getByRole("listitem")).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await page.request.delete(`/api/admin/books/${ids[0]}`);
    await page.reload();
    await expect(page.getByRole("heading", { name: "统计", exact: true })).toBeVisible();
    await expect(page.getByText("今天翻开了")).toHaveCount(0);
  });

  await page.request.delete(`/api/admin/books/${ids[1]}`);
  await page.request.delete(`/api/admin/tokens/${created.token.id}`);
});

test("all the names of one character are merged at once, including one missing from the list (#451)", async ({ page }) => {
  await login(page);
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  // 前 5 章只有姓名和「老九」；「沈九爷」从第 6 章起，在那之前不能提示。
  const bodies = Array.from({ length: 10 }, (_, i) => `　　沈砚秋推开门。\n　　老九笑了。\n${i < 5 ? "" : "　　沈九爷坐下。\n　　沈会长点头。\n　　沈先生起身。\n　　沈九走了。\n"}`);
  const [id, versionId] = [crypto.randomUUID(), crypto.randomUUID()];
  await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from("原稿") });
  await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from(bodies.join("")) });
  let byteOffset = 0;
  const chapters = bodies.map((body, order) => {
    const byteLength = Buffer.byteLength(body);
    byteOffset += byteLength;
    return { order, title: `第${order + 1}章 标题`, number: order + 1, byteOffset: byteOffset - byteLength, byteLength };
  });
  expect((await page.request.post("/api/admin/books", { data: { id, versionId, title: "叫法测试", originalName: "a.txt", options, chapters } })).status()).toBe(201);
  const url = `/api/admin/books/${id}/people`;
  const names = ["沈砚秋", "九爷", "老九", "沈会长", "沈先生"];
  const people = { words: Object.fromEntries(names.map((n) => [n, "person"])), added: [], removed: [], merged: {} };
  await page.request.put(url, { data: { people, base: null } });
  // #451 之前数过的书：没有 ranks，打开时补数。
  await page.request.put(`${url}/counts`, { data: { versionId, rows: {}, joined: { names, forms: {} } } });
  const created = await (await page.request.post("/api/admin/tokens", { data: { name: "叫法测试" } })).json();
  await page.request.post(`/api/source/books/${id}/progress`, { headers: JSON.parse(created.bookSource.header), data: { order: 4, title: "第5章 标题" } });

  const name = (n: string) => page.getByRole("button", { name: new RegExp(`^${n}`) }).and(page.locator("[aria-expanded]:not([aria-haspopup])"));
  const row = (n: string) => page.getByRole("listitem").filter({ has: name(n) });
  const hint = page.getByRole("region", { name: "可能是同一个人" });
  await page.goto(`/books/${id}/people`);
  await expect(row("老九")).toContainText("5 次");
  await expect.poll(async () => (await (await page.request.get(url)).json()).counts.ranks).toEqual({ 沈九爷: [5, 1, 6, 1, 7, 1, 8, 1, 9, 1], 沈九: [5, 1, 6, 1, 7, 1, 8, 1, 9, 1] });
  await expect(hint).toHaveCount(0);

  await page.getByRole("button", { name: "显示全书" }).click();
  await hint.getByRole("button", { name: "1 个角色可能还有别的叫法" }).click();
  const group = hint.getByRole("listitem", { name: "沈砚秋" });
  const ranked = group.getByRole("group", { name: "正文里有「沈九爷」这类叫法 5 次，名单里姓沈的只有「沈砚秋」。" });
  await expect(ranked.getByRole("checkbox")).toHaveCount(3);
  await expect(ranked.locator("label", { hasText: "名单里没有" })).toContainText("沈九");
  for (const box of await group.getByRole("checkbox").all()) await box.uncheck();
  await expect(group.getByRole("button", { name: "合并 0 个" })).toBeDisabled();
  for (const box of await group.getByRole("checkbox").all()) await box.check();
  await group.getByRole("checkbox", { name: "沈先生" }).uncheck();
  await expect(group.getByText("没勾选的会记为不是同一个人", { exact: false })).toBeVisible();
  await group.getByRole("button", { name: /^选择/ }).click();
  await expect(group.getByRole("button", { name: "合并为「沈先生」" })).toHaveCount(0);
  // 自己起的名字不能和没勾选的人相同。
  await group.getByRole("button", { name: "自定义…" }).click();
  await group.getByRole("textbox", { name: "合并后显示的名字" }).fill("沈先生");
  await expect(group.getByRole("alert")).toHaveText("「沈先生」是名单里另一个人的名字。");
  await group.getByRole("button", { name: "取消" }).click();
  await group.getByRole("button", { name: "合并 4 个" }).click();
  await expect(page.getByRole("status")).toContainText("合并为「沈砚秋」。没勾选的「沈先生」记为不是同一个人，不再提示。");
  await expect(hint).toHaveCount(0);
  // 沈砚秋、老九各 10 次，沈九爷、沈会长、沈九各 5 次；「沈九爷」只算一次。
  await expect(row("沈砚秋")).toContainText("35 次");

  await expect.poll(async () => Object.keys((await (await page.request.get(url)).json()).counts.rows)).toContain("沈九");
  let downloads = 0;
  page.on("request", (request) => void (request.url().endsWith("/text") && downloads++));
  await page.reload();
  await expect(row("沈砚秋")).toContainText("35 次");
  await expect(row("沈先生")).toContainText("5 次");
  await expect(hint).toHaveCount(0);
  expect(downloads).toBe(0);

  await test.step("the aliases are listed and one can be split out (#453)", async () => {
    await expect(name("沈砚秋")).toContainText("4 个别称");
    await name("沈砚秋").click();
    const aliases = page.getByRole("group", { name: "沈砚秋的别称" });
    await expect(aliases.getByRole("button")).toHaveCount(4);
    await aliases.getByRole("button", { name: "把「老九」拆出来" }).click();
    await expect(page.getByRole("status")).toHaveText("已把「老九」从「沈砚秋」拆出来，不再提示合并。");
    await expect(name("老九")).toHaveCount(1);
    await expect(row("老九")).toContainText("10 次");
    await expect(row("沈砚秋")).toContainText("25 次");
    await expect(name("沈砚秋")).toBeFocused();
    await expect(name("沈砚秋")).toHaveAttribute("aria-expanded", "true");
    await expect(hint).toHaveCount(0);
    await page.reload();
    await expect(name("沈砚秋")).toContainText("3 个别称");
    await expect(hint).toHaveCount(0);
    // 起过名字的行：原来的主名也能拆，展开的还是这一行。
    const { people } = await (await page.request.get(url)).json();
    expect((await page.request.put(url, { data: { people: { ...people, labels: { 沈砚秋: "旅人先生" } }, base: people } })).ok()).toBe(true);
    await page.reload();
    // 在读的书只列读到的别称：前 5 章没有沈九爷。
    await page.getByRole("button", { name: "只看读过的" }).click();
    await expect(name("旅人先生")).toContainText("1 个别称");
    await expect(page.getByRole("group", { name: "旅人先生的别称" }).getByRole("button")).toHaveCount(1);
    await page.getByRole("button", { name: "显示全书" }).click();
    await page.getByRole("button", { name: "把「沈砚秋」拆出来" }).click();
    await expect(row("沈砚秋")).toContainText("10 次");
    await expect(row("旅人先生")).toContainText("15 次");
    await expect(name("旅人先生")).toHaveAttribute("aria-expanded", "true");
    await expect(name("旅人先生")).toBeFocused();
    await page.getByRole("button", { name: "只看读过的" }).click();
    await expect(name("旅人先生")).toHaveCount(0);
  });
});

test("AI finds other names of a character, quotes the text and leaves merging to the owner (#455)", async ({ page }) => {
  await login(page);
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  // 「洛维安就是沈砚秋」从第 7 章起，在那之前不能提示。
  const bodies = Array.from({ length: 10 }, (_, i) => `　　“夜莺”沈砚秋推开门。\n　　“夜莺”沈砚秋笑了。\n　　洛维安·格雷坐下。\n　　旅人就是林晚。\n　　林晚点头。\n${i < 6 ? "" : "　　原来洛维安就是沈砚秋。\n"}`);
  const [id, versionId] = [crypto.randomUUID(), crypto.randomUUID()];
  await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from("原稿") });
  await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from(bodies.join("")) });
  let byteOffset = 0;
  const chapters = bodies.map((body, order) => {
    const byteLength = Buffer.byteLength(body);
    byteOffset += byteLength;
    return { order, title: `第${order + 1}章 标题`, number: order + 1, byteOffset: byteOffset - byteLength, byteLength };
  });
  expect((await page.request.post("/api/admin/books", { data: { id, versionId, title: "别称测试", originalName: "a.txt", options, chapters } })).status()).toBe(201);
  const url = `/api/admin/books/${id}/people`;
  const names = ["沈砚秋", "洛维安", "格雷", "林晚", "旅人"];
  await page.request.put(url, { data: { people: { words: Object.fromEntries(names.map((n) => [n, "person"])), added: [], removed: [], merged: {} }, base: null } });

  const button = page.getByRole("button", { name: "AI 查找别称" });
  const hint = page.getByRole("region", { name: "可能是同一个人" });
  const row = (n: string) => page.getByRole("listitem").filter({ has: page.getByRole("button", { name: new RegExp(`^${n}`) }).and(page.locator("[aria-expanded]:not([aria-haspopup])")) });

  await page.goto(`/books/${id}/people`);
  await expect(row("沈砚秋")).toContainText("24 次");
  await expect(page.getByRole("button", { name: "重新识别" })).toBeEnabled();
  await expect(button).toHaveCount(0);

  await page.route("**/api/admin/settings/ai", (route) =>
    route.fulfill({ json: { configured: true, enabled: true, mode: null, gateway: true, metadata: false, lines: { service: "vercel", model: "m", batchSize: 128 } } }),
  );
  let calls = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/admin/ai/aliases", async (route) => {
    const { pairs } = route.request().postDataJSON() as { pairs: { a: string; b: string }[] };
    expect(pairs.map(({ a, b }) => `${a}=${b}`).sort()).toEqual(["洛维安=沈砚秋", "夜莺=沈砚秋", "旅人=林晚"].sort());
    calls++;
    if (calls === 1) return route.fulfill({ status: 502, json: { error: "ai_unavailable", kind: "busy" } });
    if (calls === 2) return route.fulfill({ json: { same: [] } });
    await held;
    return route.fulfill({ json: { same: pairs.map((_, i) => i) } });
  });
  await page.reload();
  await button.click();
  await expect(page.getByRole("alert")).toHaveText("没有查找成功：AI 服务繁忙或限流。");
  await button.click();
  await expect(page.getByRole("status")).toHaveText("AI 没有找到新的别称。");
  await expect(page.getByRole("alert")).toHaveCount(0);

  // 在读的书只说读到的部分。
  const created = await (await page.request.post("/api/admin/tokens", { data: { name: "别称测试" } })).json();
  await page.request.post(`/api/source/books/${id}/progress`, { headers: JSON.parse(created.bookSource.header), data: { order: 4, title: "第5章 标题" } });
  await page.reload();
  await button.click();
  await expect(page.getByRole("button", { name: "正在查找…" })).toBeDisabled();
  await expect(page.getByRole("status")).toHaveText("正在把 3 组名字和例句发给 Vercel AI Gateway…");
  release();
  await expect(page.getByRole("status")).toHaveText("读到的部分里，AI 找到 2 个可能的别称，请在下面核对。");
  await expect(hint.getByRole("listitem", { name: "夜莺和沈砚秋" })).toContainText("“夜莺”沈砚秋推开门");
  await expect(hint.getByText("洛维安就是沈砚秋", { exact: false })).toHaveCount(0);

  await page.getByRole("button", { name: "显示全书" }).click();
  const group = hint.getByRole("listitem", { name: "沈砚秋", exact: true });
  const ai = group.getByRole("group", { name: "AI 根据原文判断" });
  await expect(ai.getByRole("checkbox")).toHaveCount(2);
  for (const box of await ai.getByRole("checkbox").all()) await expect(box).not.toBeChecked();
  await expect(group.getByRole("button", { name: "合并 0 个" })).toBeDisabled();
  await expect(ai.locator("label", { hasText: "洛维安" })).toContainText("连同格雷");
  await expect(ai.locator("label", { hasText: "夜莺" })).toContainText("名单里没有");
  await expect(ai).toContainText("原来洛维安就是沈砚秋");
  await expect(hint.getByRole("listitem", { name: "格雷和洛维安" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.setViewportSize({ width: 1280, height: 720 });

  // 连同格雷一次合并；没勾的留着，不记为不是同一个人。
  await ai.getByRole("checkbox", { name: "洛维安" }).check();
  await expect(group.getByText("没勾选的会记为", { exact: false })).toHaveCount(0);
  await group.getByRole("button", { name: "合并 1 个" }).click();
  await expect(page.getByRole("status")).toContainText("合并为「沈砚秋」");
  await expect(hint.getByRole("listitem", { name: "格雷和洛维安" })).toHaveCount(0);
  await expect(hint.getByRole("listitem", { name: "夜莺和沈砚秋" })).toBeVisible();
  const saved = (await (await page.request.get(url)).json()).people;
  expect(saved.merged).toEqual({ 洛维安: "沈砚秋", 格雷: "沈砚秋" });
  expect(saved.apart ?? []).toEqual([]);

  // 刷新后还在，不再问 AI。
  await expect.poll(async () => (await (await page.request.get(url)).json()).counts.found?.length).toBe(3);
  await page.reload();
  await hint.getByRole("button", { name: "2 个角色可能还有别的叫法" }).click();
  await hint.getByRole("listitem", { name: "旅人和林晚" }).getByRole("button", { name: "不是" }).click();
  await expect(hint.getByRole("listitem", { name: "旅人和林晚" })).toHaveCount(0);
  await hint.getByRole("listitem", { name: "夜莺和沈砚秋" }).getByRole("button", { name: "合并", exact: true }).click();
  await expect(hint).toHaveCount(0);
  await expect(row("沈砚秋")).toContainText("别称");
  await page.reload();
  await expect(row("沈砚秋")).toContainText("3 个别称");
  await expect(hint).toHaveCount(0);
  expect(calls).toBe(3);

  // 原文说的是「旅人就是林晚」：林晚没勾选时，不能把旅人合并进沈砚秋。
  const { people: old, counts } = await (await page.request.get(url)).json();
  const fresh = { words: old.words, added: [], removed: [], merged: {} };
  await page.request.put(url, { data: { people: fresh, base: old } });
  const chain = [["旅人", "林晚"], ["林晚", "沈砚秋"]].map(([a, b]) => ({ a, b, quote: `${a}就是${b}`, order: 0 }));
  await page.request.put(`${url}/counts`, { data: { ...counts, found: chain } });
  await page.reload();
  await hint.getByRole("button", { name: /可能还有别的叫法/ }).click();
  await expect(ai.getByRole("checkbox", { name: "旅人" })).toBeDisabled();
  await expect(ai).toContainText("先勾选「林晚」");
  await ai.getByRole("checkbox", { name: "林晚" }).first().check();
  await ai.getByRole("checkbox", { name: "旅人" }).check();
  await expect(group.getByRole("button", { name: "合并 2 个" })).toBeEnabled();
  await ai.getByRole("checkbox", { name: "林晚" }).uncheck();
  await expect(group.getByRole("button", { name: "合并 0 个" })).toBeDisabled();

  // 没存上时说明。
  await page.route(`**${url}/counts`, (route) => route.fulfill({ status: 500, json: {} }));
  await button.click();
  await expect(page.getByRole("status")).toContainText("结果没有存上，离开后要重新查找。");
  await page.request.delete(`/api/admin/tokens/${created.token.id}`);
  await page.request.delete(`/api/admin/books/${id}`);
});

test("AI picks who a partial name means, and warns when it means several people (#459)", async ({ page }) => {
  await login(page);
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  // 「沈总」在前 5 章只和沈建一起出现，第 6 章起也和沈砚秋一起出现。
  const bodies = Array.from({ length: 10 }, (_, i) => `　　沈父坐下。\n　　沈建点头。\n　　${i < 5 ? "沈建" : "沈砚秋"}说：“叫我沈总。”\n`);
  const [id, versionId] = [crypto.randomUUID(), crypto.randomUUID()];
  await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from("原稿") });
  await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from(bodies.join("")) });
  let byteOffset = 0;
  const chapters = bodies.map((body, order) => {
    const byteLength = Buffer.byteLength(body);
    byteOffset += byteLength;
    return { order, title: `第${order + 1}章 标题`, number: order + 1, byteOffset: byteOffset - byteLength, byteLength };
  });
  expect((await page.request.post("/api/admin/books", { data: { id, versionId, title: "称呼测试", originalName: "a.txt", options, chapters } })).status()).toBe(201);
  const url = `/api/admin/books/${id}/people`;
  const people = { words: Object.fromEntries(["沈砚秋", "沈建", "沈总", "沈父"].map((n) => [n, "person"])), added: [], removed: [], merged: { 沈总: "沈建" } };
  await page.request.put(url, { data: { people, base: null } });
  await page.route("**/api/admin/settings/ai", (route) =>
    route.fulfill({ json: { configured: true, enabled: true, mode: null, gateway: true, metadata: false, lines: { service: "vercel", model: "m", batchSize: 128 } } }),
  );
  await page.route("**/api/admin/ai/aliases", (route) => route.fulfill({ json: { same: [] } }));
  await page.route("**/api/admin/ai/partial-names", (route) => {
    const { partials } = route.request().postDataJSON() as { partials: { word: string; options: string[] }[] };
    expect(partials.map((p) => p.word).sort()).toEqual(["沈总", "沈父"].sort());
    return route.fulfill({ json: { picks: partials.map((p) => (p.word === "沈总" ? "mixed" : p.options.indexOf("沈建"))) } });
  });
  const created = await (await page.request.post("/api/admin/tokens", { data: { name: "称呼测试" } })).json();
  await page.request.post(`/api/source/books/${id}/progress`, { headers: JSON.parse(created.bookSource.header), data: { order: 4, title: "第5章 标题" } });

  const hint = page.getByRole("region", { name: "可能是同一个人" });
  await page.goto(`/books/${id}/people`);
  await page.getByRole("button", { name: "AI 查找别称" }).click();
  // 只读到前 5 章：不透露「沈总」还指别人。
  await expect(page.getByRole("status")).toHaveText("读到的部分里，AI 找到 1 个可能的别称，请在下面核对。");
  await expect(hint.getByRole("listitem", { name: "沈父和沈建" })).toContainText("沈父坐下。 / 沈建点头。");
  await expect(hint).not.toContainText("不同的角色");
  await page.getByRole("button", { name: "显示全书" }).click();
  await expect(hint.getByRole("button", { name: "1 个角色可能还有别的叫法，1 个叫法可能指不同的角色" })).toBeVisible();
  const warning = hint.getByRole("listitem", { name: "沈总可能指不同的角色" });
  await expect(warning).toContainText("已经合并进「沈建」");
  await expect(warning.getByRole("listitem")).toHaveCount(2);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.setViewportSize({ width: 1280, height: 720 });

  await hint.getByRole("button", { name: "合并", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("合并为「沈建」");
  await page.reload();
  await hint.getByRole("button", { name: "1 个叫法可能指不同的角色" }).click();
  await warning.getByRole("button", { name: "不再提示" }).click();
  await expect(page.getByRole("status")).toHaveText("「沈总」不再提示。");
  await expect(hint).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: /^沈建/ }).first()).toContainText("2 个别称");
  await expect(hint).toHaveCount(0);
  await page.request.delete(`/api/admin/tokens/${created.token.id}`);
  await page.request.delete(`/api/admin/books/${id}`);
});

test("the people page finds names, tracks them by chapter and opens the marked chapter (#438)", async ({ page }) => {
  await login(page);
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  const verbs = ["推开门", "收起伞", "翻开书", "放下杯子", "看见一只猫", "听见雨声", "想起旧事", "沿着河边散步", "点亮灯", "合上窗"];
  const line = (name: string, i: number) => `　　${name}${verbs[i % 10]}。\n　　夜里很安静。\n　　${name}说道：“${verbs[(i * 3) % 10]}。”`;
  // 沈砚秋每章都在；洛维安从第 21 章起；格雷只跟在洛维安后面，或在第 41 章起单独出现。
  const bodies = Array.from({ length: 60 }, (_, i) =>
    [...Array(40).fill("　　雨下了很久，街上没有行人。"), line("沈砚秋", i), ...(i >= 20 ? [line("洛维安·格雷", i), line("洛维安", i + 3)] : []), ...(i >= 40 ? [line("格雷", i + 5)] : []), ...(i < 3 ? [`　　“${verbs[i]}。”林晚说道。`] : [])].join("\n"),
  );
  const [id, versionId] = [crypto.randomUUID(), crypto.randomUUID()];
  await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from("原稿") });
  await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from(bodies.join("")) });
  let byteOffset = 0;
  const chapters = bodies.map((body, order) => {
    const byteLength = Buffer.byteLength(body);
    byteOffset += byteLength;
    return { order, title: `第${order + 1}章 标题`, number: order + 1, byteOffset: byteOffset - byteLength, byteLength };
  });
  expect((await page.request.post("/api/admin/books", { data: { id, versionId, title: "角色测试", originalName: "a.txt", options, chapters } })).status()).toBe(201);

  await test.step("a text without candidates stores nothing and can be tried again", async () => {
    const [shortId, shortVersion] = [crypto.randomUUID(), crypto.randomUUID()];
    await page.request.put(`/api/admin/books/${shortId}/original`, { data: Buffer.from("原稿") });
    await page.request.put(`/api/admin/books/${shortId}/versions/${shortVersion}/text`, { data: Buffer.from("正文") });
    const only = [{ order: 0, title: "第1章 标题", number: 1, byteOffset: 0, byteLength: 6 }];
    await page.request.post("/api/admin/books", { data: { id: shortId, versionId: shortVersion, title: "短文", originalName: "a.txt", options, chapters: only } });
    await page.goto(`/books/${shortId}/people`);
    await page.getByRole("button", { name: "识别角色" }).click();
    await expect(page.getByText("没有找到角色，正文可能太短。")).toBeVisible();
    await expect(page.getByRole("button", { name: "识别角色" })).toBeEnabled();
    await page.request.delete(`/api/admin/books/${shortId}`);
  });

  await page.goto(`/books/${id}`);
  await page.getByRole("link", { name: "角色", exact: true }).click();
  await expect(page.getByText("没有开启 AI，只按规则找", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "识别角色" }).click();
  const name = (n: string) => page.getByRole("button", { name: new RegExp(`^${n}`) }).and(page.locator("[aria-expanded]:not([aria-haspopup])"));
  const row = (n: string) => page.getByRole("listitem").filter({ has: name(n) });
  await expect(row("沈砚秋")).toContainText("120 次");
  await expect(row("洛维安")).toContainText("160 次");

  await test.step("a name opens its details and a bar selects a chapter", async () => {
    await name("洛维安").click();
    await expect(row("洛维安").getByText("首次出场")).toBeVisible();
    const slider = page.getByRole("slider", { name: "洛维安的出场位置" });
    await slider.click({ position: { x: 2, y: 10 } });
    await expect(slider).toHaveAttribute("aria-valuetext", "第1章 标题，0 次");
    await slider.press("ArrowRight");
    await expect(slider).toHaveAttribute("aria-valuetext", "第2章 标题，0 次");
  });

  await test.step("a chapter link marks the first occurrence; going back keeps the row open", async () => {
    await row("洛维安").getByRole("link", { name: "第21章 标题" }).first().click();
    const mark = page.locator("article mark[data-highlight]");
    await expect(mark).toHaveText("洛维安");
    await expect(mark).toBeInViewport();
    await expect(page.locator("article h2")).toHaveText("第21章 标题");
    // 停在章节这里而不是页面顶部，列表也滚到这一章。
    await expect.poll(() => page.evaluate(() => document.querySelector("article")!.getBoundingClientRect().top)).toBeLessThan(200);
    await expect(page.getByRole("button", { name: "第21章 标题" })).toBeInViewport();
    await page.getByRole("button", { name: "第20章 标题" }).click();
    await expect(mark).toHaveCount(0);
    await page.goBack();
    await expect(name("洛维安")).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("slider", { name: "洛维安的出场位置" })).toHaveAttribute("aria-valuetext", "第2章 标题，0 次");
    // 带着展开的行打开后再离开，也不能出错。
    await row("洛维安").getByRole("link", { name: "第21章 标题" }).first().click();
    await expect(mark).toHaveText("洛维安");
    await page.goBack();
    await expect(name("洛维安")).toHaveAttribute("aria-expanded", "true");
  });

  const more = async (n: string) => page.getByRole("button", { name: `${n}的更多操作` }).click();
  await test.step("merging counts A·B once; adding the name again splits it; the list survives a reload", async () => {
    if (!(await name("格雷").count())) {
      await page.getByRole("button", { name: "加名字" }).click();
      await page.getByRole("textbox", { name: "名字或别的词" }).fill("格雷");
      await page.getByRole("button", { name: "加上" }).click();
    }
    await expect(row("格雷")).toContainText("120 次");
    await more("格雷");
    await page.getByRole("menuitem", { name: "是同一个人，合并到…" }).press("ArrowRight");
    await page.getByRole("menuitem", { name: "洛维安", exact: true }).click();
    await expect(name("格雷")).toHaveCount(0);
    // 洛维安·格雷 80 次，洛维安 80 次，格雷 40 次。
    await expect(row("洛维安")).toContainText("200 次");
    await more("沈砚秋");
    await page.getByRole("menuitem", { name: "移除" }).click();
    await expect(page.getByRole("status")).toHaveText("已移除「沈砚秋」。");
    await page.reload();
    await expect(row("洛维安")).toContainText("200 次");
    await expect(name("沈砚秋")).toHaveCount(0);
    await page.getByRole("button", { name: "加名字" }).click();
    const input = page.getByRole("textbox", { name: "名字或别的词" });
    await input.fill("不存在");
    await input.press("Enter");
    await expect(page.getByRole("status")).toHaveText("书里没有「不存在」。");
    await input.fill("沈砚秋");
    await input.press("Enter");
    await expect(row("沈砚秋")).toContainText("120 次");
  });

  await test.step("names written as one are suggested with a reason and merged under a chosen name; 不是 is remembered (#445)", async () => {
    const add = async (n: string) => {
      await page.getByRole("button", { name: "加名字" }).click();
      await page.getByRole("textbox", { name: "名字或别的词" }).fill(n);
      await page.getByRole("button", { name: "加上" }).click();
      await expect(row(n)).toBeVisible();
    };
    const hint = page.getByRole("region", { name: "可能是同一个人" });
    const pair = hint.getByRole("listitem");
    // 已经手动合并的不提示。
    await expect(hint).toHaveCount(0);
    await add("格雷");
    await hint.getByRole("button", { name: "1 个角色可能还有别的叫法" }).click();
    await expect(pair).toContainText("原文把两个名字连写成「洛维安·格雷」，共 80 次，占「格雷」出现次数的 66%。");
    await pair.getByRole("button", { name: "合并", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("合并为「洛维安·格雷」");
    await expect(hint).toHaveCount(0);
    await expect(row("洛维安·格雷")).toContainText("200 次");

    await add("格雷");
    await add("洛维安");
    await expect(name("洛维安·格雷")).toHaveCount(0);
    // 展开过就一直展开。
    await pair.getByRole("button", { name: /^选择/ }).hover();
    await pair.getByRole("button", { name: "合并为「洛维安」" }).click();
    await expect(row("洛维安")).toContainText("200 次");

    await add("格雷");
    const arrow = pair.getByRole("button", { name: /^选择/ });
    await arrow.click();
    await page.getByRole("heading", { name: "角色" }).click();
    await expect(arrow).toHaveAttribute("aria-expanded", "false");
    await arrow.press("Enter");
    await pair.getByRole("button", { name: "自定义…" }).press("Enter");
    const input = pair.getByRole("textbox", { name: "合并后显示的名字" });
    await expect(input).toHaveValue("洛维安·格雷");
    await input.fill("沈砚秋");
    await expect(pair.getByRole("alert")).toHaveText("「沈砚秋」是名单里另一个人的名字。");
    await expect(pair.getByRole("button", { name: "合并", exact: true })).toBeDisabled();
    await input.fill("旅人先生");
    await input.press("Enter");
    await expect(row("旅人先生")).toContainText("200 次");
    // 刚才加上的「格雷」展开着，合并后还是；书里没有的名字也能点。
    await name("旅人先生").click();
    await expect(name("旅人先生")).toHaveAttribute("aria-expanded", "false");
    await name("旅人先生").click();
    await expect(row("旅人先生").getByText("首次出场")).toBeVisible();

    // 以后出现一个同名的人：两行都能打开。
    const url = `/api/admin/books/${id}/people`;
    const { people } = await (await page.request.get(url)).json();
    const [main] = Object.keys(people.labels);
    expect((await page.request.put(url, { data: { people: { ...people, labels: { [main!]: "沈砚秋" } }, base: people } })).ok()).toBe(true);
    await page.goto(`/books/${id}/people`);
    await expect(name("沈砚秋")).toHaveCount(2);
    const real = page.getByRole("listitem").filter({ has: name("沈砚秋"), hasText: "120 次" });
    await real.getByRole("button", { name: /^沈砚秋/ }).first().click();
    await expect(real.getByText("首次出场")).toBeVisible();
    await expect(page.getByText("首次出场", { exact: true })).toHaveCount(1);
    await hint.waitFor({ state: "detached" });
    // 分开后，自己起的名字也去掉。
    await add("格雷");
    await expect(name("沈砚秋")).toHaveCount(1);
    await hint.getByRole("button", { name: "1 个角色" }).click();
    await expect(row("洛维安")).toContainText("160 次");
    await pair.getByRole("button", { name: "不是" }).click();
    await expect(page.getByRole("status")).toHaveText("已记下「格雷」和「洛维安」不是同一个人，不再提示。");
    await page.reload();
    await expect(row("格雷")).toContainText("120 次");
    await expect(hint).toHaveCount(0);
    // 仍可手动合并。
    await more("格雷");
    await page.getByRole("menuitem", { name: "是同一个人，合并到…" }).press("ArrowRight");
    await page.getByRole("menuitem", { name: "洛维安", exact: true }).click();
    await expect(row("洛维安")).toContainText("200 次");
  });

  await test.step("another visit and removing a name do not download the text; finding names again keeps the owner's edits (#440)", async () => {
    let downloads = 0;
    const count = (request: import("@playwright/test").Request) => void (request.url().endsWith("/text") && downloads++);
    const saved = async () => (await (await page.request.get(`/api/admin/books/${id}/people`)).json()) as { people: { merged: object; removed: string[] }; counts: { rows: object; joined?: { names: string[] } } };
    await expect.poll(async () => Object.keys((await saved()).counts.rows)).toContain("沈砚秋");
    await expect.poll(async () => (await saved()).counts.joined?.names).toContain("沈砚秋");
    page.on("request", count);
    await page.reload();
    await expect(row("洛维安")).toContainText("200 次");
    await more("沈砚秋");
    await page.getByRole("menuitem", { name: "移除" }).click();
    await expect(name("沈砚秋")).toHaveCount(0);
    expect(downloads).toBe(0);
    await page.getByRole("button", { name: "重新识别" }).click();
    await expect(page.getByRole("status")).toHaveText("已重新识别。你加的、移除的和合并的名字没有变。");
    expect(downloads).toBe(1);
    await expect(name("沈砚秋")).toHaveCount(0);
    await expect(row("洛维安")).toContainText("200 次");
    page.off("request", count);
    // 换版本后重数一次。
    const next = crypto.randomUUID();
    await page.request.put(`/api/admin/books/${id}/versions/${next}/text`, { data: Buffer.from(bodies.join("")) });
    const half = chapters.map((c, i) => (i < 50 ? c : { ...c, byteLength: 0 }));
    expect((await page.request.post(`/api/admin/books/${id}/versions`, { data: { versionId: next, options, chapters: half } })).ok()).toBe(true);
    await page.reload();
    await expect(row("洛维安")).toContainText("140 次");
    await page.getByRole("button", { name: "加名字" }).click();
    await page.getByRole("textbox", { name: "名字或别的词" }).fill("沈砚秋");
    await page.getByRole("button", { name: "加上" }).click();
    await expect(row("沈砚秋")).toContainText("100 次");
  });

  await test.step("a book being read counts only the chapters read so far", async () => {
    const created = await (await page.request.post("/api/admin/tokens", { data: { name: "角色测试" } })).json();
    await page.request.post(`/api/source/books/${id}/progress`, { headers: JSON.parse(created.bookSource.header), data: { order: 9, title: "第10章 标题" } });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/books/${id}/people`);
    await expect(row("沈砚秋")).toContainText("20 次");
    await expect(name("洛维安")).toHaveCount(0);
    await expect(page.getByText("只统计到你读到的第 10 章", { exact: false })).toBeVisible();
    // 名单里有、但还没读到的人，也不透露。
    await page.getByRole("button", { name: "加名字" }).click();
    await page.getByRole("textbox", { name: "名字或别的词" }).fill("洛维安");
    await page.getByRole("button", { name: "加上" }).click();
    await expect(page.getByRole("status")).toHaveText("读到的部分里没有「洛维安」，出现后会列出。");
    await page.getByRole("button", { name: "显示全书" }).click();
    await name("洛维安").click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    // 手机上直接打开正文，不停在章节列表。
    await row("洛维安").getByRole("link", { name: "第21章 标题" }).first().click();
    await expect(page.locator("article mark[data-highlight]")).toBeInViewport();
    await page.request.delete(`/api/admin/tokens/${created.token.id}`);
  });

  await test.step("with AI, only words classified as people are listed; a failure can be retried", async () => {
    await page.request.put(`/api/admin/books/${id}/reading`, { data: { status: "unread" } });
    await page.route(`**/api/admin/books/${id}/people`, (route) => (route.request().method() === "GET" ? route.fulfill({ json: { people: null } }) : route.fulfill({ json: { people: route.request().postDataJSON().people } })));
    await page.route("**/api/admin/settings/ai", (route) =>
      route.fulfill({ json: { configured: true, enabled: true, mode: null, gateway: true, metadata: false, lines: { service: "vercel", model: "m", batchSize: 128 } } }),
    );
    const asked: string[][] = [];
    await page.route("**/api/admin/ai/names", (route) => {
      const words = (route.request().postDataJSON() as { candidates: { word: string }[] }).candidates.map((c) => c.word);
      if ([1, 3].includes(asked.push(words))) return route.fulfill({ status: 502, json: { error: "ai_unavailable", kind: "busy" } });
      const kinds = { 沈砚秋: "person", 洛维安: "place", 林晚: "person" };
      return route.fulfill({ json: { kinds: Object.fromEntries(Object.entries(kinds).filter(([w]) => words.includes(w))) } });
    });
    await page.goto(`/books/${id}/people`);
    await expect(page.getByText("发给 Vercel AI Gateway", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "识别角色" }).click();
    await expect(page.getByRole("alert")).toHaveText("没有识别成功：AI 服务繁忙或限流。");
    // 补问失败时也不存下半份名单。
    await page.getByRole("button", { name: "重试" }).click();
    await expect.poll(() => asked.length).toBe(3);
    await expect(page.getByRole("alert")).toHaveText("没有识别成功：AI 服务繁忙或限流。");
    await expect(name("沈砚秋")).toHaveCount(0);
    await page.getByRole("button", { name: "重试" }).click();
    await expect(name("沈砚秋")).toBeVisible();
    await expect(name("洛维安")).toHaveCount(0);
    // 只出现三次的配角是认出主要角色后补问的（#457）。
    await expect(row("林晚")).toContainText("3 次");
    expect(asked).toHaveLength(5);
    expect(asked[3]).not.toContain("林晚");
    expect(asked[4]).toContain("林晚");
  });

  await page.request.delete(`/api/admin/books/${id}`);
});

test("the relation graph shows who shares paragraphs, selects a character and highlights a pair (#449)", async ({ page }) => {
  await login(page);
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  // 沈砚秋和谁都同段；洛维安与顾南枝、陆青崖与白鹿各自常在一起。白鹿从第 11 章起才出现。
  const bodies = Array.from({ length: 20 }, (_, i) =>
    ["　　沈砚秋推开门，洛维安跟在后面。", "　　沈砚秋没说话。", "　　沈砚秋收起伞。", "　　洛维安看着顾南枝。", "　　洛维安和顾南枝走远了。", "　　沈砚秋等着陆青崖。", ...(i >= 10 ? ["　　陆青崖找到白鹿。", "　　白鹿和陆青崖都笑了。", "　　沈砚秋与白鹿告别。"] : [])].join("\n"),
  );
  const [id, versionId] = [crypto.randomUUID(), crypto.randomUUID()];
  await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from("原稿") });
  await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from(bodies.join("")) });
  let byteOffset = 0;
  const chapters = bodies.map((body, order) => {
    const byteLength = Buffer.byteLength(body);
    byteOffset += byteLength;
    return { order, title: `第${order + 1}章 标题`, number: order + 1, byteOffset: byteOffset - byteLength, byteLength };
  });
  expect((await page.request.post("/api/admin/books", { data: { id, versionId, title: "关系测试", originalName: "a.txt", options, chapters } })).status()).toBe(201);
  const people = { words: Object.fromEntries(["沈砚秋", "洛维安", "顾南枝", "陆青崖", "白鹿"].map((n) => [n, "person"])), added: [], removed: [], merged: {} };
  expect((await page.request.put(`/api/admin/books/${id}/people`, { data: { people, base: null } })).ok()).toBe(true);

  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let downloads = 0;
  page.on("request", (r) => void (r.url().endsWith("/text") && downloads++));
  const graph = page.getByRole("group", { name: "角色关系图" });
  const dot = (n: string) => graph.getByRole("button", { name: n, exact: true });
  const list = page.getByRole("region", { name: "关系列表" });
  const pair = (n: string) => list.getByRole("button", { name: n });
  const hot = graph.locator("path[data-hot]");
  const lit = graph.locator("button[data-lit]");

  await page.goto(`/books/${id}/people`);
  await page.getByRole("button", { name: "关系", exact: true }).click();
  await expect(graph.getByRole("button")).toHaveCount(5);
  await expect(list).toContainText("5 对");
  await expect(list.getByRole("listitem").first()).toContainText("洛维安 和 顾南枝");

  await test.step("selecting characters switches the list; clicking again or 看全部 clears it", async () => {
    await dot("洛维安").click();
    await expect(list.getByRole("heading")).toContainText("和「洛维安」一起出现");
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await dot("陆青崖").click();
    await expect(dot("陆青崖")).toHaveAttribute("aria-pressed", "true");
    await expect(list.getByRole("heading")).toContainText("和「陆青崖」一起出现");
    await page.mouse.move(0, 0);
    // 顾南枝和陆青崖从不同段。
    await expect(lit).toHaveText(["沈砚秋", "陆青崖", "白鹿"]);
    await dot("陆青崖").press("Enter");
    await expect(list).toContainText("5 对");
    await dot("洛维安").click();
    await list.getByRole("button", { name: "看全部" }).press("Enter");
    await expect(list).toContainText("5 对");
    await expect(list.getByRole("heading")).toBeFocused();
  });

  await test.step("pointing at, focusing or opening a row highlights only that pair", async () => {
    await page.mouse.move(0, 0);
    await expect(hot).toHaveCount(0);
    await pair("陆青崖 和 白鹿").hover();
    await expect(hot).toHaveCount(1);
    await expect(lit).toHaveCount(2);
    await page.mouse.move(0, 0);
    await expect(hot).toHaveCount(0);
    await pair("洛维安 和 顾南枝").focus();
    await page.keyboard.press("Tab");
    await expect(hot).toHaveCount(1);
    await pair("陆青崖 和 白鹿").click();
    await page.mouse.move(0, 0);
    await expect(pair("陆青崖 和 白鹿")).toHaveAttribute("aria-expanded", "true");
    await expect(hot).toHaveCount(1);
    await expect(lit).toHaveCount(2);
  });

  await test.step("a chapter link marks a name; going back restores the view, the character and the pair", async () => {
    await dot("白鹿").click();
    await pair("陆青崖").click();
    await list.getByRole("link", { name: "第11章 标题" }).first().click();
    await expect(page.locator("article mark[data-highlight]")).toBeInViewport();
    await page.goBack();
    await expect(dot("白鹿")).toHaveAttribute("aria-pressed", "true");
    await expect(pair("陆青崖")).toHaveAttribute("aria-expanded", "true");
  });

  await test.step("hiding the character that appears most", async () => {
    await page.getByRole("checkbox", { name: "不看「沈砚秋」" }).click();
    await expect(graph.getByRole("button")).toHaveCount(4);
    await expect(list).toContainText("2 对");
  });

  await test.step("another visit does not download the text", async () => {
    await expect.poll(async () => (await (await page.request.get(`/api/admin/books/${id}/people`)).json()).counts?.near?.people).toHaveLength(5);
    downloads = 0;
    await page.goto(`/books/${id}/people?view=relations`);
    await expect(list).toContainText("5 对");
    expect(downloads).toBe(0);
  });

  await test.step("a book being read shows only relations from the chapters read, on a phone too", async () => {
    const created = await (await page.request.post("/api/admin/tokens", { data: { name: "关系测试" } })).json();
    await page.request.post(`/api/source/books/${id}/progress`, { headers: JSON.parse(created.bookSource.header), data: { order: 9, title: "第10章 标题" } });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(list).toContainText("3 对");
    await expect(page.getByText("白鹿")).toHaveCount(0);
    await dot("洛维安").click();
    await expect(list.getByRole("listitem")).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await page.getByRole("button", { name: "显示全书" }).click();
    await expect(dot("白鹿")).toBeVisible();
    // 地址里两人的先后和现在的排名不同，也认得出。
    await page.goto(`/books/${id}/people?view=relations&whole=true&pair=${encodeURIComponent("白鹿\n陆青崖")}`);
    await expect(pair("陆青崖 和 白鹿")).toHaveAttribute("aria-expanded", "true");
    // 只读了一章：没有常同段的两人，显示说明而不是出错，切到全书再画图。
    await page.request.put(`/api/admin/books/${id}/reading`, { data: { status: "unread" } });
    await page.request.post(`/api/source/books/${id}/progress`, { headers: JSON.parse(created.bookSource.header), data: { order: 0, title: "第1章 标题" } });
    await page.goto(`/books/${id}/people?view=relations`);
    await expect(page.getByText("还没有两个角色常在同一段里出现。")).toBeVisible();
    await page.getByRole("button", { name: "显示全书" }).click();
    await expect(dot("白鹿")).toBeVisible();
    await page.request.delete(`/api/admin/tokens/${created.token.id}`);
  });

  expect(errors).toEqual([]);
  await page.request.delete(`/api/admin/books/${id}`);
});

test("a token with the edit permission opens the edit page from a client without the password (#424)", async ({ page, browser, baseURL }) => {
  await login(page);
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  const id = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const text = "第一章 开端\n\n他推开门。\n\n第二章 继续\n\n她在看书。\n";
  await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from(text) });
  await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from("他推开门。她在看书。") });
  const chapters = ["第一章 开端", "第二章 继续"].map((title, order) => ({ order, title, number: order + 1, byteOffset: order * 15, byteLength: 15 }));
  expect((await page.request.post("/api/admin/books", { data: { id, versionId, title: "权限测试", originalName: "a.txt", options, chapters } })).status()).toBe(201);

  await page.goto("/tokens");
  await page.getByLabel("名称").fill("权限令牌");
  await expect(page.getByRole("checkbox", { name: "查看" })).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: "记录阅读进度" })).toBeChecked();
  await page.getByRole("button", { name: "创建", exact: true }).click();
  const card = page.getByRole("listitem").filter({ hasText: "权限令牌" });
  const permissions = card.getByRole("list", { name: "权限" });
  await expect(permissions).toHaveText("查看记录阅读进度");
  const importUrl = await card.locator("input[readonly]").inputValue();
  await card.getByRole("button", { name: "权限", exact: true }).click();
  await expect(card.getByText("不要分享。")).toHaveCount(0);
  await card.getByRole("checkbox", { name: "编辑正文" }).click();
  await expect(card.getByText("拿到这个书源或章节网页链接的人也能修改你的书，不要分享。")).toBeVisible();
  await card.getByRole("button", { name: "保存权限" }).click();
  await expect(permissions).toHaveText("查看记录阅读进度编辑正文");

  // 轻悦时光：凭证写在章节地址里，用没有登录过的浏览器打开。
  const key = /"editKey":"([^"]+)"/.exec(await (await page.request.get(`${importUrl}/qysg.html`)).text())![1];
  const context = await browser.newContext({ baseURL });
  const client = await context.newPage();
  await client.goto(`/api/source/books/${id}/chapters/1?k=${key}`);
  await expect(client).toHaveURL(new RegExp(`/books/${id}/reprocess\\?edit=true&chapter=1$`));
  await expect(client.getByRole("button", { name: "退出编辑" }).filter({ visible: true })).toBeVisible();
  await expect(client.getByRole("link", { name: "书库" })).toHaveCount(0);
  await expect(client.getByRole("button", { name: "退出登录" })).toHaveCount(0);
  await client.getByRole("button", { name: "保存为新版本" }).filter({ visible: true }).click();
  await expect(client.getByRole("heading", { name: "权限测试" })).toBeVisible();
  await expect(client.getByRole("link", { name: "编辑", exact: true })).toBeVisible();
  for (const name of ["编辑信息", "刮削", "下载", "回退版本", "删除这本书", "标为读完"]) await expect(client.getByRole("button", { name, exact: true })).toHaveCount(0);
  await client.goto("/settings");
  await expect(client).toHaveURL(/\/login\?to=/);

  // 去掉权限后，已经打开的会话立即失效。
  await card.getByRole("button", { name: "权限", exact: true }).click();
  await card.getByRole("checkbox", { name: "编辑正文" }).click();
  await card.getByRole("button", { name: "保存权限" }).click();
  await expect(permissions).toHaveText("查看记录阅读进度");
  await client.goto(`/books/${id}`);
  await expect(client).toHaveURL(/\/login\?to=/);

  await context.close();
  await page.request.delete(`/api/admin/books/${id}`);
});

test("a position from a client lands on that paragraph and marks it for a moment (#436)", async ({ page, browser, baseURL }) => {
  await login(page);
  // 从界面导入：位置只在正文长度和保存的版本相同时有效。
  await page.goto("/import");
  const line = (c: number, i: number) => `这是第${c}章的第${i}段，灯还亮着。`;
  const text = [1, 2, 3].map((c) => [`第${c}章 标题${c}`, ...Array.from({ length: 40 }, (_, i) => `　　${line(c, i + 1)}`)].join("\n")).join("\n");
  await page.locator("#file").setInputFiles({ name: "落点测试.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await page.getByRole("button", { name: "导入这本书" }).filter({ visible: true }).click({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/books\/[\w-]{36}/);
  const id = /books\/([\w-]{36})/.exec(page.url())![1]!;
  const { chapters } = (await (await page.request.get(`/api/admin/books/${id}`)).json()) as { chapters: { title: string }[] };
  const order = chapters.findIndex((c) => c.title === "第2章 标题2");
  const title = chapters[order]!.title;
  const chars = title.length + 1 + Array.from({ length: 24 }, (_, i) => line(2, i + 1).length + 3).reduce((a, b) => a + b);
  const url = (at: string) => `/books/${id}/reprocess?edit=true&chapter=${order}&at=${encodeURIComponent(at)}`;

  const state = await page.context().storageState();
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 780 }]) {
    const context = await browser.newContext({ baseURL, viewport, storageState: state });
    const client = await context.newPage();
    const landed = client.locator("[data-landed]");
    const heading = client.getByRole("heading", { name: title });
    await client.goto(url(`c${chars}-${title}`));
    await expect(landed).toHaveText(line(2, 25));
    await expect(landed).toBeInViewport();
    await expect(landed).toBeFocused();
    await expect(heading).not.toBeInViewport();
    // 离开这一段后不再标出。
    await client.keyboard.press("Tab");
    await expect(landed).toHaveCount(0);
    // 点开这一段再搜索同一章：跳到命中处，不回到这一段。
    await client.goto(url(`c${chars}-${title}`));
    await landed.click();
    await expect(landed).toHaveCount(0);
    const search = client.getByRole("searchbox", { name: "搜索章节标题和正文" });
    await search.fill("第2章的第40段");
    await search.press("Enter");
    await client.getByRole("button", { name: /第2章的第40段/ }).filter({ visible: true }).first().click();
    await expect(client.locator("[data-highlight]").first()).toBeInViewport();
    // 对不上时停在本章开头。
    await client.goto(url(`c${chars}-别的章`));
    await expect(heading).toBeInViewport();
    await expect(landed).toHaveCount(0);
    // 轻悦时光：40 段中读完 30 段，一页 5 段。
    await client.goto(url(`r0.75_0.125-${title}`));
    await expect(landed).toHaveText(line(2, 26));
    await context.close();
  }
  await page.request.delete(`/api/admin/books/${id}`);
});

test("opening a chapter from a client lands on its text, also after login, and saving says how to refresh (#425)", async ({ page, browser, baseURL }) => {
  await login(page);
  const { options } = await (await page.request.get("/api/admin/settings/process-options")).json();
  const id = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const lines = Array.from({ length: 30 }, (_, i) => `　　这是第${i + 1}段，灯还亮着。`);
  const text = Array.from({ length: 12 }, (_, i) => [`第${i + 1}章 标题${i + 1}`, ...lines].join("\n\n")).join("\n\n");
  await page.request.put(`/api/admin/books/${id}/original`, { data: Buffer.from(text) });
  await page.request.put(`/api/admin/books/${id}/versions/${versionId}/text`, { data: Buffer.from("字".repeat(12)) });
  const chapters = Array.from({ length: 12 }, (_, order) => ({ order, title: `第${order + 1}章 标题${order + 1}`, number: order + 1, byteOffset: order * 3, byteLength: 3 }));
  expect((await page.request.post("/api/admin/books", { data: { id, versionId, title: "跳转测试", originalName: "a.txt", options, chapters } })).status()).toBe(201);

  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  const client = await context.newPage();
  client.setDefaultTimeout(15_000);
  await client.goto(`/api/source/books/${id}/chapters/7`);
  await expect(client).toHaveURL(/\/login\?to=/);
  await client.locator("#password").fill(OWNER_PASSWORD);
  await client.getByRole("button", { name: "登录" }).click();
  await expect(client).toHaveURL(new RegExp(`/books/${id}/reprocess\\?edit=true&chapter=7$`));

  // 手机上直接是第八章的正文，标题在吸顶编辑栏下方。
  const heading = client.getByRole("heading", { name: "第8章 标题8" });
  await expect(heading).toBeInViewport();
  const bar = client.locator("[data-edit-toggle]").filter({ visible: true });
  await expect.poll(async () => (await heading.boundingBox())!.y - ((await bar.boundingBox())!.y + (await bar.boundingBox())!.height)).toBeGreaterThan(0);
  const save = client.getByRole("button", { name: "保存为新版本" }).filter({ visible: true });

  await test.step("a text change asks to refresh the chapter", async () => {
    await client.locator("[data-line]").nth(1).tap();
    await client.locator("textarea:visible").fill("灯灭了。");
    await heading.tap();
    await expect(client.getByLabel("编辑状态").filter({ visible: true })).toContainText("可撤销");
    await save.tap();
    await expect(client.getByText("已保存。回到阅读 App 刷新本章，就能看到修改。")).toBeVisible();
  });

  await test.step("a changed table of contents asks to update it first", async () => {
    await client.goto(`/books/${id}/reprocess?edit=true&chapter=7`);
    await expect(heading).toBeInViewport();
    // 不含序号的一段：设成章节后没有序号异常，可以保存。
    await client.locator("[data-line]").nth(1).tap();
    await client.getByRole("button", { name: "设为章节" }).filter({ visible: true }).tap();
    await expect(client.getByText("新版本 13 章")).toBeVisible();
    await save.tap();
    await expect(client.getByText("已保存，目录有变化。回到阅读 App 先更新目录，再刷新本章。")).toBeVisible();
    await client.reload();
    await expect(client.getByRole("heading", { name: "跳转测试" })).toBeVisible();
    await expect(client.getByText("目录有变化")).toHaveCount(0);
  });

  // 旧目录里的章节已经不存在：照常打开编辑页；站外地址不会被当成登录后的去处。
  for (const chapter of ["99", "-1", "x"]) {
    await client.goto(`/books/${id}/reprocess?edit=true&chapter=${chapter}`);
    await expect(client.getByRole("button", { name: "第1章 标题1", exact: true })).toBeVisible();
  }
  await test.step("on a wide screen the list scrolls to the chapter too", async () => {
    await page.setViewportSize({ width: 1280, height: 480 });
    await page.goto(`/books/${id}/reprocess?edit=true&chapter=12`);
    await expect(page.getByRole("heading", { name: "第12章 标题12" })).toBeInViewport();
    await expect(page.locator('[data-order="12"]')).toBeInViewport();
    await expect(page.locator('[data-order="0"]')).not.toBeInViewport();
  });
  await client.getByRole("button", { name: "退出登录" }).tap();
  await expect(client).toHaveURL(/\/login$/);
  await client.goto("/login?to=//example.com");
  await client.locator("#password").fill(OWNER_PASSWORD);
  await client.getByRole("button", { name: "登录" }).tap();
  await expect(client).toHaveURL(`${baseURL}/`);

  await context.close();
  await page.request.delete(`/api/admin/books/${id}`);
});
