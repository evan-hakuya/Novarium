import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { AiError, type GatewayClient } from "./ai";
import { parsePeople } from "./people";
import { addBook, createTestApp, ownerCookieHeader } from "./test-app";

const ID = "11111111-1111-4111-8111-111111111111";
const PEOPLE = { words: { 甲: "person", 长安: "place" }, added: ["乙"], removed: ["丙"], merged: { 阿甲: "甲" } };
type App = ReturnType<typeof createTestApp>;

let cookie: string;
beforeEach(async () => {
  cookie = await ownerCookieHeader();
});
const send = (app: App, method: string, path: string, body?: unknown) =>
  app.fetchApi(`/api/admin${path}`, { method, headers: { cookie, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

describe("角色名单", () => {
  it("没有识别过时为 null；保存后读回，再存整体替换", async () => {
    const app = createTestApp();
    await addBook(app.deps, ID, "长路", "", [["第一章", "正文"]]);
    expect(await (await send(app, "GET", `/books/${ID}/people`)).json()).toEqual({ people: null, counts: null });
    const put = async (people: unknown, base: unknown) => (await send(app, "PUT", `/books/${ID}/people`, { people, base })).status;
    expect(await put(PEOPLE, null)).toBe(200);
    const next = { ...PEOPLE, added: [], apart: [["甲", "乙"]] };
    expect(await put(next, PEOPLE)).toBe(200);
    // 别的页面还拿着旧名单，或还停在「识别角色」：不覆盖。
    expect(await put(PEOPLE, PEOPLE)).toBe(409);
    expect(await put(PEOPLE, null)).toBe(409);
    expect(await (await send(app, "GET", `/books/${ID}/people`)).json()).toEqual({ people: next, counts: null });
  });

  it("书不存在返回 404，内容无效返回 400", async () => {
    const app = createTestApp();
    expect((await send(app, "GET", `/books/${ID}/people`)).status).toBe(404);
    expect((await send(app, "PUT", `/books/${ID}/people`, { people: PEOPLE, base: null })).status).toBe(404);
    expect((await send(app, "PUT", `/books/${ID}/people`, { people: { words: {} }, base: null })).status).toBe(400);
    expect((await send(app, "PUT", `/books/${ID}/people`, { people: PEOPLE })).status).toBe(400);
  });

  it("主名不能又是别名，分类与长度要有效", () => {
    expect(parsePeople(PEOPLE)).toEqual(PEOPLE);
    expect(parsePeople({ ...PEOPLE, merged: { 甲: "乙", 乙: "丁" } })).toBeNull();
    expect(parsePeople({ ...PEOPLE, words: { 甲: "robot" } })).toBeNull();
    expect(parsePeople({ ...PEOPLE, words: { 甲: "toString" } })).toBeNull();
    expect(parsePeople({ ...PEOPLE, added: ["长".repeat(31)] })).toBeNull();
    expect(parsePeople({ ...PEOPLE, removed: [" "] })).toBeNull();
    expect(parsePeople(null)).toBeNull();
    // 旧名单没有 apart，不能补上：保存时按 JSON 比较。
    expect(parsePeople(PEOPLE)).not.toHaveProperty("apart");
    expect(parsePeople({ ...PEOPLE, apart: [["甲", "乙"]] })).toEqual({ ...PEOPLE, apart: [["甲", "乙"]] });
    expect(parsePeople(PEOPLE)).not.toHaveProperty("labels");
    expect(parsePeople({ ...PEOPLE, labels: { 甲: "先生" } })).toEqual({ ...PEOPLE, labels: { 甲: "先生" } });
    for (const labels of [null, ["甲"], { 甲: "" }, { 甲: 1 }]) expect(parsePeople({ ...PEOPLE, labels })).toBeNull();
    for (const apart of [null, ["甲"], [["甲"]], [["甲", ""]]]) expect(parsePeople({ ...PEOPLE, apart })).toBeNull();
  });

  it("次数存下后读回，再存就覆盖；无效与过大的不收", async () => {
    const app = createTestApp();
    let counts = { versionId: ID, rows: { "甲\n阿甲": [0, 2, 5, 1], 乙: [] } };
    const put = async (body: unknown) => (await send(app, "PUT", `/books/${ID}/people/counts`, body)).status;
    expect(await put(counts)).toBe(404);
    await addBook(app.deps, ID, "长路", "", [["第一章", "正文"]]);
    // 不是当前版本的不收。
    expect(await put(counts)).toBe(409);
    const { version } = (await (await send(app, "GET", `/books/${ID}`)).json()) as { version: { id: string } };
    counts = { ...counts, versionId: version.id };
    expect(await put({ ...counts, rows: {} })).toBe(200);
    expect(await put(counts)).toBe(200);
    expect(await (await send(app, "GET", `/books/${ID}/people`)).json()).toEqual({ people: null, counts });
    const joined = { names: ["甲", "乙"], forms: { "甲·乙": [0, 3] } };
    expect(await put({ ...counts, joined })).toBe(200);
    expect(await (await send(app, "GET", `/books/${ID}/people`)).json()).toEqual({ people: null, counts: { ...counts, joined } });
    for (const bad of [null, { names: ["甲"] }, { names: [1], forms: {} }, { names: [], forms: { 甲: [1] } }]) expect(await put({ ...counts, joined: bad })).toBe(400);
    const ranks = { 沈九爷: [0, 3], 沈九: [] };
    expect(await put({ ...counts, joined, ranks })).toBe(200);
    expect(await (await send(app, "GET", `/books/${ID}/people`)).json()).toEqual({ people: null, counts: { ...counts, joined, ranks } });
    for (const bad of [null, [], { 沈九爷: [1] }]) expect(await put({ ...counts, ranks: bad })).toBe(400);
    const near = { people: ["甲\n阿甲", "乙"], rows: { "0": [0, 3], "0 1": [0, 3] } };
    expect(await put({ ...counts, joined, near })).toBe(200);
    expect(await (await send(app, "GET", `/books/${ID}/people`)).json()).toEqual({ people: null, counts: { ...counts, joined, near } });
    for (const bad of [null, { people: ["甲"] }, { people: [1], rows: {} }, { people: [], rows: { "0": [1] } }]) expect(await put({ ...counts, near: bad })).toBe(400);
    const found = [{ a: "乙", b: "甲", quote: "乙就是甲", order: 3, full: true }, { a: "夜莺", b: "甲", quote: "“夜莺”甲", order: 0, row: [0, 2] }];
    expect(await put({ ...counts, joined, found })).toBe(200);
    expect(await (await send(app, "GET", `/books/${ID}/people`)).json()).toEqual({ people: null, counts: { ...counts, joined, found } });
    for (const bad of [null, {}, [null], [{ ...found[0], a: 1 }], [{ ...found[0], order: -1 }], [{ ...found[1], row: [1] }], [{ ...found[0], full: 1 }]]) expect(await put({ ...counts, found: bad })).toBe(400);
    const mixed = [{ word: "丙", options: [{ name: "甲", quote: "丙和甲", order: 0 }] }];
    expect(await put({ ...counts, joined, mixed })).toBe(200);
    expect(await (await send(app, "GET", `/books/${ID}/people`)).json()).toEqual({ people: null, counts: { ...counts, joined, mixed } });
    for (const bad of [null, [null], [{ word: 1, options: [] }], [{ word: "丙" }], [{ word: "丙", options: [{ name: "甲", quote: "例", order: -1 }] }]]) expect(await put({ ...counts, mixed: bad })).toBe(400);
    for (const bad of [null, { versionId: "x", rows: {} }, { versionId: ID, rows: [] }, { versionId: ID, rows: { 甲: [1] } }, { versionId: ID, rows: { 甲: [0, -1] } }]) expect(await put(bad)).toBe(400);
    expect(await put({ versionId: ID, rows: { 甲: Array(800_000).fill(1) } })).toBe(413);
    app.deps.db.run(sql`drop table book_people_counts`);
    expect(await (await send(app, "GET", `/books/${ID}/people`)).json()).toEqual({ people: null, counts: null });
  });

  it("迁移之前按没有识别过处理，保存时提示正在升级", async () => {
    const app = createTestApp();
    await addBook(app.deps, ID, "长路", "", [["第一章", "正文"]]);
    app.deps.db.run(sql`drop table book_people`);
    expect(await (await send(app, "GET", `/books/${ID}/people`)).json()).toEqual({ people: null, counts: null });
    expect(await (await send(app, "GET", `/books/${ID}?log=1`)).json()).toMatchObject({ people: null });
    expect(await (await send(app, "PUT", `/books/${ID}/people`, { people: PEOPLE, base: null })).json()).toEqual({ error: "upgrading" });
  });
});

const withGateway = async (run: (input: Record<string, unknown>) => unknown) => {
  const app = createTestApp({ gateway: { run: async (_model, input) => run(input) as never } satisfies GatewayClient });
  await send(app, "PUT", "/settings/ai", { enabled: true });
  return app;
};

describe("判断别称", () => {
  const pair = (a: string, b = "甲") => ({ a, b, quotes: [`${a}就是${b}`] });

  it("只返回有把握是同一个人的", async () => {
    let instructions = "";
    const app = await withGateway((input) => {
      instructions = (input.questions as Record<string, { instructions: string }>).Q0!.instructions;
      return { answers: { Q0: { choice: "same", confidence: 0.9 }, Q1: { choice: "same", confidence: 0.89 }, Q2: { choice: "different", confidence: 1 }, Q3: { choice: "same" }, Q5: { choice: "same", confidence: 1 } } };
    });
    const res = await send(app, "POST", "/ai/aliases", { pairs: ["乙", "丙", "丁", "戊", "己", "庚"].map((a) => pair(a)) });
    expect(await res.json()).toEqual({ same: [0, 5] });
    expect(instructions).toBe("「乙」和「甲」是同一个人吗？例句1：乙就是甲");
  });

  it("都不是时返回空的；一题都没答上算失败", async () => {
    const none = await withGateway(() => ({ answers: { Q0: { choice: "different", confidence: 1 } } }));
    expect(await (await send(none, "POST", "/ai/aliases", { pairs: [pair("乙")] })).json()).toEqual({ same: [] });
    const failed = await withGateway(() => ({ answers: {} }));
    expect((await send(failed, "POST", "/ai/aliases", { pairs: [pair("乙")] })).status).toBe(502);
  });

  it("拒绝空的、超过一批的与过长的请求；没配置、没开启与失败时返回原因", async () => {
    const app = await withGateway(() => {
      throw new AiError("busy", "rate limit", 12);
    });
    const bad = [undefined, [], [null], Array.from({ length: 129 }, () => pair("乙")), [pair("长".repeat(31))], [{ ...pair("乙"), quotes: [] }], [{ ...pair("乙"), quotes: Array(5).fill("例") }], [{ ...pair("乙"), quotes: ["长".repeat(121)] }]];
    for (const pairs of bad) expect((await send(app, "POST", "/ai/aliases", { pairs })).status).toBe(400);
    expect(await (await send(app, "POST", "/ai/aliases", { pairs: [pair("乙")] })).json()).toEqual({ error: "ai_unavailable", kind: "busy", retryAfterSeconds: 12 });
    await send(app, "PUT", "/settings/ai", { enabled: false });
    expect((await send(app, "POST", "/ai/aliases", { pairs: [pair("乙")] })).status).toBe(409);
    expect((await send(createTestApp(), "POST", "/ai/aliases", { pairs: [pair("乙")] })).status).toBe(503);
  });
});

describe("判断不完整的叫法", () => {
  const partial = (word: string, options = ["沈砚秋", "沈建"]) => ({ word, options, quotes: [`${word}来了`] });

  it("返回第几个姓名或 mixed，把握不够时为 null", async () => {
    let first: { instructions?: string; criteria?: Record<string, string> } = {};
    let single: typeof first = {};
    const app = await withGateway((input) => {
      const questions = input.questions as Record<string, typeof first>;
      [first, single] = [questions.Q0!, questions.Q6!];
      return { answers: { Q0: { choice: "p1", confidence: 0.85 }, Q1: { choice: "p0", confidence: 0.84 }, Q2: { choice: "mixed", confidence: 0.4 }, Q3: { choice: "mixed", confidence: 0.39 }, Q4: { choice: "other", confidence: 1 }, Q5: { choice: "p9", confidence: 1 } } };
    });
    const partials = [..."甲乙丙丁戊己"].map((w) => partial(w));
    const res = await send(app, "POST", "/ai/partial-names", { partials: [...partials, partial("庚", ["沈砚秋"])] });
    expect(await res.json()).toEqual({ picks: [1, null, "mixed", null, null, null, null] });
    expect(first.instructions).toBe("原文里的「甲」指的是哪一个人？例句1：甲来了");
    expect(Object.keys(first.criteria!)).toEqual(["p0", "p1", "mixed", "other", "unclear"]);
    expect(Object.keys(single.criteria!)).toEqual(["p0", "other", "unclear"]);
  });

  it("拒绝无效的请求；一题都没答上、没开启时返回原因", async () => {
    const app = await withGateway(() => ({ answers: {} }));
    const ok = partial("甲");
    const bad = [undefined, [], [null], Array.from({ length: 129 }, () => ok), [{ ...ok, options: [] }], [{ ...ok, options: Array(7).fill("沈") }], [{ ...ok, quotes: [] }], [{ ...ok, quotes: Array(15).fill("例") }], [{ ...ok, quotes: ["长".repeat(251)] }]];
    for (const partials of bad) expect((await send(app, "POST", "/ai/partial-names", { partials })).status).toBe(400);
    expect((await send(app, "POST", "/ai/partial-names", { partials: [ok] })).status).toBe(502);
    await send(app, "PUT", "/settings/ai", { enabled: false });
    expect((await send(app, "POST", "/ai/partial-names", { partials: [ok] })).status).toBe(409);
  });
});

describe("给候选词分类", () => {
  const candidate = (word: string) => ({ word, examples: ["例句一", "例句二"] });

  it("按词返回分类，丢弃没有回答或不在选项中的", async () => {
    let instructions = "";
    const app = await withGateway((input) => {
      instructions = (input.questions as Record<string, { instructions: string }>).Q0!.instructions;
      return { answers: { Q0: { choice: "person" }, Q1: { choice: "toString" } } };
    });
    const res = await send(app, "POST", "/ai/names", { candidates: [candidate("甲"), candidate("乙"), candidate("丙")] });
    expect(await res.json()).toEqual({ kinds: { 甲: "person" } });
    expect(instructions).toContain("判断「甲」在这本小说里是什么。例句一：例句一；例句二：例句二");
  });

  it("一题都没答上算失败", async () => {
    const app = await withGateway(() => ({ answers: {} }));
    expect((await send(app, "POST", "/ai/names", { candidates: [candidate("甲")] })).status).toBe(502);
  });

  it("拒绝空的、超过一批的与过长的请求；没配置、没开启与失败时返回原因", async () => {
    const app = await withGateway(() => {
      throw new AiError("busy", "rate limit", 12);
    });
    expect((await send(app, "POST", "/ai/names", { candidates: [] })).status).toBe(400);
    expect((await send(app, "POST", "/ai/names", { candidates: Array.from({ length: 129 }, () => candidate("甲")) })).status).toBe(400);
    expect((await send(app, "POST", "/ai/names", { candidates: [{ word: "甲", examples: ["长".repeat(81), "乙"] }] })).status).toBe(400);
    expect(await (await send(app, "POST", "/ai/names", { candidates: [candidate("甲")] })).json()).toEqual({ error: "ai_unavailable", kind: "busy", retryAfterSeconds: 12 });
    await send(app, "PUT", "/settings/ai", { enabled: false });
    expect((await send(app, "POST", "/ai/names", { candidates: [candidate("甲")] })).status).toBe(409);
    expect((await send(createTestApp(), "POST", "/ai/names", { candidates: [candidate("甲")] })).status).toBe(503);
  });
});
