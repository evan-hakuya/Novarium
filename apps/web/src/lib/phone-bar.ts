import { useEffect, type RefObject } from "react";

/**
 * 固定栏的实际高度写进 CSS 变量 name。默认 --phone-bar-h：手机底栏（原因文字会折行），页面底部留出同样的空白，
 * 章节翻页栏停在它上方；--edit-bar-h：宽屏吸顶的编辑工具栏，跳转时停在它下方（#255）。
 * key 变化时重新挂上（栏出现或消失时）；key 为假时不写（栏不在或不固定）。
 */
export function usePhoneBarHeight(ref: RefObject<HTMLElement | null>, key: unknown, name = "--phone-bar-h") {
  useEffect(() => {
    const bar = ref.current;
    if (!bar || !key) return;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => root.setProperty(name, `${bar.offsetHeight}px`));
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.removeProperty(name);
    };
  }, [ref, key, name]);
}
