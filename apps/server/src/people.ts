import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { AiError } from "./ai";
import type { AiStatus } from "./ai-routes";
import { aiErrorResponse, requireAi } from "./ai-routes";
import type { AppDeps } from "./app";
import { bookExists } from "./books";
import { bookPeople, bookPeopleCounts, books } from "./db/schema";
import { beforeMigration } from "./reading";
import { isUuid } from "./storage/keys";

type Env = { Variables: { deps: AppDeps } };

/** 词的分类。unknown：没有配置 AI，只用规则找出。 */
const CRITERIA = {
  person: "某个人物的名字、昵称或固定绰号，包括带头衔的人名",
  title: "可以指很多人的泛称、职称或称呼，不是某个人的名字",
  place: "地点或建筑的名字",
  group: "组织、国家、种族或势力的名字",
  item: "物品、能力或功法的名字",
  other: "不是名称：动作、神态、副词、连词，或截断的半截词",
};
export type NameKind = keyof typeof CRITERIA | "unknown";

/** 一本书的角色名单（ADR 0017）。各章的次数另存，见 PeopleCounts。 */
export interface BookPeople {
  /** 找出的词与分类，包括地名等现在不显示的。 */
  words: Record<string, NameKind>;
  /** 所有者加的名字。 */
  added: string[];
  /** 所有者移除的名字。 */
  removed: string[];
  /** 同一个人：别名 → 主名。 */
  merged: Record<string, string>;
  /** 所有者说过不是同一个人的，不再提示合并。#445 之前存的名单没有这一项。 */
  apart?: [string, string][];
  /** 所有者给一行起的显示名：主名 → 显示名。#445 之前存的名单没有这一项。 */
  labels?: Record<string, string>;
}

/** 按一个版本数好的次数。 */
export interface PeopleCounts {
  versionId: string;
  /** 一组名字（用换行连接）→ 有出现的章节：[序号, 次数, 序号, 次数, …]。 */
  rows: Record<string, number[]>;
  /** 正文里「洛维安·格雷」这样连写的全名，按 names 这些名字找。#445 之前存的没有这一项。 */
  joined?: { names: string[]; forms: Record<string, number[]> };
  /** 正文里「沈九爷」「沈九」这样姓加排行的叫法。#451 之前存的没有这一项。 */
  ranks?: Record<string, number[]>;
  /** 角色关系（ADR 0018）：people 是几组名字；rows 的键「0」是第 0 组出现的段数，「0 1」是两组同段的段数。#449 之前存的没有这一项。 */
  near?: { people: string[]; rows: Record<string, number[]> };
  /** AI 找到的别称：a 和 b 是同一个人，quote 是第 order 章的一句原文；a 是名单外的称号时，row 是它在各章的次数。#455 之前存的没有这一项。 */
  found?: { a: string; b: string; quote: string; order: number; row?: number[]; full?: true }[];
  /** AI 认为有时指不同的人的叫法，和每个人的一句原文。#459 之前存的没有这一项。 */
  mixed?: { word: string; options: { name: string; quote: string; order: number }[] }[];
}

/** D1 一行最多 2 MB。 */
const MAX_COUNTS_CHARS = 1_500_000;

