import { useEffect, useRef, useState } from "react";

/** 元素内容的宽度，随它变化。量到之前是 initial。 */
export function useWidth(initial = 0) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(initial);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}
