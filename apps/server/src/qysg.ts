import { SOURCE_BASE } from "./source";

/** 轻悦时光通过 WebView 加载书源，回调和原生桥参数见 oevery/qysg 的《书源规则说明》。 */
export function qysgHtml(origin: string, token: string, tags: string[]) {
  // 标签来自书库，不能让 </script> 提前结束脚本。
  const config = JSON.stringify({ origin, base: origin + SOURCE_BASE, token, tags }).replaceAll("<", "\\u003c");
  return String.raw`<!doctype html><meta charset="utf-8"><title>Novarium 归藏</title>
<script>
(() => {
  const { origin, base, token, tags } = ${config};
  const native = (...args) => window.flutter_inappwebview.callHandler(...args);
  async function read(url) {
    const target = new URL(url);
    if (target.origin !== origin || !target.href.startsWith(base + "/")) throw new Error("书源地址无效");
    target.searchParams.set("format", "qysg");
    const headers = JSON.stringify({ Authorization: "Bearer " + token });
    const response = await native("http", "get", target.href, "", headers, false, "");
    if (response?.statusCode === 401) throw new Error("归藏访问令牌已失效");
    if (response?.statusCode !== 200) throw new Error("读取归藏书库失败");
    return typeof response.data === "string" ? JSON.parse(response.data) : response.data;
  }
  function book(item) {
    return {
      bookUrl: origin + item.url, tocUrl: origin + item.url + "/toc", type: "0",
      name: item.title, author: item.author, kind: item.kind, wordCount: item.wordCount,
      coverUrl: item.coverUrl ? origin + item.coverUrl : "", latestChapterTitle: item.lastChapter,
      intro: item.intro.replace(/^(\s*)@html:/i, "$1＠html:")
    };
  }
  async function list(url, page) {
    const result = await read(url + "&page=" + encodeURIComponent(page || 1));
    return JSON.stringify(result.books.map(book));
  }
  window.search = (key, page) => list(base + "/search?q=" + encodeURIComponent(key), page);
  window.getfinds = async () => JSON.stringify(["", ...tags].map(tag => ({
    title: tag || "全部", url: base + "/explore?tag=" + encodeURIComponent(tag), type: 0, width: tag ? 0 : 3
  })));
  window.find = list;
  window.info = async url => JSON.stringify(book(await read(url)));
  window.chapter = async url => {
    const result = await read(url);
    return JSON.stringify(result.chapters.map((item, index) => ({
      name: item.title, chapterId: origin + item.url, index, isVolume: item.isVolume,
      isPay: false, isVip: false, tag: ""
    })));
  };
  window.content = async url => (await read(url)).content;
  const ready = () => native("CookieJar", false);
  if (window.flutter_inappwebview) ready();
  else window.addEventListener("flutterInAppWebViewPlatformReady", ready, { once: true });
})();
</script>`;
}
