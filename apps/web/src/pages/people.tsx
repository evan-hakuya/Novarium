import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { ArrowLeftIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { aiFailureReason, aiStatusQueryKey, fetchAiStatus } from "@/api/ai";
import { fetchVersionText } from "@/api/backup";
import { ApiError, describeError, fetchBook, type BookDetail } from "@/api/books";
import { fetchPeople, peopleQueryKey, savePeople, type BookPeople } from "@/api/people";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addName, binCounts, bodyRanges, CANDIDATES, classify, groupPeople, mergeName, rankPeople, removeName, scanNames, type Person } from "@/lib/people";
import { WORKER_STALE } from "@/lib/process";
import { cn } from "@/lib/utils";

const route = getRouteApi("/owner/books/$bookId/people");

/** 默认列出的人数，其余点「显示全部」。 */
const SHOWN = 12;
const SERVICE_NAMES = { vercel: "Vercel AI Gateway", "workers-ai": "Cloudflare Workers AI" } as const;
type Chapters = BookDetail["chapters"];

const num = (n: number) => n.toLocaleString("zh-CN");
/** 「第一卷 初雪」只留「初雪」，窄处放得下。 */
const shortVolume = (volume: string) => volume.replace(/^第.{1,4}[部卷]\s+/, "");

function describe(error: unknown): string {
  if (error instanceof ApiError && error.code.startsWith("ai_")) return `${aiFailureReason(error)}。`;
  if (error instanceof Error && error.message === WORKER_STALE) return WORKER_STALE;
  return describeError(error);
}

/** 人物页（ADR 0017）：一本书的人物各在哪些章出场。 */
export function PeoplePage() {
  const { bookId } = route.useParams();
  const detail = useQuery({ queryKey: ["books", bookId], queryFn: () => fetchBook(bookId) });
  const people = useQuery({ queryKey: peopleQueryKey(bookId), queryFn: () => fetchPeople(bookId) });
  const failed = [detail, people].find((q) => q.isError);
  return (
    <div className="flex flex-col gap-4">
      <Link to="/books/$bookId" params={{ bookId }} className="flex w-fit max-w-full items-center gap-1 text-sm text-muted-foreground hover:underline pointer-coarse:py-2">
        <ArrowLeftIcon aria-hidden className="size-4 shrink-0" />
        <span className="truncate">{detail.data?.book.title ?? "书籍详情"}</span>
      </Link>
      {detail.data && people.data !== undefined ? (
        <People key={bookId} data={detail.data} people={people.data} />
      ) : (
        <>
          <Title />
          {failed ? <Failure error={failed.error} busy={failed.isFetching} onRetry={() => void failed.refetch()} /> : <Loading />}
        </>
      )}
    </div>
  );
}

const Title = ({ children }: { children?: ReactNode }) => <h1 className="font-heading text-3xl font-semibold tracking-tight">人物{children}</h1>;
const Loading = ({ children = "加载中" }: { children?: string }) => <p className="text-sm text-muted-foreground">{children}</p>;
const Failure = ({ error, busy, onRetry }: { error: unknown; busy: boolean; onRetry: () => void }) => (
  <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
    <span>{describe(error)}</span>
    <Button size="xs" variant="outline" className="pointer-coarse:h-11" disabled={busy} onClick={onRetry}>
      重试
    </Button>
  </div>
);

