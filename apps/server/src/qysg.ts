import { SOURCE_BASE } from "./source";
import { NOTE_ICON_BASE, NOTE_STYLES, PANEL_HEAD } from "./notes";

// 注脚样式：值是图标名（75% 版本），dp 用 App 原生气泡，text 写成文字
const QYSG_NOTE_STYLES: Record<string, string> = { 原生气泡: "dp", ...Object.fromEntries(Object.entries(NOTE_STYLES).map(([k, v]) => [k, `${v}s`])), 纯文字: "text" };

/** 轻悦时光通过 WebView 加载书源，回调和原生桥参数见 oevery/qysg 的《书源规则说明》。 */
export function qysgHtml(origin: string, token: string, tags: string[]) {
  // 标签来自书库，不能让 </script> 提前结束脚本。
  const config = JSON.stringify({
    origin, base: origin + SOURCE_BASE, token, tags, styles: QYSG_NOTE_STYLES, icons: origin + NOTE_ICON_BASE, panel: PANEL_HEAD,
  }).replaceAll("<", "\\u003c");
  return String.raw`<!doctype html><meta charset="utf-8"><title>Novarium 归藏</title>
<script>
(() => {
  const { origin, base, token, tags, styles, icons, panel } = ${config};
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
  // 登录窗口填的值存在 LoginInfo（JSON，键是 name）；没选过用原生气泡
  async function noteStyle() {
    try {
      const name = JSON.parse(await native("cache.get", "LoginInfo") || "{}")["注脚样式"];
      return Object.hasOwn(styles, name) ? styles[name] : "dp";
    } catch { return "dp"; }
  }
  window.getloginurl = async () => {
    const style = await noteStyle();
    return JSON.stringify([
      { name: "注脚样式", type: "select", chars: Object.keys(styles), default: Object.keys(styles).find(k => styles[k] === style) },
      { name: "App 气泡形状", type: "button", action: "window.flutter_inappwebview.callHandler('showsvg')" }
    ]);
  };
  window.login = async () => true;
  window.showFootnote = async encoded => {
    const text = decodeURIComponent(encoded).replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    return native("startBrowserDpwithHtml", origin + "/", panel + text + "</div>", "归藏");
  };
  window.content = async url => {
    const style = await noteStyle();
    // 注释文字直接写进点击的 js：章节有缓存时 content() 不会重跑。参数必须是双引号 JSON。
    return (await read(url)).content.replace(/<note>([^<]*)<\/note>/g, (_, encoded) => {
      if (style === "text") return "〔注：" + decodeURIComponent(encoded).replaceAll("<", "＜") + "〕";
      const icon = style === "dp" ? "dp:注" : icons + "/" + style + ".svg";
      return '<img src="' + icon + ',{"js":"showFootnote(\'' + encoded + '\')"}" />';
    });
  };
  const ready = () => native("CookieJar", false);
  if (window.flutter_inappwebview) ready();
  else window.addEventListener("flutterInAppWebViewPlatformReady", ready, { once: true });
})();
</script>`;
}
