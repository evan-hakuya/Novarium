import { Hono } from "hono";
import { mapNotes } from "@novarium/core/note";

/** 书源注脚图标的路径前缀（#366）。不需要访问令牌：图标是公开的静态图。 */
export const NOTE_ICON_BASE = "/api/note-icons";

const RED = "#B23A2A";
// 「注」的笔画（32×32），圆头描边，不依赖设备字体。
const ZHU = "M7 8l2 1.5M6.5 13.5l2 1.5M6.5 24L10 18.5M18.5 5.5l2 2M13.5 10.5h12M14.5 16.5h10M19.5 10.5v13M12.5 23.5h14";
const strokes = (d: string, color: string, extra = "") =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"${extra}/>`;
const svg = (body: string, w = 32, h = 32) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w * 3}" height="${h * 3}">${body}</svg>`;
const seal = `<rect width="32" height="32" rx="7" fill="${RED}"/>${strokes(ZHU, "#fff")}`;

/** 书源下拉框的选项与图标。「文字」没有图标，注脚写成「〔注：…〕」。 */
export const NOTE_STYLES = { 朱印注: "A", 朱圈注: "B", "朱印※": "C", 上标圆点: "D" } as const;
export const NOTE_STYLE_TEXT = "文字";

const ICONS: Record<string, string> = {
  A: svg(seal),
  B: svg(`<circle cx="16" cy="16" r="14.5" fill="#fff" stroke="${RED}" stroke-width="3"/>${strokes(ZHU, RED, ' transform="translate(16 16) scale(.74) translate(-16.5 -15)"')}`),
  C: svg(
    `<rect width="32" height="32" rx="7" fill="${RED}"/>${strokes("M10 10l12 12M22 10L10 22", "#fff")}` +
      [[16, 6.5], [16, 25.5], [6.5, 16], [25.5, 16]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.7" fill="#fff"/>`).join(""),
  ),
  D: svg(`<circle cx="16" cy="11" r="10" fill="${RED}"/>${strokes(ZHU, "#fff", ' transform="translate(16 11) scale(.55) translate(-16.5 -15)" stroke-width="3.4"')}`),
  // 章末注释列表上方的分隔线，中间是朱印「注」
  divider: svg(`<path d="M0 24h276M324 24h276" stroke="${RED}" stroke-opacity=".45" stroke-width="2"/><g transform="translate(284 8)">${seal}</g>`, 600, 48),
};
// 轻悦时光把行内图片缩放到固定大小：画布四周加边距，图形显示为 75%（As…Ds）
for (const k of Object.values(NOTE_STYLES)) ICONS[`${k}s`] = ICONS[k]!.replace('viewBox="0 0 32 32"', 'viewBox="-5.333 -5.333 42.667 42.667"');

export function createNoteIconRoutes() {
  const app = new Hono();
  app.get("/*", (c) => {
    // reader 网页版请求图片时不去掉 `,{…}` 样式参数，这里自己去掉
    let name = new URL(c.req.url).pathname.slice(NOTE_ICON_BASE.length + 1);
    try {
      name = decodeURIComponent(name);
    } catch {
      return c.json({ error: "not_found" }, 404);
    }
    const key = name.split(",")[0]!.replace(/\.svg$/, "");
    const icon = Object.hasOwn(ICONS, key) ? ICONS[key] : undefined;
    if (!icon) return c.json({ error: "not_found" }, 404);
    return new Response(icon, {
      headers: {
        "content-type": "image/svg+xml",
        "cache-control": "public, max-age=86400",
        "content-security-policy": "default-src 'none'",
        "x-content-type-options": "nosniff",
      },
    });
  });
  return app;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * 书源正文里的注脚：写成 `<note>〔注：…〕</note>`，章末加分隔线与灰色的注释列表。
 * 书源的正文 JS 按所选样式把 `<note>` 换成图标；不执行 JS 的客户端去掉标签后仍是可读的「〔注：…〕」。
 */
export function notesForSource(content: string, origin: string): string {
  const notes: string[] = [];
  const body = mapNotes(content, (note) => {
    notes.push(note);
    return `<note>〔注：${note}〕</note>`;
  });
  if (notes.length === 0) return content;
  const list = notes.map((n, i) => `<p><font color="#8C8C8C">${i + 1}. ${escapeHtml(n)}</font></p>`).join("");
  return `${body.replace(/\n*$/, "")}\n<img src="${origin}${NOTE_ICON_BASE}/divider.svg,{'style':'full'}">\n<usehtml>${list}</usehtml>\n`;
}

/** 轻悦时光：注脚写成 `<note>编码后的文字</note>`，由书源 HTML 的 content() 按所选样式替换。编码后不含 <、' 与换行。 */
export const notesForQysg = (content: string) => mapNotes(content, (note) => `<note>${encodeURIComponent(note.replace(/\p{Cs}/gu, "\uFFFD")).replace(/'/g, "%27")}</note>`);

// 注释面板：固定砚灰配色，阅读的主题拿不到，深浅主题下都不刺眼（#366）
export const PANEL_HEAD =
  "<!doctype html><meta name=viewport content='width=device-width'><meta name=color-scheme content='only dark'>" +
  "<style>:root{color-scheme:only dark}body{font:18px/1.7 sans-serif;padding:1em 1.2em 1.4em;margin:0;background:#34312D;color:#E6E0D6}" +
  "b{display:block;color:#EB8A72;margin-bottom:.4em}</style><b>注释</b><div>";
const PANEL_CONFIG = { dialogHeight: -2, heightPercentage: 0.35, dismissOnTouchOutside: true, expandedCornersRadius: 24, backgroundDimAmount: 0.4 };

/** 书源的「注脚样式」下拉框（阅读 Sigma 在「登录」界面显示）。 */
export const NOTE_LOGIN_UI = JSON.stringify([
  { name: "注脚样式", type: "select", chars: [...Object.keys(NOTE_STYLES), NOTE_STYLE_TEXT], default: "朱印注" },
]);

/**
 * 正文规则：读出所选的注脚样式，把 `<note>〔注：…〕</note>` 换成可点的图标或文字。
 * 点击图标用 java.showBrowser 打开底部面板。面板内容与配置都经 encodeURIComponent（再把 ' 编码）放进 click，
 * 注释里的引号、反斜杠、尖括号与换行都不会截断 <img> 或 JS。读不到选项的客户端（如 reader 网页版）按朱印注。
 */
export function noteContentRule(origin: string): string {
  const config = encodeURIComponent(JSON.stringify(PANEL_CONFIG)).replace(/'/g, "%27");
  return `$.content@js:
var O = ${JSON.stringify(origin)};
var s = '朱印注';
try { var m = source.getLoginInfoMap(); if (m && m.get('注脚样式')) s = String(m.get('注脚样式')); } catch (e) {}
var k = ${JSON.stringify(NOTE_STYLES)}[s] || 'A';
var enc = function (x) { return encodeURIComponent(x).replace(/'/g, '%27'); };
String(result).replace(/<note>〔注：([\\s\\S]*?)〕<\\/note>/g, function (_, t) {
  if (s == '${NOTE_STYLE_TEXT}') return '〔注：' + t + '〕';
  var html = ${JSON.stringify(PANEL_HEAD)} + t.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</div>';
  return '<img src="' + O + '${NOTE_ICON_BASE}/' + k + '.svg,{"style":"text","click":"java.showBrowser(\\'' + O + '\\',decodeURIComponent(\\'' + enc(html) + '\\'),null,decodeURIComponent(\\'${config}\\'))"}">';
});`;
}
