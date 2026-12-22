import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "./auth";
import { createTestApp, PASSWORD } from "./test-app";

describe("登录 cookie", () => {
  it.each([
    ["直接用 HTTPS 访问", "https://novarium.example", {}, true],
    ["HTTPS 反向代理", "http://novarium.example", { "x-forwarded-proto": "https" }, true],
    ["多层代理取最外层", "http://novarium.example", { "x-forwarded-proto": "https, http" }, true],
    ["局域网 HTTP", "http://192.0.2.1:8080", {}, false],
    ["HTTP 反向代理", "http://novarium.example", { "x-forwarded-proto": "http" }, false],
  ])("%s", async (_, origin, headers: Record<string, string>, secure) => {
    const app = createTestApp();
    const res = await app.fetchApi(`${origin}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain("HttpOnly");
    expect(/;\s*Secure/i.test(cookie)).toBe(secure);
  });
});
