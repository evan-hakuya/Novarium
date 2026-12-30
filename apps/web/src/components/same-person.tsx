import { useEffect, useId, useRef, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { MAX_NAME_CHARS, namesFor, type Alias, type Ambiguous, type Group } from "@/lib/same-person";
import { cn } from "@/lib/utils";

const num = (n: number) => n.toLocaleString("zh-CN");

interface Props {
  disabled: boolean;
  /** 是不是别人的名字，没勾选的也算。 */
  isTaken: (group: Group, chosen: Alias[], name: string) => boolean;
  /** 合并勾选的；没勾选的记为不是同一个人，AI 找到的除外。 */
  onMerge: (group: Group, chosen: Alias[], name: string) => void;
  onApart: (group: Group) => void;
}

/** 名单上方的「N 个角色可能还有别的叫法」（ADR 0017）。处理完就消失。 */
export function SamePerson({
  groups,
  ambiguous,
  open,
  onOpenChange,
  onMerge,
  onApart,
  onDismiss,
  ...props
}: Props & { groups: Group[]; ambiguous: Ambiguous[]; open: boolean; onOpenChange: (open: boolean) => void; onDismiss: (name: Ambiguous) => void }) {
  const toggle = useRef<HTMLButtonElement>(null);
  if (groups.length + ambiguous.length === 0) return null;
  // 处理完的一组会消失，焦点先移到标题上。不滚动，免得连着处理时页面跳回去。
  const keepFocus = () => toggle.current?.focus({ preventScroll: true });
  return (
    <section aria-label="可能是同一个人" className="rounded-xl border">
      <button
        ref={toggle}
        type="button"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        className="flex w-full items-center gap-1 rounded-xl px-3 py-2.5 text-left text-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-3"
      >
        <ChevronRightIcon aria-hidden className={cn("size-4 shrink-0 transition-transform", open && "rotate-90")} />
        {[groups.length > 0 && `${groups.length} 个角色可能还有别的叫法`, ambiguous.length > 0 && `${ambiguous.length} 个叫法可能指不同的角色`].filter(Boolean).join("，")}
      </button>
      {open && (
        <ul className="divide-y border-t">
          {groups.map((group) => (
            <GroupRow
              key={group.to.main}
              group={group}
              {...props}
              onMerge={(...args) => {
                keepFocus();
                onMerge(...args);
              }}
              onApart={(g) => {
                keepFocus();
                onApart(g);
              }}
            />
          ))}
          {ambiguous.map((name) => (
            <AmbiguousRow
              key={name.word}
              name={name}
              disabled={props.disabled}
              onDismiss={() => {
                keepFocus();
                onDismiss(name);
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

const Count = ({ n }: { n: number }) => <span className="text-xs text-muted-foreground tabular-nums">{num(n)} 次</span>;
/** 规则已经认出是同一个人的，一起合并。 */
const Together = ({ alias: { together } }: { alias: Alias }) => together && <span className="text-xs text-muted-foreground">连同{together.map((a) => a.person.name).join("、")}</span>;
const Unlisted = () => <Badge variant="outline">名单里没有</Badge>;

/** 一句原文，两个名字写深一点。 */
const Quote = ({ a, b, quote }: NonNullable<Alias["found"]>) => (
  <>
    「…
    {quote.split(new RegExp(`(${[a, b].sort((x, y) => y.length - x.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`)).map((part, i) =>
      part === a || part === b ? (
        <span key={i} className="font-medium text-foreground">
          {part}
        </span>
      ) : (
        part
      ),
    )}
    …」
  </>
);

/** 有时指不同的人的叫法：合并是整个词一起并，所以只提醒。 */
function AmbiguousRow({ name: { word, mergedInto, options }, disabled, onDismiss }: { name: Ambiguous; disabled: boolean; onDismiss: () => void }) {
  return (
    <li aria-label={`${word}可能指不同的角色`} className="flex flex-col gap-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span>「{word}」可能指不同的角色</span>
        <Button size="xs" variant="ghost" className="pointer-coarse:h-11" disabled={disabled} onClick={onDismiss}>
          不再提示
        </Button>
      </div>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Badge variant="secondary">AI</Badge>
        {mergedInto ? `已经合并进「${mergedInto.name}」，不合适时可以在「出场」里点开它拆出来。` : "合并会把这个叫法全部算给一个人，请先核对。"}
      </p>
      <ul className="flex flex-col gap-1.5">
        {options.map(({ person, name, quote }) => (
          <li key={person.main} className="text-xs wrap-anywhere text-muted-foreground">
            <span className="text-sm text-foreground">{person.name}</span> <Quote a={word} b={name} quote={quote} />
          </li>
        ))}
      </ul>
    </li>
  );
}

/** 一个角色：只有一个叫法时写成一句话，多个时按原因归类、逐个勾选。AI 找到的默认不勾，每个附一句原文。 */
function GroupRow({ group, disabled, isTaken, onMerge, onApart }: Props & { group: Group }) {
  const { to, aliases } = group;
  /** 点过勾选框的：规则找到的默认勾，AI 找到的默认不勾。 */
  const [flipped, setFlipped] = useState<string[]>([]);
  const [first] = aliases;
  const many = aliases.length > 1;
  /** 要先勾选的那个叫法：原文说的是它。 */
  const blocker = (a: Alias): Alias | undefined => aliases.find((x) => x.person.main === a.via?.main && isOff(x));
  const isOff = (a: Alias): boolean => many && (flipped.includes(a.person.main) !== !!a.found || !!blocker(a));
  const chosen = aliases.filter((a) => !isOff(a));
  const byRules = aliases.filter((a) => !a.found);
  const byAi = aliases.filter((a) => a.found);
  const reasons = [...new Set(byRules.map((a) => a.reason))];
  const box = (a: Alias) => {
    const { main, name, total } = a.person;
    const first = blocker(a);
    return (
      <label key={main} className={cn("flex w-fit cursor-pointer flex-wrap items-center gap-x-2 rounded-lg border px-2.5 py-1 has-focus-visible:ring-2 has-focus-visible:ring-ring pointer-coarse:min-h-11", isOff(a) && "border-dashed")}>
        <Checkbox checked={!isOff(a)} disabled={!!first} onCheckedChange={() => setFlipped(flipped.includes(main) ? flipped.filter((m) => m !== main) : [...flipped, main])} />
        <span className={cn("transition-opacity", isOff(a) && !a.found && "opacity-50")}>{name}</span>
        <Count n={total} />
        <Together alias={a} />
        {a.unlisted && <Unlisted />}
        {first && <span className="text-xs text-muted-foreground">先勾选「{first.person.name}」</span>}
      </label>
    );
  };
  return (
    <li aria-label={many ? to.name : `${first!.person.name}和${to.name}`} className="flex flex-col gap-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {many ? (
          <span>
            <span className="font-medium">{to.name}</span> <Count n={to.total} />
          </span>
        ) : (
          <span>
            「{first!.person.name}」<Count n={first!.person.total} /> <Together alias={first!} /> {first!.unlisted && <Unlisted />} 和「{to.name}」<Count n={to.total} />
          </span>
        )}
        <Actions
          to={to.name}
          count={many ? chosen.length : null}
          names={namesFor(to, chosen)}
          disabled={disabled}
          isTaken={(name) => isTaken(group, chosen, name)}
          onMerge={(name) => onMerge(group, chosen, name)}
          onApart={() => onApart(group)}
        />
      </div>
      {many ? (
        <div className="flex flex-col gap-3">
          {reasons.map((reason) => (
            <div key={reason} role="group" aria-label={reason} className="flex flex-col gap-1.5">
              <p className="text-xs text-muted-foreground">{reason}</p>
              <div className="flex flex-wrap gap-2">{byRules.filter((a) => a.reason === reason).map(box)}</div>
            </div>
          ))}
          {byAi.length > 0 && (
            <div role="group" aria-label="AI 根据原文判断" className="flex flex-col gap-1.5">
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Badge variant="secondary">AI</Badge> 根据原文判断，请核对后勾选。
              </p>
              <ul className="flex flex-col gap-x-4 gap-y-2 sm:grid sm:grid-cols-[fit-content(24rem)_1fr] sm:items-center">
                {byAi.map((a) => (
                  <li key={a.person.main} className="flex flex-col gap-1 sm:contents">
                    {box(a)}
                    <span className="min-w-0 text-xs wrap-anywhere text-muted-foreground max-sm:pl-1">
                      <Quote {...a.found!} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : first!.found ? (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Badge variant="secondary">AI</Badge>
          <span className="min-w-0 pt-0.5 wrap-anywhere">
            <Quote {...first!.found} />
          </span>
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">{reasons[0]}</p>
      )}
      {chosen.length > 0 && byRules.some(isOff) && <p className="text-xs text-muted-foreground">合并后，没勾选的会记为不是同一个人，不再提示{byAi.length > 0 && "；AI 找到的除外"}。</p>}
    </li>
  );
}

/** 「合并」直接用第一个名字；旁边的箭头悬停或点开，改用别的名字。count 是要合并几个叫法，只有一个叫法时为 null。 */
function Actions({
  to,
  count,
  names,
  disabled: busy,
  isTaken,
  onMerge,
  onApart,
}: {
  to: string;
  count: number | null;
  names: string[];
  disabled: boolean;
  isTaken: (name: string) => boolean;
  onMerge: (name: string) => void;
  onApart: () => void;
}) {
  const disabled = busy || count === 0;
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
          {count === null ? "合并" : `合并 ${count} 个`}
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
            aria-label={`选择「${to}」合并后的名字`}
            aria-expanded={open}
            aria-controls={menuId}
            disabled={disabled}
            className={cn(tall, "rounded-l-none border-l-0 px-1 pointer-coarse:w-11")}
            onClick={() => setOpen(!open)}
          >
            <ChevronDownIcon aria-hidden />
          </Button>
          {/* pt-1 让鼠标从箭头移到菜单时不离开悬停区域。窄屏上按钮在左边，菜单向右展开。 */}
          <div id={menuId} className={cn("absolute top-full z-20 pt-1 group-hover/as:visible max-sm:left-0 max-sm:-translate-x-12 sm:right-0", open ? "visible" : "invisible", disabled && "hidden")}>
            <div className="flex max-h-80 w-max max-w-[80vw] flex-col overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-md">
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
      <Button size="xs" variant="ghost" className={tall} disabled={busy} onClick={onApart}>
        {count === null ? "不是" : "都不是"}
      </Button>
    </div>
  );
}