function People({ data: { book, version, chapters, reading }, people }: { data: BookDetail; people: BookPeople | null }) {
  const queryClient = useQueryClient();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const setSearch = (next: Partial<typeof search>) => void navigate({ search: (old) => ({ ...old, ...next }), replace: true, resetScroll: false });
  // shortcut: 每次打开都重新下载并统计整本正文（最长的样本约 14 MB），慢到有感觉时再把次数按版本存起来。
  const text = {
    queryKey: ["version-text", book.id, version.id],
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchVersionText(book.id, version.id, signal),
    staleTime: Infinity,
  };
  const scan = async (request: { limit?: number; people?: string[][] }) => scanNames(await queryClient.fetchQuery(text), { chapters: bodyRanges(chapters), ...request });

  const groups = useMemo(() => people && groupPeople(people), [people]);
  const counted = useQuery({
    queryKey: ["name-counts", version.id, groups],
    queryFn: async () => ({ groups: groups!, counts: (await scan({ people: groups! })).counts }),
    enabled: !!groups,
    staleTime: Infinity,
    // 改名单后先显示原来的，统计完再换。
    placeholderData: keepPreviousData,
  });

  const readTo = reading?.status === "reading" ? Math.min(reading.order + 1, chapters.length) : null;
  const end = readTo !== null && !search.whole ? readTo : chapters.length;
  const ranked = useMemo(() => counted.data && rankPeople(counted.data.groups, counted.data.counts, end), [counted.data, end]);

  const [message, setMessage] = useState("");
  const [adding, setAdding] = useState(false);
  const [word, setWord] = useState("");
  const save = useMutation({
    mutationFn: (change: { next: BookPeople; done: string }) => savePeople(book.id, change.next),
    onMutate: () => setMessage(""),
    onSuccess: (saved, { done }) => {
      queryClient.setQueryData(peopleQueryKey(book.id), saved);
      setMessage(done);
    },
  });
  const add = useMutation({
    mutationFn: async (name: string) => {
      if (groups!.some(([main]) => main === name)) return `「${name}」已经在名单里。`;
      const counts = (await scan({ people: [[name]] })).counts[0]!;
      const first = counts.findIndex((n) => n > 0);
      if (first < 0) return `书里没有「${name}」。`;
      queryClient.setQueryData(peopleQueryKey(book.id), await savePeople(book.id, addName(people!, name)));
      setWord("");
      setAdding(false);
      if (first >= end) return `已加上「${name}」，读到的部分里还没有出现。`;
      setSearch({ name, at: undefined });
      return `已加上「${name}」。`;
    },
    onMutate: () => setMessage(""),
    onSuccess: setMessage,
  });
  const busy = save.isPending || add.isPending;
  const error = save.error ?? add.error;

  if (!people || !groups) return <Start identify={async (batchSize) => {
    const { candidates } = await scan({ limit: CANDIDATES });
    const words = await classify(candidates, batchSize);
    queryClient.setQueryData(peopleQueryKey(book.id), await savePeople(book.id, { words, added: [], removed: [], merged: {} }));
  }} />;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Title>{ranked && <span className="ml-3 text-base font-normal text-muted-foreground tabular-nums">{ranked.length} 个</span>}</Title>
        <Button size="sm" variant="outline" className="pointer-coarse:h-11" aria-expanded={adding} onClick={() => setAdding(!adding)}>
          <PlusIcon aria-hidden />
          加名字
        </Button>
      </div>
      {adding && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (word.trim() && !busy) add.mutate(word.trim());
          }}
        >
          <Input autoFocus aria-label="名字或别的词" placeholder="名字或别的词" maxLength={30} value={word} onChange={(e) => setWord(e.target.value)} className="max-w-64 pointer-coarse:h-11" />
          <Button type="submit" size="sm" className="h-auto" disabled={!word.trim() || busy}>
            {add.isPending ? "正在查找…" : "加上"}
          </Button>
        </form>
      )}
      <p role="status" className={cn("text-sm text-muted-foreground", !message && "sr-only")}>{message}</p>
      {error && <p role="alert" className="text-sm text-destructive">没有保存成功：{describe(error)}</p>}
      {readTo !== null && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          {search.whole ? "正在显示全书，可能剧透。" : `只统计到你读到的第 ${readTo} 章，避免剧透。`}
          <button type="button" className="text-foreground underline underline-offset-4 pointer-coarse:py-2" onClick={() => setSearch({ whole: search.whole ? undefined : true })}>
            {search.whole ? "只看读过的" : "显示全书"}
          </button>
        </p>
      )}
      {counted.isError ? (
        <Failure error={counted.error} busy={counted.isFetching} onRetry={() => void counted.refetch()} />
      ) : !ranked ? (
        <Loading>正在统计…</Loading>
      ) : ranked.length === 0 ? (
        <p className="text-sm text-muted-foreground">{groups.length > 0 && end < chapters.length ? "读到的部分里还没有人物出场。" : "没有找到人物。可以用「加名字」自己加。"}</p>
      ) : (
        <Tracks
          bookId={book.id}
          people={ranked}
          chapters={chapters}
          end={end}
          search={search}
          setSearch={setSearch}
          menu={(p) => (
            <PersonMenu
              name={p.name}
              others={ranked.filter((x) => x !== p).map((x) => x.name)}
              disabled={busy}
              onMerge={(main) => save.mutate({ next: mergeName(people, p.name, main), done: `已把「${p.name}」并入「${main}」。要分开，用「加名字」再加一次「${p.name}」。` })}
              onRemove={() => save.mutate({ next: removeName(people, p.name), done: `已移除「${p.name}」。` })}
            />
          )}
        />
      )}
    </>
  );
}

