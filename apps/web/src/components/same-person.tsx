import { useEffect, useId, useRef, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_NAME_CHARS, type Pair } from "@/lib/same-person";
import { cn } from "@/lib/utils";

const num = (n: number) => n.toLocaleString("zh-CN");

/** 名单上方的「N 组名字可能是同一个人」（ADR 0017）。处理完就消失。 */
export function SamePerson({ pairs, disabled, isTaken, onMerge, onApart }: { pairs: Pair[]; disabled: boolean; /** 是不是另一行的名字。 */ isTaken: (pair: Pair, name: string) => boolean; onMerge: (pair: Pair, name: string) => void; onApart: (pair: Pair) => void }) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  if (pairs.length === 0) return null;
  // 处理完的一组会消失，焦点先移到标题上。不滚动，免得连着处理时页面跳回去。
  const keepFocus = () => toggle.current?.focus({ preventScroll: true });
  return (
    <section aria-label="可能是同一个人" className="rounded-xl border">
      <button
        ref={toggle}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-1 rounded-xl px-3 py-2.5 text-left text-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-3"
      >
        <ChevronRightIcon aria-hidden className={cn("size-4 shrink-0 transition-transform", open && "rotate-90")} />
        {pairs.length} 组名字可能是同一个人
      </button>
      {open && (
        <ul className="divide-y border-t">
          {pairs.map((pair) => (
            <li key={`${pair.from.main}\n${pair.to.main}`} aria-label={`${pair.from.name}和${pair.to.name}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 text-sm">
              <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
                <span>
                  「{pair.from.name}」<Count n={pair.from.total} /> 和「{pair.to.name}」<Count n={pair.to.total} />
                </span>
                <span className="text-xs text-muted-foreground">{pair.reason}</span>
              </div>
              <Actions
                pair={pair}
                disabled={disabled}
                isTaken={(name) => isTaken(pair, name)}
                onMerge={(name) => {
                  keepFocus();
                  onMerge(pair, name);
                }}
                onApart={() => {
                  keepFocus();
                  onApart(pair);
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const Count = ({ n }: { n: number }) => <span className="text-xs text-muted-foreground tabular-nums">{num(n)} 次</span>;

/** 「合并」直接用第一个名字；旁边的箭头悬停或点开，改用别的名字。 */
function Actions({ pair: { from, to, names }, disabled, isTaken, onMerge, onApart }: { pair: Pair; disabled: boolean; isTaken: (name: string) => boolean; onMerge: (name: string) => void; onApart: () => void }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState<string | null>(null);
  const arrow = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  // Safari 点按钮不会让它得到焦点，只靠 onBlur 收不起来。
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !menu.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  const tall = "pointer-coarse:h-11";
  // transition-colors：默认的过渡带上 visibility，收起时文字会比底板晚消失。
  const item = cn(buttonVariants({ variant: "ghost", size: "sm" }), "justify-start transition-colors pointer-coarse:h-11");
  if (custom !== null) {
    const taken = isTaken(custom.trim());
    const cancel = () => {
      setCustom(null);
      requestAnimationFrame(() => arrow.current?.focus());
    };
    return (
      <form
        className="flex max-w-full flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (custom.trim() && !taken && !disabled) onMerge(custom.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) cancel();
        }}
      >
        <Input autoFocus aria-label="合并后显示的名字" placeholder="合并后显示的名字" maxLength={MAX_NAME_CHARS} value={custom} onChange={(e) => setCustom(e.target.value)} className="h-7 w-40 pointer-coarse:h-11" />
        <Button type="submit" size="xs" variant="outline" className={tall} disabled={!custom.trim() || taken || disabled}>
          合并
        </Button>
        <Button type="button" size="xs" variant="ghost" className={tall} onClick={cancel}>
          取消
        </Button>
        {taken && (
          <p role="alert" className="basis-full text-xs text-destructive">
            「{custom.trim()}」是名单里另一个人的名字。
          </p>
        )}
      </form>
    );
  }
  return (
    <div className="flex shrink-0 items-center gap-2">
      <div className="flex">
        <Button size="xs" variant="outline" className={cn(tall, "rounded-r-none")} disabled={disabled} onClick={() => onMerge(names[0]!)}>
          合并
        </Button>
        <div
          ref={menu}
          className="group/as relative"
          onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || !open) return;
            setOpen(false);
            arrow.current?.focus();
          }}
        >
          <Button
            ref={arrow}
            size="xs"
            variant="outline"
            aria-label={`选择「${from.name}」和「${to.name}」合并后的名字`}
            aria-expanded={open}
            aria-controls={menuId}
            disabled={disabled}
            className={cn(tall, "rounded-l-none border-l-0 px-1 pointer-coarse:w-11")}
            onClick={() => setOpen(!open)}
          >
            <ChevronDownIcon aria-hidden />
          </Button>
          {/* pt-1 让鼠标从箭头移到菜单时不离开悬停区域。窄屏上按钮在左边，菜单向右展开。 */}
          <div id={menuId} className={cn("absolute top-full z-20 pt-1 group-hover/as:visible max-sm:left-0 max-sm:-translate-x-12 sm:right-0", open ? "visible" : "invisible")}>
            <div className="flex w-max max-w-[80vw] flex-col rounded-lg border bg-popover p-1 text-popover-foreground shadow-md">
              {names.map((name) => (
                <button key={name} type="button" className={item} disabled={disabled} onClick={() => onMerge(name)}>
                  合并为「{name}」
                </button>
              ))}
              <button
                type="button"
                className={item}
                onClick={() => {
                  setOpen(false);
                  setCustom(names[0]!);
                }}
              >
                自定义…
              </button>
            </div>
          </div>
        </div>
      </div>
      <Button size="xs" variant="ghost" className={tall} disabled={disabled} onClick={onApart}>
        不是
      </Button>
    </div>
  );
}
