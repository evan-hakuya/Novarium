import { useEffect, type RefObject } from "react";

/**
 * 手机底栏的实际高度（原因文字会折行）写进 --phone-bar-h：页面底部留出同样的空白，章节翻页栏停在它上方。
 * key 变化时重新挂上（底栏出现或消失时）。
 */
export function usePhoneBarHeight(ref: RefObject<HTMLElement | null>, key: unknown) {
  useEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => root.setProperty("--phone-bar-h", `${bar.offsetHeight}px`));
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.removeProperty("--phone-bar-h");
    };
  }, [ref, key]);
}
