import { useEffect, useRef, useState, type RefObject } from "react";

type Selection = ReadonlySet<string> | null;

/**
 * 书库里用鼠标拖方框选书，以及点空白清空勾选（#463）。返回正在拖的方框。
 * list 是书的列表，每本书的元素带 data-book；空白是列表里书以外的地方和包着列表的各层元素。
 * selected 为 null 表示不在选择模式：这时只能从空白处开始拖，从书上拖是浏览器自己的拖动链接。
 * onSelect 在拖动中实时调用，作废时还原成拖之前的；onDone 只在拖完松手时调用，参数是最后的勾选。
 * - 框里的书全都已勾选时取消勾选，否则全部勾选；方框缩小时，离开的书恢复原样。
 * - 触屏不接管，拖动留给页面滚动。
 */
export function useMarquee(list: RefObject<HTMLElement | null>, selected: Selection, { onSelect, onDone, onBlank }: { onSelect: (next: Selection) => void; onDone: (next: ReadonlySet<string>) => void; onBlank: () => void }) {
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const latest = useRef({ selected, onSelect, onDone, onBlank });
  useEffect(() => {
    latest.current = { selected, onSelect, onDone, onBlank };
  });
  useEffect(() => {
    let stop: (() => void) | null = null;
    const down = (e: PointerEvent) => {
      const target = e.target as Element;
      const root = document.documentElement;
      // 点在页面滚动条上时，目标是 html，位置在可视宽度以外。
      if (!list.current || e.pointerType !== "mouse" || e.button !== 0 || e.clientX >= root.clientWidth) return;
      const before = latest.current.selected;
      const inList = list.current.contains(target);
      const blank = inList ? !target.closest("[data-book]") : target.contains(list.current);
      if (!blank && !(inList && before)) return;
      stop?.();
      const base = before ?? new Set<string>();
      const start = { x: e.pageX, y: e.pageY };
      const at = { x: e.clientX, y: e.clientY };
      let state: "pressed" | "dragging" | "cancelled" = "pressed";
      let frame = 0;
      let touched = "";
      let next: ReadonlySet<string> = base;
      let scrolled = scrollY;
      const update = () => {
        const [x, y] = [at.x + scrollX, at.y + scrollY];
        const [left, top] = [Math.max(0, Math.min(x, start.x)), Math.max(0, Math.min(y, start.y))];
        const [right, bottom] = [Math.max(x, start.x), Math.max(y, start.y)];
        // 方框不超出页面，免得拖到边缘时把页面撑大。
        setBox({ left, top, width: Math.min(right, root.clientWidth - 1) - left, height: Math.min(bottom, root.scrollHeight - 1) - top });
        const inside = [...(list.current?.querySelectorAll<HTMLElement>("[data-book]") ?? [])]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.left + scrollX < right && r.right + scrollX > left && r.top + scrollY < bottom && r.bottom + scrollY > top;
          })
          .map((el) => el.dataset.book!);
        if (inside.join() === touched) return;
        touched = inside.join();
        const removing = inside.length > 0 && inside.every((id) => base.has(id));
        next = new Set(removing ? [...base].filter((id) => !inside.includes(id)) : [...base, ...inside]);
        latest.current.onSelect(next);
      };
      const tick = () => {
        // 靠近上下边缘时自动滚动，越近越快；底部留出批量操作栏的高度。
        const [up, down] = [60 - at.y, at.y - (innerHeight - 100)];
        if (up > 0) scrollBy(0, -Math.min(up, 60) / 4);
        else if (down > 0) scrollBy(0, Math.min(down, 100) / 5);
        // 拖动中用滚轮滚动，方框也要跟上。
        if (scrollY !== scrolled) update();
        scrolled = scrollY;
        frame = requestAnimationFrame(tick);
      };
      const move = (ev: PointerEvent) => {
        [at.x, at.y] = [ev.clientX, ev.clientY];
        if (state === "cancelled") return;
        if (state === "pressed") {
          if (Math.hypot(ev.pageX - start.x, ev.pageY - start.y) < 6) return;
          state = "dragging";
          frame = requestAnimationFrame(tick);
        }
        update();
      };
      const cancel = () => {
        if (state === "dragging") latest.current.onSelect(before);
        state = "cancelled";
        cancelAnimationFrame(frame);
        setBox(null);
      };
      const up = () => {
        if (state === "pressed") {
          if (blank && before) latest.current.onBlank();
        } else {
          if (state === "dragging") latest.current.onDone(next);
          // 拖完或按 Esc 作废后松手，浏览器还会发一次点击，不能再切换那本书。
          const swallow = (ev: MouseEvent) => {
            // 键盘触发的点击 detail 为 0，不拦。
            if (ev.detail === 0) return;
            ev.preventDefault();
            ev.stopPropagation();
          };
          addEventListener("click", swallow, true);
          setTimeout(() => removeEventListener("click", swallow, true));
        }
        stop?.();
      };
      const abort = (ev: Event) => {
        // 捕获阶段也会收到页面里元素的 blur，只认窗口自己的。
        if (ev.type === "blur" && ev.target !== window) return;
        cancel();
        stop?.();
      };
      const key = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || state !== "dragging") return;
        // 只作废这次拖动，不再当作清空勾选。
        ev.stopImmediatePropagation();
        cancel();
      };
      const block = (ev: Event) => ev.preventDefault();
      const events = [["pointermove", move], ["pointerup", up], ["pointercancel", abort], ["contextmenu", abort], ["blur", abort], ["keydown", key], ["selectstart", block], ["dragstart", block]] as [string, EventListener][];
      for (const [name, fn] of events) addEventListener(name, fn, true);
      stop = () => {
        for (const [name, fn] of events) removeEventListener(name, fn, true);
        cancelAnimationFrame(frame);
        setBox(null);
        stop = null;
      };
    };
    addEventListener("pointerdown", down);
    return () => {
      removeEventListener("pointerdown", down);
      stop?.();
    };
  }, [list]);
  return box && <div aria-hidden data-marquee className="pointer-events-none absolute z-10 rounded-sm border border-primary bg-primary/15" style={box} />;
}