/** 还没识别过。 */
function Start({ identify }: { identify: (batchSize: number | null) => Promise<void> }) {
  const ai = useQuery({ queryKey: aiStatusQueryKey, queryFn: fetchAiStatus, staleTime: 60_000 });
  const lines = ai.data?.enabled ? ai.data.lines : null;
  const run = useMutation({ mutationFn: () => identify(lines?.batchSize ?? null) });
  return (
    <>
      <Title />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-60 text-sm">
          <p>找出主要人物，看他们各在哪些章出场。</p>
          {ai.data && (
            <p className="text-xs text-muted-foreground">
              {lines ? `最多把 ${CANDIDATES} 个词和例句发给 ${SERVICE_NAMES[lines.service]}。` : "没有开启 AI，只按规则找，可能混进几个普通词。"}
            </p>
          )}
        </div>
        <Button size="sm" className="pointer-coarse:h-11" disabled={run.isPending || ai.isPending} onClick={() => run.mutate()}>
          {run.isPending ? "正在识别…" : run.isError ? "重试" : "识别人物"}
        </Button>
        {run.isError && <p role="alert" className="basis-full text-sm text-destructive">没有识别成功：{describe(run.error)}</p>}
        {ai.isError && <p role="alert" className="basis-full text-sm text-destructive">没有读到 AI 设置，将只按规则找。</p>}
      </div>
    </>
  );
}

const MENU_ITEM = "cursor-default rounded-md px-2 py-1.5 text-sm outline-none data-highlighted:bg-accent pointer-coarse:py-3";
const MENU = "z-50 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md";