function parseCounts(value: unknown): PeopleCounts | null {
  const { versionId, rows, joined, ranks, near, found, mixed } = (value ?? {}) as Record<string, unknown>;
  const isRows = (v: unknown): v is PeopleCounts["rows"] =>
    typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((row) => Array.isArray(row) && row.length % 2 === 0 && row.every((n) => Number.isSafeInteger(n) && n >= 0));
  if (typeof versionId !== "string" || !isUuid(versionId) || !isRows(rows)) return null;
  const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((n) => typeof n === "string");
  const { names, forms } = (joined ?? {}) as Record<string, unknown>;
  if (joined !== undefined && (!isNames(names) || !isRows(forms))) return null;
  if (ranks !== undefined && !isRows(ranks)) return null;
  const { people, rows: nearRows } = (near ?? {}) as Record<string, unknown>;
  if (near !== undefined && (!isNames(people) || !isRows(nearRows))) return null;
  const isFound = (v: unknown) => {
    const { a, b, quote, order, row, full } = (v ?? {}) as Record<string, unknown>;
    return isNames([a, b, quote]) && Number.isSafeInteger(order) && (order as number) >= 0 && (row === undefined || isRows({ row })) && (full === undefined || full === true);
  };
  if (found !== undefined && !(Array.isArray(found) && found.every(isFound))) return null;
  const isOption = (v: unknown) => {
    const { name, quote, order } = (v ?? {}) as Record<string, unknown>;
    return isNames([name, quote]) && Number.isSafeInteger(order) && (order as number) >= 0;
  };
  const isMixed = (v: unknown) => {
    const { word, options } = (v ?? {}) as Record<string, unknown>;
    return typeof word === "string" && Array.isArray(options) && options.every(isOption);
  };
  if (mixed !== undefined && !(Array.isArray(mixed) && mixed.every(isMixed))) return null;
  return { versionId, rows, ...(joined !== undefined && { joined: { names, forms } }), ...(ranks !== undefined && { ranks }), ...(near !== undefined && { near: { people, rows: nearRows } }), ...(found !== undefined && { found }), ...(mixed !== undefined && { mixed }) } as PeopleCounts;
}

const MAX_WORDS = 1000;
const MAX_WORD_CHARS = 30;
const MAX_EXAMPLE_CHARS = 80;

/** 校验角色名单；无效时返回 null。备份恢复也用它。 */
export function parsePeople(value: unknown): BookPeople | null {
  if (typeof value !== "object" || value === null) return null;
  const { words, added, removed, merged, apart, labels } = value as Record<string, unknown>;
  const isWord = (w: unknown): w is string => typeof w === "string" && !!w.trim() && w.length <= MAX_WORD_CHARS;
  const isList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= MAX_WORDS && v.every(isWord);
  const entries = (v: unknown) => (typeof v === "object" && v !== null && !Array.isArray(v) ? Object.entries(v) : null);
  const kinds = entries(words);
  const aliases = entries(merged);
  if (!kinds || kinds.length > MAX_WORDS || !kinds.every(([w, kind]) => isWord(w) && (kind === "unknown" || Object.hasOwn(CRITERIA, kind as string)))) return null;
  if (!isList(added) || !isList(removed)) return null;
  const names = new Set(aliases?.map(([alias]) => alias));
  // 主名不能又是别人的别名，否则这个人哪一行都不显示。
  if (!aliases || aliases.length > MAX_WORDS || !aliases.every(([alias, main]) => isWord(alias) && isWord(main) && !names.has(main))) return null;
  if (apart !== undefined && !(Array.isArray(apart) && apart.length <= MAX_WORDS && apart.every((pair) => isList(pair) && pair.length === 2))) return null;
  const labelled = labels === undefined ? undefined : entries(labels);
  if (labelled === null || (labelled && (labelled.length > MAX_WORDS || !labelled.flat().every(isWord)))) return null;
  // 没有 apart 和 labels 时不补上：保存时按 JSON 比较，要和存着的旧名单一样。
  return { words: Object.fromEntries(kinds), added, removed, merged: Object.fromEntries(aliases), ...(apart && { apart }), ...(labelled && { labels: Object.fromEntries(labelled) }) } as BookPeople;
}

export const getPeople = async (db: AppDeps["db"], bookId: string): Promise<BookPeople | null> =>
  (await db.select({ data: bookPeople.data }).from(bookPeople).where(eq(bookPeople.bookId, bookId)).catch(beforeMigration))[0]?.data ?? null;

interface Candidate {
  word: string;
  examples: [string, string];
}

