import { useEffect, useState } from "react";

/** 主题：跟随浏览器，或所有者手动选的浅色、深色。 */
export type Theme = "system" | "light" | "dark";

// index.html 里的内联脚本在 React 渲染前按同样的键与规则应用主题，改动时两处一起改。
const KEY = "theme";
const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

function readTheme(): Theme {
  const saved = localStorage.getItem(KEY);
  return saved === "light" || saved === "dark" ? saved : "system";
}

function apply(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark" || (theme === "system" && darkQuery().matches));
}

/** 当前主题与设置函数。选择保存在 localStorage；跟随系统时浏览器切换深浅色，页面跟着变。 */
export function useTheme() {
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => {
    apply(theme);
    if (theme === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
    if (theme !== "system") return;
    const query = darkQuery();
    const onChange = () => apply("system");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [theme]);
  return [theme, setTheme] as const;
}