function PersonMenu({ name, others, disabled, onMerge, onRemove }: { name: string; others: string[]; disabled: boolean; onMerge: (main: string) => void; onRemove: () => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button size="icon-sm" variant="ghost" aria-label={`${name}的更多操作`} disabled={disabled} className="shrink-0 text-muted-foreground pointer-coarse:size-9">
          <EllipsisIcon aria-hidden />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" className={cn(MENU, "min-w-36")}>
          {others.length > 0 && (
            <DropdownMenu.Sub>
              <DropdownMenu.SubTrigger className={MENU_ITEM}>是同一个人，合并到…</DropdownMenu.SubTrigger>
              <DropdownMenu.Portal>
                <DropdownMenu.SubContent className={cn(MENU, "max-h-64 overflow-y-auto")}>
                  {others.map((other) => (
                    <DropdownMenu.Item key={other} className={MENU_ITEM} onSelect={() => onMerge(other)}>
                      {other}
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.SubContent>
              </DropdownMenu.Portal>
            </DropdownMenu.Sub>
          )}
          <DropdownMenu.Item className={MENU_ITEM} onSelect={onRemove}>
            移除
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

type Search = { name?: string; at?: number; all?: true; whole?: true };

/** 全员一览：每人一行小柱图，柱高只和同一行比。 */
function Tracks({
  bookId,
  people,
  chapters,
  end,
  search,
  setSearch,
  menu,
}: {
  bookId: string;
  people: Person[];
  chapters: Chapters;
  end: number;
  search: Search;
  setSearch: (next: Search) => void;
  menu: (p: Person) => ReactNode;
}) {
  const [ref, width] = useWidth();
  const active = people.find((p) => p.name === search.name);
  // 展开的行总是列出来：刚加上的名字可能排在很后面。
  const shown = people.filter((p, i) => search.all || i < SHOWN || p === active);
  // 看完章节返回时，回到刚才展开的那一行。
  const activeRow = useRef<HTMLLIElement>(null);
  useEffect(() => activeRow.current?.scrollIntoView({ block: "center" }), []);
  const row = "grid grid-cols-[5.5rem_1fr_2.25rem] items-center gap-x-2 sm:grid-cols-[7rem_1fr_4rem_2.25rem] sm:gap-x-3";
  return (
    <div className="flex flex-col gap-3">
      <div>
        <div className={row}>
          <span />
          <div ref={ref} className="min-w-0">
            <VolumeAxis chapters={chapters} end={end} />
          </div>
        </div>
        <ul>
          {shown.map((p) => {
            const bins = binCounts(p.counts, Math.max(40, Math.floor(width / 5)));
            const max = Math.max(...bins.map((b) => b.avg));
            const on = p === active;
            const at = on && search.at !== undefined && search.at < end ? search.at : null;
            const index = at === null ? -1 : bins.findIndex((b) => at >= b.from && at < b.to);
            const pick = (i: number) => setSearch({ name: p.name, at: bins[Math.min(bins.length - 1, Math.max(0, i))]!.peak });
            return (
              <li key={p.name} ref={on ? activeRow : undefined}>
                <div className={cn(row, "-mx-2 rounded-lg px-2", on && "bg-muted/40")}>
                  <button
                    type="button"
                    title={p.words.join("、")}
                    aria-expanded={on}
                    onClick={() => setSearch({ name: on ? undefined : p.name, at: undefined })}
                    className="group/name h-11 min-w-0 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className={cn("block truncate text-sm underline-offset-4 group-hover/name:underline", on && "font-medium")}>{p.name}</span>
                    <span className="block text-xs text-muted-foreground tabular-nums sm:hidden">{num(p.total)} 次</span>
                  </button>
                  <div
                    role="slider"
                    tabIndex={0}
                    aria-label={`${p.name}的出场位置`}
                    aria-valuemin={1}
                    aria-valuemax={bins.length}
                    aria-valuenow={Math.max(0, index) + 1}
                    aria-valuetext={at === null ? "未选中" : `${chapters[at]!.title}，${p.counts[at]} 次`}
                    onKeyDown={(e: KeyboardEvent) => {
                      const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
                      if (!step) return;
                      e.preventDefault();
                      pick(index + step);
                    }}
                    onClick={(e: MouseEvent) => {
                      const box = e.currentTarget.getBoundingClientRect();
                      pick(Math.floor(((e.clientX - box.left) / box.width) * bins.length));
                    }}
                    className="flex h-11 cursor-pointer items-end gap-px rounded-sm py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {bins.map((b, i) => (
                      <span key={b.from} title={b.avg ? `${chapters[b.peak]!.title}：${p.counts[b.peak]} 次` : undefined} className="flex h-full min-w-0 flex-1 items-end hover:bg-muted">
                        <span
                          className={cn("w-full rounded-t-[1px]", b.avg === 0 ? "bg-border" : i === index ? "bg-red-600 dark:bg-red-400" : "bg-primary/60")}
                          style={{ height: b.avg ? `${Math.max(8, (b.avg / max) * 100)}%` : 1 }}
                        />
                      </span>
                    ))}
                  </div>
                  <span className="text-right text-xs text-muted-foreground tabular-nums max-sm:hidden">{num(p.total)} 次</span>
                  {menu(p)}
                </div>
                {on && (
                  <div className="py-2">
                    <PersonDetail bookId={bookId} person={p} chapters={chapters} at={at} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {people.length > SHOWN && (
        <Button size="sm" variant="ghost" className="w-fit pointer-coarse:h-11" onClick={() => setSearch({ all: search.all ? undefined : true })}>
          {search.all ? `只看前 ${SHOWN} 个` : `显示全部 ${people.length} 个`}
        </Button>
      )}
      <p className="text-xs text-muted-foreground">点名字看首次出场，点柱子看是哪一章。柱高只和同一行比。</p>
    </div>
  );
}

/** 展开的一行：先看清是哪一章，再决定去不去。 */
function PersonDetail({ bookId, person, chapters, at }: { bookId: string; person: Person; chapters: Chapters; at: number | null }) {
  const item = (label: string, order: number) => {
    const { title, volume } = chapters[order]!;
    return (
      <p className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0">{label}</span>
        <Link
          to="/books/$bookId"
          params={{ bookId }}
          search={{ chapter: order, mark: person.words }}
          // 书页自己滚到章节那里，不让路由滚回页面顶部。
          resetScroll={false}
          className="max-w-full truncate rounded-sm text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2"
        >
          {volume ? `${shortVolume(volume)} · ${title}` : title}
        </Link>
      </p>
    );
  };
  return (
    <div aria-live="polite" className="grid gap-x-6 gap-y-1 rounded-lg bg-muted/60 px-3 py-2.5 text-sm text-muted-foreground sm:grid-cols-3">
      {item("首次出场", person.first)}
      {item(`最多 ${person.counts[person.peak]} 次`, person.peak)}
      {at === null ? <p>点图上的位置看是哪一章</p> : item(`选中 · ${person.counts[at]} 次`, at)}
    </div>
  );
}

function VolumeAxis({ chapters, end }: { chapters: Chapters; end: number }) {
  const volumes: { name: string; from: number; to: number }[] = [];
  chapters.slice(0, end).forEach(({ volume }, i) => {
    const last = volumes.at(-1);
    if (last && last.name === (volume ?? "")) last.to = i + 1;
    else volumes.push({ name: volume ?? "", from: i, to: i + 1 });
  });
  if (!volumes.some((v) => v.name)) return null;
  return (
    <div aria-hidden className="flex text-xs text-muted-foreground">
      {volumes.map((v) => (
        <span key={v.from} title={v.name} className="min-w-0 truncate border-l pl-1 first:border-l-0 first:pl-0" style={{ width: `${((v.to - v.from) / end) * 100}%` }}>
          {shortVolume(v.name)}
        </span>
      ))}
    </div>
  );
}