function parseCandidates(value: unknown, max: number): Candidate[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return null;
  const ok = (s: unknown, length: number) => typeof s === "string" && !!s.trim() && s.length <= length;
  const valid = (value as (Partial<Candidate> | null)[]).every(
    (q) => q && ok(q.word, MAX_WORD_CHARS) && Array.isArray(q.examples) && q.examples.length === 2 && q.examples.every((e) => ok(e, MAX_EXAMPLE_CHARS)),
  );
  return valid ? (value as Candidate[]) : null;
}

/** 每题一个词、两处例句（实测见 docs/agents/workers-ai.md）。 */
const buildInput = (candidates: readonly Candidate[]) => ({
  state: "下面的词是用规则从一本中文网络小说里找出的候选人名，其中混有普通词语。请结合例句判断每个词。",
  questions: Object.fromEntries(
    candidates.map(({ word, examples }, i) => [
      `Q${i}`,
      { type: "choice", instructions: `判断「${word}」在这本小说里是什么。例句一：${examples[0]}；例句二：${examples[1]}`, criteria: CRITERIA },
    ]),
  ),
});

type Answers = Record<string, { choice?: unknown; confidence?: unknown } | undefined>;

/** 用章节复核的服务回答一批选择题。 */
async function decide(deps: AppDeps, { service, model }: NonNullable<AiStatus["lines"]>, input: Record<string, unknown>): Promise<Answers> {
  type Result = { answers?: Answers };
  const result = service === "vercel" ? await deps.gateway!.run<Result>(model, input) : await deps.ai!.run<Result>("clef-2", input);
  if (!result?.answers) throw new AiError("unavailable", "unexpected decision response");
  return result.answers;
}

interface Pair {
  a: string;
  b: string;
  quotes: string[];
}
const MAX_QUOTES = 4;
const MAX_QUOTE_CHARS = 120;
/** 低于这个把握的错得多（实测见 docs/agents/workers-ai.md）。 */
const MIN_CONFIDENCE = 0.9;

function parsePairs(value: unknown, max: number): Pair[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return null;
  const ok = (s: unknown, length: number) => typeof s === "string" && !!s.trim() && s.length <= length;
  const valid = (value as (Partial<Pair> | null)[]).every(
    (p) => p && ok(p.a, MAX_WORD_CHARS) && ok(p.b, MAX_WORD_CHARS) && Array.isArray(p.quotes) && p.quotes.length > 0 && p.quotes.length <= MAX_QUOTES && p.quotes.every((q) => ok(q, MAX_QUOTE_CHARS)),
  );
  return valid ? (value as Pair[]) : null;
}

const buildPairInput = (pairs: readonly Pair[]) => ({
  state: "下面每题给出一本中文网络小说里的两个名字和几句原文。请只根据原文判断两个名字是不是指同一个人。两人并列出现、对话、比较或有关系，都是不同的人。",
  questions: Object.fromEntries(
    pairs.map(({ a, b, quotes }, i) => [
      `Q${i}`,
      {
        type: "choice",
        instructions: `「${a}」和「${b}」是同一个人吗？${quotes.map((q, n) => `例句${n + 1}：${q}`).join("；")}`,
        criteria: { same: "同一个人：别名、化名、绰号、称号、昵称或假扮的身份", different: "两个不同的人，或其中一个不是这个人的名字", unclear: "原文看不出来" },
      },
    ]),
  ),
});

interface PartialName {
  word: string;
  options: string[];
  quotes: string[];
}
const MAX_OPTIONS = 6;
const MAX_PARTIAL_QUOTES = 14;
const MAX_PARTIAL_QUOTE_CHARS = 250;
/** 选中一个人、认为指不同的人，各要多大把握（实测见 docs/agents/workers-ai.md）。提醒不会合并什么，可以低一些。 */
const MIN_PICK = 0.85;
const MIN_MIXED = 0.4;

