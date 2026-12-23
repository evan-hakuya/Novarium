import { useEffect, type RefObject } from "react";

/**
 * 固定栏的实际高度写进 CSS 变量 name。默认 --phone-bar-h：手机底栏（原因文字会折行），页面底部留出同样的空白，
 * 章节翻页栏停在它上方；--edit-bar-h：宽屏吸顶的编辑工具栏，跳转时停在它下方（#255）；--phone-edit-bar-h：手机吸顶的编辑小栏，同上（#425）。
 * key 变化时重新挂上（栏出现或消失时）；key 为假时不写（栏不在）。
 * 栏只在部分宽度下固定（如重新整理页的底栏宽屏时是普通一行）：不固定时不写，否则章节翻页栏会白白抬高。
 */
export function useBarHeight(ref: RefObject<HTMLElement | null>, key: unknown, name = "--phone-bar-h") {
  useEffect(() => {
    const bar = ref.current;
    if (!bar || !key) return;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => {
      const position = getComputedStyle(bar).position;
      if (position === "fixed" || position === "sticky") root.setProperty(name, `${bar.offsetHeight}px`);
      else root.removeProperty(name);
    });
    // 看边框盒：切到固定时加了内边距和上边框，也和写进去的 offsetHeight 一致。
    observer.observe(bar, { box: "border-box" });
    return () => {
      observer.disconnect();
      root.removeProperty(name);
    };
  }, [ref, key, name]);
}
