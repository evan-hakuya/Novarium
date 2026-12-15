import { describe, expect, it } from "vitest";
import { createTuishujunSource, createYpshuoSource, FREE_BOOK_CACHE_MS, hedgedFetch, plainText, platformCode } from "./free-sources";
import { ScrapeError, type ScrapeCache } from "./scrape";

// 假的 fetch 与内存缓存；数据是编的，字段格式照 2026-12-15 实测的响应。

function fakeFetch(respond: (url: string) => Response) {
  const calls: string[] = [];
  const doFetch = (async (input: Parameters<typeof fetch>[0]) => {
    calls.push(String(input));
    return respond(String(input));
  }) as typeof fetch;
  return { calls, doFetch };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function memoryCache(): ScrapeCache & { size: () => number } {
  const map = new Map<string, { etag: string | null; data: unknown; fetchedAt: number }>();
  return {
    size: () => map.size,
    get: async (k) => map.get(k) ?? null,
    put: async (k, etag, data) => void map.set(k, { etag, data: JSON.parse(JSON.stringify(data)), fetchedAt: Date.now() }),
    touch: async () => undefined,
  };
}

const novel = {
  id: 47,
  novel_name: "孤灯集",
  author_name: "钓鱼的海龟",
  novel_img: "http://img.example.com/1.jpg",
  synopsis: "第一句。&lt;br/&gt;第二句。",
  tags: "玄幻,异世大陆",
  impression: "克苏鲁",
  word_number: 4465300,
  update_status: 1,
  source: '[{"bookId":"1","siteName":"起点中文网","bookPage":"http://book.qidian.com/info/1"}]',
  novel_category: { cate_name: "玄幻" },
};

describe("ypshuo", () => {
  it("searches, reads a novel and caches both", async () => {
    const cache = memoryCache();
    const { calls, doFetch } = fakeFetch((url) =>
      url.includes("/search?") ? json({ code: "00", data: { page: "1", pageAll: 1, data: [novel] } }) : json({ code: "00", data: novel }),
    );
    const source = createYpshuoSource(doFetch, { cache });
    const [hit] = await source.search("孤灯集");
    expect(hit).toEqual({
      ref: "47",
      url: "https://www.ypshuo.com/novel/47.html",
      title: "孤灯集",
      author: "钓鱼的海龟",
      coverUrl: "https://img.example.com/1.jpg",
      platform: "qidian",
    });
    expect(await source.bookStatus("47")).toBe("none");
    const book = await source.getBook("47");
    expect(book).toMatchObject({
      intro: "第一句。\n第二句。",
      tags: ["玄幻", "异世大陆", "克苏鲁"],
      wordCount: 4465300,
      status: "completed",
      genre: "玄幻",
      sourceUrl: "https://book.qidian.com/info/1",
    });
    await source.search("孤灯集");
    await source.getBook("47");
    expect(calls).toHaveLength(2);
    expect(await source.bookStatus("47")).toBe("fresh");
  });

  it("reports a missing novel and a broken response", async () => {
    const missing = createYpshuoSource(fakeFetch(() => json({ code: "00", data: null })).doFetch);
    await expect(missing.getBook("1")).rejects.toMatchObject({ kind: "not_found" });
    const broken = createYpshuoSource(fakeFetch(() => new Response("<html>", { status: 200 })).doFetch);
    await expect(broken.search("x")).rejects.toMatchObject({ kind: "unavailable" });
    await expect(missing.getBook("../x")).rejects.toBeInstanceOf(ScrapeError);
  });
});

describe("tuishujun", () => {
  const tsj = {
    book_id: 702,
    title: "孤灯集",
    author_nickname: "钓鱼的海龟",
    cover: "https://tsj.example.com/702.jpg",
    info: "大千世界。",
    word_number: 100,
    process_name: "连载",
    tag: ["玄幻", "", "玄幻", "克苏鲁"],
    second_type_name: "玄幻",
    third_type_name: "",
    source_name: "起点",
    source_url: "https://book.qidian.com/info/1",
  };

  it("searches and reads a book", async () => {
    const { doFetch } = fakeFetch((url) => (url.includes("searchBook") ? json({ code: 200, data: { data: [tsj], total: 1 } }) : json({ code: 200, data: tsj })));
    const source = createTuishujunSource(doFetch);
    expect(await source.search("孤灯集")).toEqual([
      { ref: "702", url: "https://book.qidian.com/info/1", title: "孤灯集", author: "钓鱼的海龟", coverUrl: "https://tsj.example.com/702.jpg", platform: "qidian" },
    ]);
    expect(await source.getBook("702")).toMatchObject({ tags: ["玄幻", "克苏鲁"], status: "ongoing", genre: "玄幻", subgenre: null, intro: "大千世界。" });
  });

  it("maps 「小说不存在」 to not_found and HTTP errors to kinds", async () => {
    const missing = createTuishujunSource(fakeFetch(() => json({ code: 400, data: {}, message: "小说不存在" })).doFetch);
    await expect(missing.getBook("1")).rejects.toMatchObject({ kind: "not_found" });
    const limited = createTuishujunSource(fakeFetch(() => json({}, 429)).doFetch);
    await expect(limited.search("x")).rejects.toMatchObject({ kind: "rate_limited" });
  });

  it("refetches an expired entry", async () => {
    const cache = memoryCache();
    let t = 0;
    const { calls, doFetch } = fakeFetch(() => json({ code: 200, data: tsj }));
    const source = createTuishujunSource(doFetch, { cache, now: () => Date.now() + t });
    await source.getBook("702");
    t = FREE_BOOK_CACHE_MS + 1;
    expect(await source.bookStatus("702")).toBe("stale");
    await source.getBook("702");
    expect(calls).toHaveLength(2);
  });
});

describe("errors", () => {
  const both = (doFetch: typeof fetch, timeoutMs?: number) => [createYpshuoSource(doFetch, { timeoutMs }), createTuishujunSource(doFetch, { timeoutMs })];

  it("maps fetch failures, timeouts, 5xx, 404 and bad bodies", async () => {
    const thrown = fakeFetch(() => {
      throw new TypeError("connection refused");
    }).doFetch;
    for (const s of both(thrown)) await expect(s.search("x")).rejects.toMatchObject({ kind: "network" });
    const hang = ((_: unknown, init?: RequestInit) =>
      new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
    for (const s of both(hang, 20)) await expect(s.search("x")).rejects.toMatchObject({ kind: "network" });
    for (const status of [503, 404]) {
      for (const s of both(fakeFetch(() => json({}, status)).doFetch)) await expect(s.search("x")).rejects.toMatchObject({ kind: "unavailable" });
    }
    for (const s of both(fakeFetch(() => new Response("<html>")).doFetch)) await expect(s.getBook("1")).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("rejects bad refs without a request and drops bad ids from results", async () => {
    const { calls, doFetch } = fakeFetch(() => json({ code: "00", data: { data: [{ ...novel, id: 1.5 }, { ...novel, id: Number.NaN }, novel] } }));
    for (const s of both(doFetch)) {
      for (const ref of ["abc", "007", "0", "../1"]) await expect(s.getBook(ref)).rejects.toMatchObject({ kind: "not_found" });
      expect(await s.bookStatus("abc")).toBe("none");
    }
    expect(calls).toHaveLength(0);
    expect((await createYpshuoSource(doFetch).search("x")).map((c) => c.ref)).toEqual(["47"]);
  });

  it("does not cache a missing book", async () => {
    const cache = memoryCache();
    await expect(createYpshuoSource(fakeFetch(() => json({ code: "00", data: null })).doFetch, { cache }).getBook("1")).rejects.toMatchObject({ kind: "not_found" });
    expect(cache.size()).toBe(0);
  });
});

describe("helpers", () => {
  it("cleans intro HTML and maps platform names", () => {
    expect(plainText("　　甲&lt;br/&gt;&lt;br/&gt;&lt;br/&gt;&lt;br/&gt;乙 &amp; 丙")).toBe("甲\n\n乙 & 丙");
    expect(plainText("  ")).toBeNull();
    expect(platformCode("起点中文网")).toBe("qidian");
    expect(platformCode("某站")).toBe("某站");
  });
});

describe("hedgedFetch", () => {
  /** 第 i 次请求的行为：数字为多少毫秒后回应，"hang" 为一直不回（直到被取消），"fail" 为立即出错。 */
  function scripted(plan: (number | "hang" | "fail" | "503")[]) {
    const calls: { aborted: () => boolean }[] = [];
    const doFetch = ((_url: string, init: RequestInit) => {
      const step = plan[calls.length] ?? "hang";
      const signal = init.signal!;
      const n = calls.length;
      calls.push({ aborted: () => signal.aborted });
      return new Promise<Response>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
        if (step === "fail") reject(new TypeError("connect failed"));
        else if (step === "503") resolve(new Response("down", { status: 503 }));
        else if (step !== "hang") setTimeout(() => resolve(new Response(String(n))), step);
      });
    }) as unknown as typeof fetch;
    return { calls, doFetch };
  }

  it("第一个请求迟迟不回时再发一个，先回来的胜出，其余取消", async () => {
    const { calls, doFetch } = scripted(["hang", 5]);
    const res = await hedgedFetch(doFetch, "https://x", {}, 1000, [20, 60]);
    expect(await res.text()).toBe("1");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.aborted()).toBe(true);
  });

  it("第一个请求及时回来时只发一次", async () => {
    const { calls, doFetch } = scripted([5]);
    expect(await (await hedgedFetch(doFetch, "https://x", {}, 1000, [50])).text()).toBe("0");
    await new Promise((r) => setTimeout(r, 80));
    expect(calls).toHaveLength(1);
  });

  it("出错时立即发下一个；都失败时抛出最后的错误", async () => {
    const { calls, doFetch } = scripted(["fail", "fail", "fail"]);
    await expect(hedgedFetch(doFetch, "https://x", {}, 1000, [500, 900])).rejects.toThrow("connect failed");
    expect(calls).toHaveLength(3);
  });

  it("总时长到了就超时", async () => {
    const { calls, doFetch } = scripted(["hang", "hang"]);
    await expect(hedgedFetch(doFetch, "https://x", {}, 60, [20])).rejects.toMatchObject({ name: "TimeoutError" });
    expect(calls.every((c) => c.aborted())).toBe(true);
  });

  it("第一个出错后，对冲的请求成功", async () => {
    const { doFetch } = scripted(["fail", 5]);
    expect(await (await hedgedFetch(doFetch, "https://x", {}, 1000, [500])).text()).toBe("1");
  });

  it("还有在途请求时，非 2xx 的响应不抢先胜出", async () => {
    const { doFetch } = scripted([40, "503"]);
    expect(await (await hedgedFetch(doFetch, "https://x", {}, 1000, [10])).text()).toBe("0");
  });

  it("不理会取消信号的 doFetch 也按总时长超时；同步抛错按出错处理", async () => {
    const stuck = (() => new Promise(() => {})) as unknown as typeof fetch;
    await expect(hedgedFetch(stuck, "https://x", {}, 30, [10])).rejects.toMatchObject({ name: "TimeoutError" });
    const throws = (() => {
      throw new TypeError("bad url");
    }) as unknown as typeof fetch;
    await expect(hedgedFetch(throws, "https://x", {}, 1000, [500])).rejects.toThrow("bad url");
  });
});
