import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { BookDetail } from "@/api/books";
import { ChapterLink } from "@/components/chapter-link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { Person } from "@/lib/people";
import { circles, fit, involves, RELATED, spread, strongest, type Box, type Relation } from "@/lib/relations";
import { useWidth } from "@/lib/use-width";
import { cn } from "@/lib/utils";

/** 窄于这个宽度按手机画：人少一些，点小一些。 */
const NARROW = 500;
const SHOWN_NARROW = 14;
/** 选中一个人时，另外画出和他同段最多的几条连线。 */
const MORE_LINES = 10;
const num = (n: number) => n.toLocaleString("zh-CN");
const EASE = "transition-opacity duration-200 motion-reduce:transition-none";

/** 地址里的状态：选中的人、点开的一对（都用已经出现的真名）、不看出现最多的人。 */
export interface RelationSearch {
  name?: string;
  pair?: string;
  rest?: true;
}

const pairKey = (people: Person[], r: Relation) => `${people[r.a]!.words[0]}\n${people[r.b]!.words[0]}`;
/** 切换「显示全书」或读到后面时，两人的先后和第一个名字都可能变，所以按任一名字、不分先后来认。 */
function isPair(people: Person[], r: Relation, key = ""): boolean {
  const [one, two] = key.split("\n");
  const has = (i: number, word?: string) => word !== undefined && people[i]!.words.includes(word);
  return (has(r.a, one) && has(r.b, two)) || (has(r.a, two) && has(r.b, one));
}

/** 角色关系图（ADR 0018）：谁常和谁在同一段里出现。people 按出现次数排，relations 按紧密程度排，不能是空的。 */
export function RelationGraph({
  bookId,
  people,
  relations,
  chapters,
  search,
  setSearch,
}: {
  bookId: string;
  people: Person[];
  relations: Relation[];
  chapters: BookDetail["chapters"];
  search: RelationSearch;
  setSearch: (next: RelationSearch) => void;
}) {
  const [ref, width] = useWidth();
  const narrow = width < NARROW;
  const height = narrow ? 460 : 520;
  const from = search.rest ? 1 : 0;
  const count = Math.min(people.length, from + (narrow ? SHOWN_NARROW : RELATED));
  const shown = useMemo(() => Array.from({ length: Math.max(0, count - from) }, (_, k) => from + k), [count, from]);
  const inside = useMemo(() => relations.filter((r) => r.a >= from && r.b < count), [relations, from, count]);
  const color = useMemo(() => circles(people.length, relations), [people, relations]);
  const edges = useMemo(() => strongest(inside, shown), [inside, shown]);
  const points = useMemo(() => spread(shown, edges, color), [shown, edges, color]);

  const at = search.name === undefined ? -1 : people.findIndex((p) => p.words.includes(search.name!));
  const picked = shown.includes(at) ? at : null;
  const list = useMemo(() => (picked === null ? inside : inside.filter((r) => involves(r, picked)).sort((x, y) => y.shared - x.shared)), [inside, picked]);
  const open = list.find((r) => isPair(people, r, search.pair)) ?? null;
  // 指着的一对优先，其次是点开的。
  const [pointed, setPointed] = useState<Relation | null>(null);
  const choose = (i: number | null) => {
    setPointed(null);
    setSearch({ name: i === null ? undefined : people[i]!.words[0], pair: undefined });
  };

  return (
    <div className="flex flex-col gap-3">
      <label className="flex w-fit items-center gap-2 text-sm pointer-coarse:min-h-11">
        <Checkbox
          checked={!!search.rest}
          onCheckedChange={(on) => {
            setPointed(null);
            setSearch({ rest: on === true || undefined, name: undefined, pair: undefined });
          }}
        />
        不看「{people[0]!.name}」
      </label>
      <div className="grid gap-x-6 gap-y-4 md:grid-cols-[minmax(0,1fr)_17rem]">
        <div ref={ref} className="min-w-0 overflow-hidden rounded-xl border" style={{ height }}>
          {width > 0 && (
            <StarMap
              {...{ people, shown, edges, color, points, picked, width, height, narrow }}
              more={picked === null ? [] : list.slice(0, MORE_LINES)}
              pair={pointed && list.includes(pointed) ? pointed : open}
              onPick={(i) => choose(i === picked ? null : i)}
            />
          )}
        </div>
        {/* 量到宽度才知道画几个人；先渲染的话，人数一变，点开的那一行就滚走了。 */}
        {width > 0 && (
          <RelationList
            {...{ bookId, people, chapters, color, list, picked, open, height }}
            onPoint={setPointed}
            onOpen={(r) => setSearch({ pair: r ? pairKey(people, r) : undefined })}
            onClear={() => choose(null)}
          />
        )}
      </div>
      <p className="text-xs text-muted-foreground">线越粗，两人越常在同一段里出现；圆越大，出现越多。颜色相同，这些角色常常同段出现，不代表阵营；红色是出现最多的人。</p>
    </div>
  );
}

