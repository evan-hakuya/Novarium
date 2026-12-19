import { notePattern } from "@novarium/core/note";
import { Popover } from "radix-ui";
import { Fragment, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

// 与书源的「朱印注」同色（apps/server/src/notes.ts）。
const SEAL = "#B23A2A";

/** 文字里有几个注脚：分段渲染时用来接着编号。 */
// 半截或残缺的标签（分页硬切、手动改坏）不算。
export const noteCount = (text: string) => (text.includes("<note>") ? (text.match(notePattern()) ?? []).length : 0);

/** 朱印「注」：红底白字的上标小方块。 */
function Seal() {
  return (
    <span
      aria-hidden
      className="relative -top-[0.45em] mx-px inline-flex size-[1.3em] items-center justify-center rounded-[3px] text-[0.7em] leading-none font-bold text-white"
      style={{ background: SEAL }}
    >
      注
    </span>
  );
}

/**
 * 注脚标记（#367）：桌面悬停打开注释，点一下固定；触屏点开；Esc 或点别处关闭。
 * hit 是注释里要标出的位置（搜索命中在注释里）：标记标黄，气泡一开始就打开。
 */
export function Note({ n, note, hit }: { n: number; note: string; hit?: { start: number; end: number } }) {
  const [open, setOpen] = useState(!!hit);
  // 搜索打开的气泡算固定：鼠标经过再离开不关掉。
  const pinned = useRef(!!hit);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hover = (next: boolean) => (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse" || pinned.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(next), next ? 200 : 150);
  };
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        pinned.current = o;
        setOpen(o);
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          // 读屏聚焦时直接读出注释，不必打开气泡。
          aria-label={`注 ${n}：${note}`}
          data-highlight={hit ? "" : undefined}
          onPointerEnter={hover(true)}
          onPointerLeave={hover(false)}
          onClick={(e) => {
            // 悬停已经打开时，点一下是固定，不是关掉。
            if (open && !pinned.current) {
              e.preventDefault();
              clearTimeout(timer.current);
              pinned.current = true;
            }
          }}
          className={cn(
            "rounded-sm align-baseline outline-none focus-visible:ring-3 focus-visible:ring-ring/50 md:scroll-mt-[calc(var(--edit-bar-h,0px)+1rem)] pointer-coarse:px-1",
            hit && "bg-amber-200 dark:bg-amber-500/40",
          )}
        >
          <Seal />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          sideOffset={6}
          collisionPadding={12}
          onPointerEnter={hover(true)}
          onPointerLeave={hover(false)}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="z-50 max-w-[min(20rem,calc(100vw-24px))] rounded-xl border bg-popover p-3 text-sm leading-6 whitespace-pre-wrap text-popover-foreground shadow-lg"
        >
          <div className="mb-1 text-xs font-medium text-[#B23A2A] dark:text-[#E58B76]">注 {n}</div>
          <p>
            {hit ? (
              <>
                {note.slice(0, hit.start)}
                <mark className="rounded-sm bg-amber-200 px-0.5 text-foreground dark:bg-amber-500/40">{note.slice(hit.start, hit.end)}</mark>
                {note.slice(hit.end)}
              </>
            ) : (
              note
            )}
          </p>
          <Popover.Arrow className="fill-popover" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * 把文字里的 `<note>…</note>` 换成注脚标记，其他文字原样输出。base 是这段之前本章已有几个注，用来接着编号。
 * still：编辑模式下只显示标记，点段落仍是修改这一段。
 */
export function withNotes(text: string, base = 0, still = false): ReactNode {
  if (!text.includes("<note>")) return text;
  const out: ReactNode[] = [];
  let last = 0;
  let n = base;
  for (const m of text.matchAll(notePattern())) {
    if (m.index > last) out.push(text.slice(last, m.index));
    n++;
    out.push(
      still ? (
        // 编辑模式的段落是按钮，标记 aria-hidden，注释文字给读屏。
        <Fragment key={m.index}>
          <Seal />
          <span className="sr-only">（注：{m[1]}）</span>
        </Fragment>
      ) : (
        <Note key={m.index} n={n} note={m[1]!} />
      ),
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** pos 落在哪个注脚里：返回这个注脚在 text 中的范围（整个标签）与注释文字的起点；不在注脚里时为 null。 */
export function noteAt(text: string, pos: number): { start: number; end: number; inner: number } | null {
  for (const m of text.matchAll(notePattern())) {
    const inner = m.index + "<note>".length;
    if (pos >= inner && pos < inner + m[1]!.length) return { start: m.index, end: m.index + m[0].length, inner };
    if (m.index > pos) break;
  }
  return null;
}
