import { expect, test } from "@playwright/test";
import { OWNER_PASSWORD } from "../env.ts";

// /impeccable critique 用的截图（docs/agents/critique.md）：宽屏浅色、宽屏深色、手机 390 三种上下文，
// 依次拍编辑、搜索结果、选中一处、失效说明、失效时编辑、修改记录。只由 playwright.shots.config.ts 运行，不在 e2e 里跑。
const OUT = process.env.SHOTS_DIR ?? "/tmp/novarium-tickets/shots";

const login = async (page: import("@playwright/test").Page) => {
  await page.goto("/login");
  await expect(page.getByRole("img", { name: "Novarium 归藏" })).toBeVisible();
  await page.locator("#password").fill(OWNER_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).not.toHaveURL(/\/login/);
};

test("critique screenshots", async ({ browser }) => {
  for (const [name, vp, touch, scheme] of [["desk", { width: 1280, height: 800 }, false, "light"], ["dark", { width: 1280, height: 800 }, false, "dark"], ["phone", { width: 390, height: 844 }, true, "light"]] as const) {
    const context = await browser.newContext({ viewport: vp, hasTouch: touch, isMobile: touch, colorScheme: scheme });
    const page = await context.newPage();
    const shot = (n: string) => page.screenshot({ path: `${OUT}/${name}-${n}.png` });
    await login(page);
    await page.goto("/import");
    const text = ["第一章 开端", "　　他推开门走了进去。", "　　他说，", "　　好的。", "第二章 继续", "　　她在窗边看书。", "　　他也来了。"].join("\n");
    await page.locator("#file").setInputFiles({ name: "截图.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
    const bar = page.getByRole("navigation", { name: "导入步骤" });
    if (touch) {
      await expect(bar).toContainText("2 / 4", { timeout: 60_000 });
      await bar.getByRole("button", { name: "下一步", exact: true }).click();
    } else await expect(page.getByText("2 章 · 整理后")).toBeVisible({ timeout: 60_000 });
    const toggle = page.locator("[data-edit-toggle]").filter({ visible: true });
    await toggle.click();
    const article = page.locator("article[data-chapter-scroll]");
    if (touch) await page.locator("ol").getByRole("button", { name: /^第一章/ }).click();
    await article.getByRole("button", { name: /他说，好的/ }).click();
    await article.getByRole("textbox", { name: "修改这一段" }).fill("他答应了。");
    await article.getByRole("textbox", { name: "修改这一段" }).press("Enter");
    await page.waitForTimeout(3000);
    await shot("1-edited");
    await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).fill("他");
    await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).press("Enter");
    await page.getByRole("textbox", { name: "替换为" }).fill("她");
    await page.waitForTimeout(300);
    await shot("2-results");
    await page.getByRole("button", { name: "收起搜索结果" }).click();
    await page.getByRole("button", { name: "下一处" }).filter({ visible: true }).first().click();
    await page.waitForTimeout(500);
    await shot("3-hit");
    await page.getByRole("searchbox", { name: "搜索章节标题和正文" }).fill("");
    await toggle.click();
    if (touch) {
      await bar.getByRole("button", { name: "上一步", exact: true }).isVisible();
    }
    await page.getByText("整理选项", { exact: true }).filter({ visible: true }).click();
    await page.getByRole("checkbox", { name: "智能分段" }).click();
    await page.waitForTimeout(2500);
    await shot("4-stale-panel");
    await page.getByRole("button", { name: "编辑", exact: true }).filter({ visible: true }).click();
    await page.waitForTimeout(800);
    await shot("5-stale-editing");
    await page.getByRole("button", { name: /修改记录/ }).filter({ visible: true }).click();
    await page.waitForTimeout(400);
    await shot("6-history");
    await context.close();
  }
});
