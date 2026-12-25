import { EXPLORE_FILTERS, QUICK_ENTRIES } from "./explore";
import { SOURCE_BASE } from "./source";
import { NOTE_ICON_BASE, NOTE_STYLES, PANEL_HEAD } from "./notes";

// 注脚样式：值是图标名（75% 版本），dp 用 App 原生气泡，text 写成文字
const QYSG_NOTE_STYLES: Record<string, string> = { 原生气泡: "dp", ...Object.fromEntries(Object.entries(NOTE_STYLES).map(([k, v]) => [k, `${v}s`])), 纯文字: "text" };

/** 轻悦时光通过 WebView 加载书源，回调和原生桥参数见 oevery/qysg 的《书源规则说明》。 */
export function qysgHtml(origin: string, token: string, editKey: string) {
  // 面板 HTML 里的标签不能让 </script> 提前结束脚本。
  const config = JSON.stringify({
    origin, base: origin + SOURCE_BASE, token, editKey, filterTitles: EXPLORE_FILTERS, quick: QUICK_ENTRIES, styles: QYSG_NOTE_STYLES, icons: origin + NOTE_ICON_BASE, panel: PANEL_HEAD,
  }).replaceAll("<", "\\u003c");
  return String.raw`<!doctype html><meta charset="utf-8"><title>Novarium 归藏</title>
<script>
(() => {
  const { origin, base, token, editKey, filterTitles, quick, styles, icons, panel } = ${config};
  const EXPIRED = "归藏访问令牌已失效";
  const native = (...args) => window.flutter_inappwebview.callHandler(...args);
  async function read(url) {
    const target = new URL(url);
    if (target.origin !== origin || !target.href.startsWith(base + "/")) throw new Error("书源地址无效");
    target.searchParams.delete("k");
    target.searchParams.set("format", "qysg");
    const headers = JSON.stringify({ Authorization: "Bearer " + token });
    const response = await native("http", "get", target.href, "", headers, false, "");
    if (response?.statusCode === 401) throw new Error(EXPIRED);
    if (response?.statusCode !== 200) throw new Error("读取归藏书库失败");
    return typeof response.data === "string" ? JSON.parse(response.data) : response.data;
  }
  // 在读的书简介第一行写「上次读到」（ADR 0015）
  const lastRead = ({ readAt, readTitle }) => {
    if (!readAt) return "";
    const day = new Date(readAt);
    return "上次读到：" + readTitle + " · " + (day.getMonth() + 1) + " 月 " + day.getDate() + " 日\n";
  };
  function book(item) {
    return {
      bookUrl: origin + item.url, tocUrl: origin + item.url + "/toc", type: "0",
      name: item.title, author: item.author, kind: item.kind, wordCount: item.wordCount,
      coverUrl: item.coverUrl ? origin + item.coverUrl : "", latestChapterTitle: item.lastChapter,
      intro: lastRead(item) + item.intro.replace(/^(\s*)@html:/i, "$1＠html:")
    };
  }
  async function list(url, page) {
    const result = await read(url + "&page=" + encodeURIComponent(page || 1));
    return JSON.stringify(result.books.map(book));
  }
  window.search = (key, page) => list(base + "/search?q=" + encodeURIComponent(key), page);
  // 整行（width 3）的条目在 App 里是分组标签，后面的条目归到这一组。下拉框选中的值由 App 写进 cache，键是 title。
  window.getfinds = async () => {
    // App 只给地址里带 page 字样的入口翻页
    const link = (title, query, width) => ({ title, url: base + "/explore?" + query + "&paged=1", type: 0, width });
    const group = title => ({ title, url: "", js: "", type: 0, width: 3 });
    const library = [group("书库"), ...quick.map(([title, sort]) => link(title, "sort=" + encodeURIComponent(sort), 0))];
    let entries;
    try { entries = await read(base + "/explore-entries"); }
    catch (error) {
      // 抛错会让发现页整页空白。App 不显示没有条目的分组，按钮又收在筛选面板里，所以提示写成普通入口，地址同第一个快捷入口。
      const [title, hint] = error?.message === EXPIRED ? ["令牌已失效", "请重新导入书源"] : ["连接失败", "请点右上角刷新"];
      return JSON.stringify([group(title), { ...library[1], title: hint }, ...library]);
    }
    const { filters, common } = entries;
    const selects = await Promise.all(filters.map(async ({ title, values }) => {
      const saved = await native("cache.get", title);
      return {
        title, type: 2, chars: values, default: values.includes(saved) ? saved : values[0],
        action: "window.flutter_inappwebview.callHandler('refreshExplore')", width: 1
      };
    }));
    // App 按地址缓存列表：把选中的值写进地址，换了条件才会重新取。条件本身由 find() 读 cache。
    const chosen = encodeURIComponent(selects.map(s => s.default).join());
    return JSON.stringify([
      ...library,
      ...(common.length ? [group("常用标签"), ...common.map(tag => link(tag, "tag=" + encodeURIComponent(tag), 0))] : []),
      link("筛选结果", "filter=1&chosen=" + chosen, 3), ...selects
    ]);
  };
  window.find = async (url, page) => {
    const target = new URL(url);
    if (target.searchParams.has("filter")) {
      for (const [key, title] of Object.entries(filterTitles)) target.searchParams.set(key, await native("cache.get", title) || "");
    }
    return list(target.href, page);
  };
  window.info = async url => JSON.stringify(book(await read(url)));
  window.chapter = async url => {
    const result = await read(url);
    // App 用网页打开本章时不带请求头，进编辑页的凭证只能写在章节地址里（ADR 0016）。
    return JSON.stringify(result.chapters.map((item, index) => ({
      name: item.title, chapterId: origin + item.url + "?k=" + editKey, index, isVolume: item.isVolume,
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
  // 阅读进度（ADR 0015）：每翻一页、退出和切到后台都会触发，同一章一分钟内只报一次；没报成功时下次再报。
  // cache 记下本机上次报的章：还是那一章（或第一次报）时带上 resume，不覆盖别处的进度。同样的提示每次打开 App 只弹一次。
  let reported = "", reportedAt = 0, told = "";
  // 正在读的位置写进 Cookie，用 App 自带入口打开本章网页时由编辑页读取（ADR 0016，格式见 apps/web/src/lib/landing.ts）。
  // App 只给页码比例：页首要再减去一页，一页占多少由前后两次翻页的差得出。点击自定义按钮时的比例是旧的，所以每次翻页都写。
  let spot = {};
  const keepSpot = async (key, pos, title) => {
    if (spot.key !== key) spot = { key, pos, page: 0 };
    const moved = Math.abs(pos - spot.pos);
    if (moved > 1e-6) spot.page = Math.min(spot.page || 1, moved);
    spot.pos = pos;
    const book = key.split("/books/")[1].split("#")[0];
    // 不用 cookie.setcookie：它会连旧的会话一起存下，打开网页时盖掉刚换的新会话，会话过期后就要登录。
    await native("cookie.set", origin, "novarium_at=" + encodeURIComponent(book + "/r" + pos.toFixed(6) + "_" + spot.page.toFixed(6) + "-" + title));
  };
  window.callbackjs = async (event, json) => {
    if (event !== "saveRead") return false;
    const { bookUrl, durChapterIndex: index, durChapterTitle: title, durChapterPos: pos } = JSON.parse(json);
    if (!String(bookUrl).startsWith(base + "/books/")) return false;
    const key = bookUrl + "#" + index;
    void keepSpot(key, pos, title).catch(() => {}); // 不等它，写不成也照常上报
    if (key === reported && Date.now() - reportedAt < 60000) return false;
    reported = key;
    reportedAt = Date.now();
    try {
      const headers = JSON.stringify({ Authorization: "Bearer " + token, "Content-Type": "application/json" });
      const seen = await native("cache.get", "novarium:" + bookUrl);
      const resume = !seen || String(seen) === String(index);
      const response = await native("http", "post", bookUrl + "/progress", JSON.stringify({ index, title, resume, first: !seen }), headers, false, "");
      if (response?.statusCode !== 200) { reported = ""; return false; }
      await native("cache.set", "novarium:" + bookUrl, String(index));
      const { elsewhere } = typeof response.data === "string" ? JSON.parse(response.data) : response.data;
      if (elsewhere && told !== bookUrl + elsewhere) {
        told = bookUrl + elsewhere;
        await native("showLongToast", "上次读到「" + elsewhere + "」");
      }
    } catch { reported = ""; }
    return false;
  };
  const ready = () => native("CookieJar", false);
  if (window.flutter_inappwebview) ready();
  else window.addEventListener("flutterInAppWebViewPlatformReady", ready, { once: true });
})();
</script>`;
}
