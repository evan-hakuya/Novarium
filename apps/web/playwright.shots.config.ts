import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

// 截图另用一份配置（docs/agents/critique.md）：沿用 e2e 的测试服务器，只跑 e2e/shots，`pnpm e2e` 不会跑到它。
export default defineConfig({ ...base, testMatch: "shots/*.shots.ts" });
