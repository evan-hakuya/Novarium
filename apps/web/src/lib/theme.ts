import { useEffect, useState } from "react";

/** 主题：跟随浏览器，或所有者手动选的浅色、深色。 */
export type Theme = "system" | "light" | "dark";

// index.html 里的内联脚本在 React 渲染前按同样的键与规则应用主题，并负责跟随系统时的实时切换；改动时两处一起改。
const KEY = "theme";

function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system"; // 浏览器禁用存储时
  }
}

function apply(theme: Theme) {
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", theme === "dark" || (theme === "system" && systemDark));
}

/** 当前主题与设置函数。选择保存在 localStorage；存储不可用时只在本次页面生效。 */
export function useTheme() {
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => {
    apply(theme);
    try {
      if (theme === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, theme);
    } catch {
      // 存储不可用：主题仍然生效，只是刷新后不保留。
    }
  }, [theme]);
  return [theme, setTheme] as const;
}