function parsePartials(value: unknown, max: number): PartialName[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return null;
  const ok = (s: unknown, length: number) => typeof s === "string" && !!s.trim() && s.length <= length;
  const list = (v: unknown, most: number, length: number) => Array.isArray(v) && v.length > 0 && v.length <= most && v.every((s) => ok(s, length));
  const valid = (value as (Partial<PartialName> | null)[]).every((p) => p && ok(p.word, MAX_WORD_CHARS) && list(p.options, MAX_OPTIONS, MAX_WORD_CHARS) && list(p.quotes, MAX_PARTIAL_QUOTES, MAX_PARTIAL_QUOTE_CHARS));
  return valid ? (value as PartialName[]) : null;
}

const buildPartialInput = (partials: readonly PartialName[]) => ({
  state: "下面每题给出一本中文网络小说里的一个称呼和几段原文（/ 表示换段）。请根据原文判断这个称呼指的是哪一个人。称呼和姓名同姓，不代表是同一个人。",
  questions: Object.fromEntries(
    partials.map(({ word, options, quotes }, i) => [
      `Q${i}`,
      {
        type: "choice",
        instructions: `原文里的「${word}」指的是哪一个人？${quotes.map((q, n) => `例句${n + 1}：${q}`).join("；")}`,
        criteria: {
          ...Object.fromEntries(options.map((name, n) => [`p${n}`, `就是「${name}」本人`])),
          ...(options.length > 1 && { mixed: "有时指其中一个人，有时指另一个人" }),
          other: "另一个人，例如上面某人的父母、亲戚或同姓的人",
          unclear: "原文看不出来",
        },
      },
    ]),
  ),
});