const paint = (color: number) => `var(--relation-${color})`;

/** 点是按钮，线和星云画在下面的 SVG 里。 */
function StarMap({
  people,
  shown,
  edges,
  more,
  color,
  points,
  picked,
  pair,
  width,
  height,
  narrow,
  onPick,
}: {
  people: Person[];
  shown: number[];
  edges: Relation[];
  /** 选中的人的其他连线。 */
  more: Relation[];
  color: number[];
  points: ReturnType<typeof spread>;
  picked: number | null;
  /** 列表里指着或点开的一对，只突出这两个人。 */
  pair: Relation | null;
  width: number;
  height: number;
  narrow: boolean;
  onPick: (i: number) => void;
}) {
  const [over, setOver] = useState<number | null>(null);
  const size = useMemo(() => {
    const top = Math.max(...shown.map((i) => people[i]!.total));
    return new Map(shown.map((i) => [i, 7 + 17 * Math.sqrt(people[i]!.total / top)]));
  }, [people, shown]);
  const at = useMemo(() => {
    const box = (i: number): Box => {
      const dot = Math.max(size.get(i)!, 24);
      return { top: dot / 2, bottom: dot / 2 + 24, half: Math.min(96, people[i]!.name.length * 12.5) / 2 + 5 };
    };
    return fit(points, box, width, height);
  }, [points, people, size, width, height]);

  const focus = over !== null && shown.includes(over) ? over : picked;
  const lines = [...new Set([...edges, ...(focus === picked ? more : []), ...(pair ? [pair] : [])])];
  const isHot = (r: Relation) => (pair ? r === pair : focus !== null && involves(r, focus));
  const lit = new Set(lines.filter(isHot).flatMap((r) => [r.a, r.b]));
  const quiet = pair !== null || focus !== null;
  const isLit = (i: number) => !quiet || lit.has(i) || (!pair && i === focus);
  const same = (r: Relation) => color[r.a] === color[r.b];

  // 粗细：平时按紧密程度，从图里最弱的一对到最强的；选中一个人时按同段次数，和列表的横条一致。
  const values = edges.map((r) => r.closeness);
  const weakest = Math.min(...values);
  const range = Math.max(...values) - weakest || 1;
  const most = Math.max(...lines.filter((r) => focus !== null && involves(r, focus)).map((r) => r.shared), 1);
  const strength = (r: Relation) => (!pair && isHot(r) ? r.shared / most : Math.min(1, Math.max(0, (r.closeness - weakest) / range)));

  const path = (r: Relation) => {
    const [p, q] = [at.get(r.a)!, at.get(r.b)!];
    return `M${p.x} ${p.y}Q${(p.x + q.x) / 2 - (q.y - p.y) * 0.13} ${(p.y + q.y) / 2 + (q.x - p.x) * 0.13} ${q.x} ${q.y}`;
  };
  const stroke = (r: Relation) => {
    if (pair && isHot(r)) return same(r) ? paint(color[r.a]!) : "url(#relation-pair)";
    if (isHot(r)) return paint(color[focus!]!);
    return same(r) ? paint(color[r.a]!) : "var(--relation-line)";
  };
  const opacity = (r: Relation) => (!quiet ? 0.35 + 0.35 * strength(r) : !isHot(r) ? 0.08 : pair ? 1 : 0.45 + 0.35 * strength(r));

  return (
    <div role="group" aria-label="角色关系图" className="relative size-full" onPointerLeave={() => setOver(null)}>
      <svg aria-hidden width={width} height={height} className="absolute inset-0">
        <defs>
          <filter id="relation-mist" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation={narrow ? 16 : 24} />
          </filter>
          {pair && (
            <linearGradient id="relation-pair" gradientUnits="userSpaceOnUse" x1={at.get(pair.a)!.x} y1={at.get(pair.a)!.y} x2={at.get(pair.b)!.x} y2={at.get(pair.b)!.y}>
              <stop offset="0" stopColor={paint(color[pair.a]!)} />
              <stop offset="1" stopColor={paint(color[pair.b]!)} />
            </linearGradient>
          )}
        </defs>
        <g filter="url(#relation-mist)" className={EASE} opacity={quiet ? 0.06 : 0.18}>
          {edges.filter(same).map((r) => (
            <path key={`${r.a} ${r.b}`} d={path(r)} fill="none" stroke={paint(color[r.a]!)} strokeWidth={narrow ? 34 : 54} strokeLinecap="round" />
          ))}
          {shown.filter((i) => i > 0).map((i) => (
            <circle key={i} cx={at.get(i)!.x} cy={at.get(i)!.y} r={narrow ? 22 : 34} fill={paint(color[i]!)} />
          ))}
        </g>
        {lines.map((r) => (
          <path
            key={`${r.a} ${r.b}`}
            data-hot={isHot(r) || undefined}
            d={path(r)}
            fill="none"
            stroke={stroke(r)}
            strokeWidth={Math.max(pair && isHot(r) ? 3 : 0, 0.75 + (narrow ? 6 : 8) * strength(r))}
            strokeLinecap="round"
            className={EASE}
            opacity={opacity(r)}
          />
        ))}
      </svg>
      {shown.map((i) => {
        const p = at.get(i)!;
        const dot = size.get(i)!;
        const slot = Math.max(dot, 24);
        return (
          <button
            key={people[i]!.main}
            type="button"
            aria-pressed={i === picked}
            data-lit={isLit(i) || undefined}
            onClick={() => onPick(i)}
            onPointerEnter={(e) => {
              if (e.pointerType === "mouse") setOver(i);
            }}
            style={{ left: p.x, top: p.y - slot / 2 }}
            className="absolute flex -translate-x-1/2 flex-col items-center rounded-lg px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex items-center justify-center" style={{ height: slot, marginBottom: dot > 20 ? 4 : 0 }}>
              <span
                className={cn("block rounded-full", EASE)}
                style={{ width: dot, height: dot, background: paint(color[i]!), boxShadow: `0 0 0 2px var(--background), 0 0 ${dot * 0.9}px ${paint(color[i]!)}`, opacity: isLit(i) ? 1 : 0.25 }}
              />
            </span>
            <span
              className={cn("max-w-24 truncate px-0.5 text-xs leading-5 whitespace-nowrap", EASE, i === picked && "font-semibold", !isLit(i) && "opacity-35")}
              style={{ textShadow: "0 0 3px var(--background), 0 0 3px var(--background), 0 0 3px var(--background)" }}
            >
              {people[i]!.name}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** 点开的详情被列表下边挡住时滚出来，留出底部渐隐的高度。 */
function reveal(detail: HTMLDivElement | null) {
  const list = detail?.closest("ul");
  if (!detail || !list) return;
  const hidden = detail.getBoundingClientRect().bottom + 36 - list.getBoundingClientRect().bottom;
  if (hidden > 0) list.scrollBy({ top: hidden });
}

/** 图旁边（窄屏在下面）的列表：全部的对，或者和选中的人一起出现的人。自己滚动，图一直看得见。 */
function RelationList({
  bookId,
  people,
  chapters,
  color,
  list,
  picked,
  open,
  height,
  onPoint,
  onOpen,
  onClear,
}: {
  bookId: string;
  people: Person[];
  chapters: BookDetail["chapters"];
  color: number[];
  list: Relation[];
  picked: number | null;
  open: Relation | null;
  height: number;
  onPoint: (r: Relation | null) => void;
  onOpen: (r: Relation | null) => void;
  onClear: () => void;
}) {
  const box = useRef<HTMLUListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // 换人后从头看；第一次打开时不动，点开的那一行由 reveal 滚出来。
  const last = useRef(picked);
  useEffect(() => {
    if (last.current !== picked) box.current?.scrollTo({ top: 0 });
    last.current = picked;
  }, [picked]);
  const weight = (r: Relation) => (picked === null ? r.closeness : r.shared);
  const top = Math.max(...list.map(weight), 0.01);
  return (
    <section aria-label="关系列表" className="flex min-w-0 flex-col gap-2 text-sm md:max-h-(--graph-h)" style={{ "--graph-h": `${height}px` } as CSSProperties}>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h2 ref={heading} tabIndex={-1} className="min-w-0 truncate font-medium outline-none">
          {picked === null ? "最紧密的在前" : `和「${people[picked]!.name}」一起出现`}
          <span className="ml-2 text-xs font-normal text-muted-foreground tabular-nums">
            {list.length} {picked === null ? "对" : "人"}
          </span>
        </h2>
        {picked !== null && (
          <Button size="xs" variant="ghost" className="shrink-0 pointer-coarse:h-11"
            onClick={() => {
              onClear();
              // 按钮随后消失，焦点留在列表这里。
              heading.current?.focus({ preventScroll: true });
            }}
          >
            看全部
          </Button>
        )}
      </div>
      <ul ref={box} onPointerLeave={() => onPoint(null)} className="flex max-h-72 flex-col overflow-y-auto overscroll-contain mask-b-from-[calc(100%-2rem)] pr-2 pb-8 md:max-h-none md:min-h-0 md:flex-1">
        {list.map((r) => {
          const on = r === open;
          const other = r.a === picked ? r.b : r.a;
          return (
            <li
              key={`${r.a} ${r.b}`}
              onPointerEnter={(e) => {
                if (e.pointerType === "mouse") onPoint(r);
              }}
            >
              <button
                type="button"
                aria-expanded={on}
                onClick={() => onOpen(on ? null : r)}
                onFocus={(e) => {
                  if (e.target.matches(":focus-visible")) onPoint(r);
                }}
                onBlur={() => onPoint(null)}
                className={cn("flex w-full flex-col justify-center gap-1 rounded-md px-2 py-1.5 text-left outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11", on && "bg-muted/60")}
              >
                <span className="flex w-full items-baseline justify-between gap-2">
                  <span className="min-w-0 truncate">{picked === null ? `${people[r.a]!.name} 和 ${people[r.b]!.name}` : people[other]!.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{num(r.shared)} 段</span>
                </span>
                <span
                  aria-hidden
                  className="h-1 rounded-full"
                  style={{ width: `${Math.max(2, (weight(r) / top) * 100)}%`, background: picked === null ? `linear-gradient(90deg, ${paint(color[r.a]!)}, ${paint(color[r.b]!)})` : paint(color[other]!) }}
                />
              </button>
              {on && (
                <div ref={reveal} className="mx-2 mt-1 mb-2 flex flex-col gap-1 rounded-lg bg-muted/60 px-3 py-2 text-xs leading-5 text-muted-foreground">
                  {(
                    [
                      ["第一次同段", r.first],
                      [`最多 ${num(r.peakShared)} 段`, r.peak],
                    ] as const
                  ).map(([label, order]) => (
                    <p key={label} className="flex min-w-0 items-baseline gap-2">
                      <span className="shrink-0">{label}</span>
                      {/* 标出现较少的那个人：离两人同段的地方更近。 */}
                      <ChapterLink bookId={bookId} chapters={chapters} order={order} mark={people[r.b]!.words} />
                    </p>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