// 角色（ADR 0017）。挂在 /api/admin 下，受限会话不能用。
export function createPeopleRoutes() {
  const app = new Hono<Env>();

  app.get("/books/:bookId/people", async (c) => {
    const { db } = c.get("deps");
    const bookId = c.req.param("bookId");
    if (!(await bookExists(db, bookId))) return c.json({ error: "not_found" }, 404);
    const [counts] = await db.select({ data: bookPeopleCounts.data }).from(bookPeopleCounts).where(eq(bookPeopleCounts.bookId, bookId)).catch(beforeMigration);
    return c.json({ people: await getPeople(db, bookId), counts: counts?.data ?? null });
  });

  // 浏览器数好的次数，下次打开就不用下载正文。只是缓存，后写的覆盖先写的。
  app.put("/books/:bookId/people/counts", async (c) => {
    const { db } = c.get("deps");
    const bookId = c.req.param("bookId");
    const data = parseCounts(await c.req.json().catch(() => null));
    if (!data) return c.json({ error: "invalid_body" }, 400);
    if (JSON.stringify(data).length > MAX_COUNTS_CHARS) return c.json({ error: "too_large" }, 413);
    const book = await db.select({ versionId: books.currentVersionId }).from(books).where(eq(books.id, bookId)).get();
    if (!book) return c.json({ error: "not_found" }, 404);
    // 页面还拿着旧版本的正文：不让它盖掉新版本的次数。
    if (book.versionId !== data.versionId) return c.json({ error: "book_changed" }, 409);
    await db.insert(bookPeopleCounts).values({ bookId, data }).onConflictDoUpdate({ target: bookPeopleCounts.bookId, set: { data } });
    return c.json({ ok: true });
  });

  // 整体替换。base 是改动前的名单（还没识别过时为 null）：与存着的不同，说明别的页面改过，不覆盖。和阅读进度一样，不算修改了这本书。
  app.put("/books/:bookId/people", async (c) => {
    const { db } = c.get("deps");
    const bookId = c.req.param("bookId");
    const body = (await c.req.json().catch(() => null)) as { people?: unknown; base?: unknown } | null;
    const data = parsePeople(body?.people);
    const base = body?.base === null ? null : parsePeople(body?.base);
    if (!data || (!base && body?.base !== null)) return c.json({ error: "invalid_body" }, 400);
    if (!(await bookExists(db, bookId))) return c.json({ error: "not_found" }, 404);
    // 名单总是由 parsePeople 按固定的顺序写成 JSON，可以直接比较。
    const saved = base
      ? await db.update(bookPeople).set({ data }).where(and(eq(bookPeople.bookId, bookId), eq(bookPeople.data, base))).returning({ id: bookPeople.bookId })
      : await db.insert(bookPeople).values({ bookId, data }).onConflictDoNothing().returning({ id: bookPeople.bookId });
    if (saved.length === 0) return c.json({ error: "people_changed" }, 409);
    return c.json({ people: data });
  });

  // 给一批候选词分类，用章节复核的服务。没有回答的词不返回。
  app.post("/ai/names", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { candidates?: unknown } | null;
    const deps = c.get("deps");
    const allowed = await requireAi(c, "lines");
    if (allowed instanceof Response) return allowed;
    const candidates = parseCandidates(body?.candidates, allowed.lines!.batchSize);
    if (!candidates) return c.json({ error: "invalid_body" }, 400);
    try {
      const answers = await decide(deps, allowed.lines!, buildInput(candidates));
      const kinds = candidates.flatMap(({ word }, i) => {
        const kind = answers[`Q${i}`]?.choice;
        return typeof kind === "string" && Object.hasOwn(CRITERIA, kind) ? [[word, kind]] : [];
      });
      // 一题都没答上时不当作「没有角色」，免得存下空名单。
      if (kinds.length === 0) throw new AiError("unavailable", "no usable answers");
      return c.json({ kinds: Object.fromEntries(kinds) as Record<string, NameKind> });
    } catch (error) {
      return aiErrorResponse(c, error);
    }
  });

  // 判断几对名字是不是同一个人，返回有把握的是第几对。
  app.post("/ai/aliases", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { pairs?: unknown } | null;
    const allowed = await requireAi(c, "lines");
    if (allowed instanceof Response) return allowed;
    const pairs = parsePairs(body?.pairs, allowed.lines!.batchSize);
    if (!pairs) return c.json({ error: "invalid_body" }, 400);
    try {
      const answers = await decide(c.get("deps"), allowed.lines!, buildPairInput(pairs));
      const all = pairs.map((_, i) => answers[`Q${i}`]);
      // 一题都没答上时不当作「没有别称」。
      if (!all.some((answer) => typeof answer?.choice === "string")) throw new AiError("unavailable", "no usable answers");
      return c.json({ same: all.flatMap((answer, i) => (answer?.choice === "same" && typeof answer.confidence === "number" && answer.confidence >= MIN_CONFIDENCE ? [i] : [])) });
    } catch (error) {
      return aiErrorResponse(c, error);
    }
  });

  // 判断「沈总」这样不完整的叫法指哪一个人：第几个姓名、"mixed"（有时指不同的人），拿不准时为 null。
  app.post("/ai/partial-names", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { partials?: unknown } | null;
    const allowed = await requireAi(c, "lines");
    if (allowed instanceof Response) return allowed;
    const partials = parsePartials(body?.partials, allowed.lines!.batchSize);
    if (!partials) return c.json({ error: "invalid_body" }, 400);
    try {
      const answers = await decide(c.get("deps"), allowed.lines!, buildPartialInput(partials));
      const all = partials.map((_, i) => answers[`Q${i}`]);
      if (!all.some((answer) => typeof answer?.choice === "string")) throw new AiError("unavailable", "no usable answers");
      const picks = all.map((answer, i) => {
        const confidence = typeof answer?.confidence === "number" ? answer.confidence : 0;
        if (answer?.choice === "mixed") return confidence >= MIN_MIXED ? "mixed" : null;
        const pick = partials[i]!.options.findIndex((_, n) => answer?.choice === `p${n}`);
        return pick >= 0 && confidence >= MIN_PICK ? pick : null;
      });
      return c.json({ picks });
    } catch (error) {
      return aiErrorResponse(c, error);
    }
  });

  return app;
}
