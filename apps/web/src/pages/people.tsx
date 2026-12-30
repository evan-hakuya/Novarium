import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { ArrowLeftIcon, EllipsisIcon, PlusIcon, RefreshCwIcon, ScanSearchIcon, XIcon } from "lucide-react";
import { keepPreviousData, useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { aiFailureReason, aiStatusQueryKey, fetchAiStatus, type AiStatus } from "@/api/ai";
import { fetchVersionText } from "@/api/backup";
import { ApiError, describeError, fetchBook, type BookDetail } from "@/api/books";
import { confirmAliases, fetchPeople, peopleQueryKey, resolvePartials, savePeople, savePeopleCounts, type BookPeople, type PeopleCounts, type PeopleData } from "@/api/people";
import { ChapterLink, shortVolume } from "@/components/chapter-link";
import { RelationGraph, type RelationSearch } from "@/components/relation-graph";
import { SamePerson } from "@/components/same-person";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { DOTS } from "@/lib/names";
import { addName, allNames, binCounts, bodyRanges, CANDIDATES, classify, countPeople, groupPeople, MORE_CANDIDATES, mergeAs, mergeName, rankPeople, removeName, scanNames, splitName, type Person } from "@/lib/people";
import { WORKER_STALE } from "@/lib/process";
import { relate, RELATED } from "@/lib/relations";
import { findAmbiguous, keepApart, settleAmbiguous, suggestGroups, unsettled, type Alias } from "@/lib/same-person";
import { useWidth } from "@/lib/use-width";
import { cn } from "@/lib/utils";

const route = getRouteApi("/owner/books/$bookId/people");

/** 默认列出的人数，其余点「显示全部」。 */
const SHOWN = 12;
/** 查一次别称最多问 AI 几对。 */
const MAX_PAIRS = 128;
/** 最多问几个不完整的叫法：每个附的例句多。 */
const MAX_PARTIALS = 32;
const SERVICE_NAMES = { vercel: "Vercel AI Gateway", "workers-ai": "Cloudflare Workers AI" } as const;
type Chapters = BookDetail["chapters"];

const num = (n: number) => n.toLocaleString("zh-CN");
const quote = (names: string[]) => names.map((n) => `「${n}」`).join("");

function describe(error: unknown): string {
  if (error instanceof ApiError && error.code.startsWith("ai_")) return `${aiFailureReason(error)}。`;
  if (error instanceof Error && error.message === WORKER_STALE) return WORKER_STALE;
  return describeError(error);
}

/** 角色页（ADR 0017）：一本书的角色各在哪些章出场。 */
export function PeoplePage() {
  const { bookId } = route.useParams();
  const detail = useQuery({ queryKey: ["books", bookId], queryFn: () => fetchBook(bookId) });
  // 不自动重取：次数和 AI 找到的别称可能还没存上，重取会换回旧的。名单保存时会核对，不怕别的页面改过。
  const people = useQuery({ queryKey: peopleQueryKey(bookId), queryFn: () => fetchPeople(bookId), refetchOnWindowFocus: false, refetchOnReconnect: false });
  const failed = [detail, people].find((q) => q.isError);
  return (
    <div className="flex flex-col gap-4">
      <Link to="/books/$bookId" params={{ bookId }} className="flex w-fit max-w-full items-center gap-1 text-sm text-muted-foreground hover:underline pointer-coarse:py-2">
        <ArrowLeftIcon aria-hidden className="size-4 shrink-0" />
        <span className="truncate">{detail.data?.book.title ?? "书籍详情"}</span>
      </Link>
      {detail.data && people.data ? (
        <People key={bookId} data={detail.data} people={people.data.people} counts={people.data.counts} />
      ) : (
        <>
          <Title />
          {failed ? <Failure error={failed.error} busy={failed.isFetching} onRetry={() => void failed.refetch()} /> : <Loading />}
        </>
      )}
    </div>
  );
}

const Title = ({ children }: { children?: ReactNode }) => <h1 className="font-heading text-3xl font-semibold tracking-tight">角色{children}</h1>;
const Loading = ({ children = "加载中" }: { children?: string }) => <p className="text-sm text-muted-foreground">{children}</p>;
const Failure = ({ error, busy, onRetry }: { error: unknown; busy: boolean; onRetry: () => void }) => (
  <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
    <span>{describe(error)}</span>
    <Button size="xs" variant="outline" className="pointer-coarse:h-11" disabled={busy} onClick={onRetry}>
      重试
    </Button>
  </div>
);

function People({ data: { book, version, chapters, reading }, people, counts }: { data: BookDetail; people: BookPeople | null; counts: PeopleCounts | null }) {
  const queryClient = useQueryClient();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const setSearch = (next: Partial<typeof search>) => void navigate({ search: (old) => ({ ...old, ...next }), replace: true, resetScroll: false });
  // 整本正文（最长的样本约 14 MB）只在要找名字、要数没数过的名字时才下载。
  const text = {
    queryKey: ["version-text", book.id, version.id],
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchVersionText(book.id, version.id, signal),
    staleTime: Infinity,
  };
  const scan = async (request: { limit?: number; more?: { people: string[]; asked: string[]; limit: number }; people?: string[][]; joined?: string[]; near?: { people: string[][]; others: string[] }; aliases?: { people: string[][]; limit: number; partials: number } }) => scanNames(await queryClient.fetchQuery(text), { chapters: bodyRanges(chapters), ...request });

  const storedCounts = () => {
    const counts = queryClient.getQueryData<PeopleData>(peopleQueryKey(book.id))?.counts;
    return counts?.versionId === version.id ? counts : null;
  };
  const storing = useRef(Promise.resolve(true));
  /** 返回有没有存上。 */
  const storeCounts = (part: Partial<Omit<PeopleCounts, "versionId">>) => {
    const counts = { versionId: version.id, rows: {}, ...storedCounts(), ...part };
    queryClient.setQueryData<PeopleData>(peopleQueryKey(book.id), (old) => old && { ...old, counts });
    // 一个一个存，先发的不会盖掉后发的。没存上只是下次再数一遍，不打扰所有者。
    storing.current = storing.current.then(() => savePeopleCounts(book.id, counts)).then(
      () => true,
      (error: unknown) => {
        console.warn("角色次数没有存上", error);
        return false;
      },
    );
    return storing.current;
  };

  const groups = useMemo(() => people && groupPeople(people), [people]);
  const counted = useQuery({
    queryKey: ["name-counts", version.id, groups],
    queryFn: async () => {
      const result = await countPeople(groups!, chapters.length, storedCounts()?.rows ?? {}, async (people) => (await scan({ people })).counts);
      if (result.changed) storeCounts({ rows: result.rows });
      return { ...result, people: people! };
    },
    enabled: !!groups,
    staleTime: Infinity,
    // 改名单后先显示原来的，统计完再换。
    placeholderData: keepPreviousData,
  });

  // 连写的全名和姓加排行的叫法只用来提示合并：没找成时少几条提示，不影响名单。
  const names = useMemo(() => people && allNames(people), [people]);
  const joined = useQuery({
    queryKey: ["joined-names", version.id, names],
    queryFn: async () => {
      const { joined: saved, ranks: counted } = storedCounts() ?? {};
      // #451 之前数的没有 ranks，补数一次。
      if (counted && saved && names!.every((name) => saved.names.includes(name))) return { joined: saved.forms, ranks: counted };
      const found = await scan({ joined: names! }).catch((error: unknown) => {
        // 补数失败时先用以前找好的全名，下次打开再补。
        if (saved && names!.every((name) => saved.names.includes(name))) return null;
        throw error;
      });
      if (!found) return { joined: saved!.forms };
      const { joined: forms, ranks } = found;
      storeCounts({ joined: { names: names!, forms }, ranks });
      return { joined: forms, ranks };
    },
    enabled: !!names,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });

  const readTo = reading?.status === "reading" ? Math.min(reading.order + 1, chapters.length) : null;
  const end = readTo !== null && !search.whole ? readTo : chapters.length;
  // 统计完之前列出的还是改动前的行，显示名也用改动前的。
  const labels = (counted.isPlaceholderData ? counted.data?.people : people)?.labels;
  const ranked = useMemo(() => counted.data && rankPeople(counted.data, end, labels), [counted.data, end, labels]);

  // AI 找到的别称按版本存着；整理出新版本后要重新查。
  const found = counts?.versionId === version.id ? counts.found : undefined;
  const hints = useMemo(() => {
    if (!people || !ranked || joined.isPending) return [];
    // 重新统计完之前，列出的还是改动前的行：按改动前的名单找，去掉刚处理的。少了几行再找，会以为同姓的只剩一个。
    if (counted.isPlaceholderData) return unsettled(suggestGroups(ranked, { ...joined.data, found }, counted.data!.people, end), people);
    return suggestGroups(ranked, { ...joined.data, found }, people, end);
  }, [people, ranked, counted.isPlaceholderData, counted.data, joined.isPending, joined.data, found, end]);
  const mixed = counts?.versionId === version.id ? counts.mixed : undefined;
  const ambiguous = useMemo(() => (people && ranked && mixed ? findAmbiguous(ranked, mixed, counted.isPlaceholderData ? counted.data!.people : people, end) : []), [people, ranked, counted.isPlaceholderData, counted.data, mixed, end]);
  const addButton = useRef<HTMLButtonElement>(null);
  // 提示都处理完，整块消失后，焦点移到「加名字」。
  const hasHints = hints.length + ambiguous.length > 0;
  const hadHints = useRef(false);
  useEffect(() => {
    if (hadHints.current && !hasHints && document.activeElement === document.body) addButton.current?.focus({ preventScroll: true });
    hadHints.current = hasHints;
  }, [hasHints]);
  const [showHints, setShowHints] = useState(false);

  // 关系只数出现最多的这些人：读到的部分和全书各取一次，切换「显示全书」不用重数。
  const graph = search.view === "relations";
  const related = useMemo(() => {
    if (!counted.data) return [];
    const mains = new Set([end, chapters.length].flatMap((n) => rankPeople(counted.data, n).slice(0, RELATED)).map((p) => p.main));
    return counted.data.groups.filter(([main]) => mains.has(main!));
  }, [counted.data, end, chapters.length]);
  const near = useQuery({
    queryKey: ["near-names", version.id, related],
    queryFn: async () => {
      const saved = storedCounts()?.near;
      const keys = related.map((words) => words.join("\n"));
      if (saved && keys.every((key) => saved.people.includes(key))) return saved;
      const words = new Set(related.flat());
      const { near: rows } = await scan({ near: { people: related, others: [...allNames(people!), ...counted.data!.groups.flat()].filter((w) => !words.has(w)) } });
      const near = { people: keys, rows };
      storeCounts({ near });
      return near;
    },
    // 改名单后，等次数统计完再数，不为中间状态白数一次。
    enabled: graph && related.length > 0 && !counted.isPlaceholderData,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
  const cast = useMemo(() => {
    const mains = new Set(near.data?.people.map((key) => key.split("\n")[0]));
    return (ranked ?? []).filter((p) => mains.has(p.main)).slice(0, RELATED);
  }, [ranked, near.data]);
  const relations = useMemo(() => (near.data ? relate(cast, near.data, end) : []), [cast, near.data, end]);

  const [message, setMessage] = useState("");
  const [adding, setAdding] = useState(false);
  const [word, setWord] = useState("");
  async function store(next: BookPeople) {
    try {
      const saved = await savePeople(book.id, next, people);
      // 保存前发出的读取会带回旧名单，不能让它盖掉刚保存的。
      await queryClient.cancelQueries({ queryKey: peopleQueryKey(book.id) });
      queryClient.setQueryData<PeopleData>(peopleQueryKey(book.id), (old) => ({ counts: old?.counts ?? null, people: saved }));
    } catch (error) {
      // 别的页面改过名单：读回最新的，由所有者再做一次。
      void queryClient.invalidateQueries({ queryKey: peopleQueryKey(book.id) });
      throw error;
    }
  }
  const save = useMutation({
    mutationFn: (change: { next: BookPeople; done: string }) => store(change.next),
    onMutate: () => {
      setMessage("");
      add.reset();
      again.reset();
      find.reset();
    },
    onSuccess: (_, { done }) => setMessage(done),
  });
  // 改完名单那一行可能不在了，焦点移到「加名字」。
  const edit = (next: BookPeople, done: string) => save.mutate({ next, done }, { onSuccess: () => addButton.current?.focus() });
  // 处理合并提示：焦点留在提示那里，处理完最后一组才移到「加名字」。
  const settle = (next: BookPeople, done: string) => save.mutate({ next, done });
  const add = useMutation({
    mutationFn: async (name: string) => {
      if (ranked?.some((p) => p.main === name && p.words.includes(name))) return { text: `「${name}」已经在名单里。`, added: false };
      const first = (await scan({ people: [[name]] })).counts[0]!.findIndex((n) => n > 0);
      // 只看读过的部分时，不说后面有没有这个人；都先记下，读到了自然列出。
      const seen = first >= 0 && first < end;
      if (!seen && end === chapters.length) return { text: `书里没有「${name}」。`, added: false };
      await store(addName(people!, name));
      return { text: seen ? `已加上「${name}」。` : `读到的部分里没有「${name}」，出现后会列出。`, added: seen };
    },
    onMutate: () => {
      setMessage("");
      save.reset();
      again.reset();
      find.reset();
    },
    onSuccess: ({ text }) => setMessage(text),
  });
  // 离开页面后不执行，不会把人带回来。
  const submit = (name: string) =>
    add.mutate(name, {
      onSuccess: ({ added }) => {
        if (!added) return;
        setWord("");
        setAdding(false);
        setSearch({ name, at: undefined });
        addButton.current?.focus();
      },
    });
  const ai = useQuery({ queryKey: aiStatusQueryKey, queryFn: fetchAiStatus, staleTime: 60_000 });
  const lines = ai.data?.enabled ? ai.data.lines : null;
  /** 找出名字并存下，所有者改过的保留。返回有没有找到词。 */
  async function identify(): Promise<boolean> {
    const { candidates } = await scan({ limit: CANDIDATES });
    // 有 AI 时，bound 词和补充的词一起问。
    const words = await classify(lines ? candidates.filter((c) => !c.bound) : candidates, lines?.batchSize ?? null);
    // 一个词都没有时不保存，换成更长的版本后还能再识别。
    if (Object.keys(words).length === 0) return false;
    if (lines) {
      const bound = candidates.filter((c) => c.bound);
      // bound 词还没问，先当作名字：不然「沈清如」会带出「沈清如轻」。
      const found = [...Object.keys(words).filter((w) => words[w] === "person"), ...bound.map((c) => c.word), ...(people?.added ?? [])];
      const { more } = await scan({ more: { people: found, asked: candidates.map((c) => c.word), limit: MORE_CANDIDATES } });
      Object.assign(words, await classify([...bound, ...more].slice(0, MORE_CANDIDATES), lines.batchSize));
    }
    await store({ added: [], removed: [], merged: {}, ...people, words });
    return true;
  }
  const again = useMutation({
    mutationFn: async () => {
      // 没有 AI 时会混进普通词，不拿它换掉用 AI 识别的名单。
      if (!lines && Object.values(people!.words).some((kind) => kind !== "unknown")) return "这份名单是用 AI 识别的。请先在设置里开启 AI 功能，再重新识别。";
      return (await identify()) ? "已重新识别。你加的、移除的和合并的名字没有变。" : "没有找到角色，名单没有变。";
    },
    onMutate: () => {
      setMessage("");
      save.reset();
      add.reset();
      find.reset();
    },
    onSuccess: setMessage,
  });
  const find = useMutation({
    mutationFn: async () => {
      const { aliases: pairs, partials } = await scan({ aliases: { people: groups!, limit: MAX_PAIRS, partials: MAX_PARTIALS } });
      if (pairs.length + partials.length > 0) setMessage(`正在把 ${pairs.length + partials.length} 组名字和例句发给 ${SERVICE_NAMES[lines!.service]}…`);
      const same = [];
      for (let i = 0; i < pairs.length; i += lines!.batchSize) same.push(...(await confirmAliases(pairs.slice(i, i + lines!.batchSize))));
      const picks = partials.length > 0 ? await resolvePartials(partials) : [];
      const mixed = partials.flatMap(({ word, options, quotes }, i) => {
        if (picks[i] !== "mixed") return [];
        const quoted = options.flatMap((name, n) => quotes.filter((q) => q.options.includes(n)).slice(0, 1).map((q) => ({ name, quote: q.text, order: q.order })));
        return quoted.length > 1 ? [{ word, options: quoted }] : [];
      });
      const picked = partials.flatMap(({ word, options, quotes }, i) => {
        const quote = quotes.find((q) => q.options.includes(picks[i] as number));
        // 已经合并过的叫法只看它是不是还指别人，不拿它把两个角色连起来。
        const isMerged = groups!.some((words) => words.length > 1 && words.includes(word));
        return quote && !isMerged ? [{ a: word, b: options[picks[i] as number]!, quote: quote.text, order: quote.order, full: true as const }] : [];
      });
      // 问过它指谁的叫法，不再用两两比较的结果，免得把两个人连起来。
      const settled = new Set([...mixed.map((m) => m.word), ...picked.map((p) => p.a)]);
      const paired = same.filter(({ a, b }) => !settled.has(a) && !settled.has(b)).map(({ a, b, quotes: [first], row }) => ({ a, b, quote: first!.text, order: first!.order, ...(row && { row }) }));
      const found = [...picked, ...paired];
      await queryClient.cancelQueries({ queryKey: peopleQueryKey(book.id) });
      const saved = await storeCounts({ found, mixed });
      const count = suggestGroups(ranked!, { ...joined.data, found }, people!, end).flatMap((g) => g.aliases.filter((a) => a.found)).length;
      const unsure = findAmbiguous(ranked!, mixed, people!, end).length;
      const where = end < chapters.length ? "读到的部分里，" : "";
      return { count: count + unsure, text: `${where}${count > 0 ? `AI 找到 ${count} 个可能的别称，请在下面核对。` : "AI 没有找到新的别称。"}${unsure > 0 ? `有 ${unsure} 个叫法可能指不同的角色。` : ""}${saved ? "" : "结果没有存上，离开后要重新查找。"}` };
    },
    onMutate: () => {
      setMessage("");
      save.reset();
      add.reset();
      again.reset();
    },
    onSuccess: ({ count, text }) => {
      setMessage(text);
      if (count > 0) setShowHints(true);
    },
    onError: () => setMessage(""),
  });
  const busy = save.isPending || add.isPending || again.isPending || find.isPending;
  const error = save.error ?? add.error;

  const retry = (query: { refetch: () => unknown }) => {
    // 书可能在别处换了版本，正文要按新版本读。
    void queryClient.invalidateQueries({ queryKey: ["books", book.id] });
    void query.refetch();
  };

  if (!people || !groups) return <Start ai={ai} identify={identify} />;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Title>{ranked && <span className="ml-3 text-base font-normal text-muted-foreground tabular-nums">{ranked.length} 个</span>}</Title>
        <div className="flex flex-wrap gap-2">
          {lines && (
            <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={busy || !ranked?.length || counted.isPlaceholderData || joined.isPending} onClick={() => find.mutate()}>
              <ScanSearchIcon aria-hidden />
              {find.isPending ? "正在查找…" : "AI 查找别称"}
            </Button>
          )}
          <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={busy || !ai.data} onClick={() => again.mutate()}>
            <RefreshCwIcon aria-hidden />
            {again.isPending ? "正在识别…" : "重新识别"}
          </Button>
          <Button ref={addButton} size="sm" variant="outline" className="pointer-coarse:h-11" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            <PlusIcon aria-hidden />
            加名字
          </Button>
        </div>
      </div>
      {adding && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (word.trim() && !busy) submit(word.trim());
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
      {ai.isError && !ai.data && <Failure error={ai.error} busy={ai.isFetching} onRetry={() => void ai.refetch()} />}
      {find.error && <p role="alert" className="text-sm text-destructive">没有查找成功：{describe(find.error)}</p>}
      {again.error && <p role="alert" className="text-sm text-destructive">没有识别成功：{describe(again.error)}</p>}
      {readTo !== null && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          {search.whole ? "正在显示全书，可能剧透。" : `只统计到你读到的第 ${readTo} 章，避免剧透。`}
          <button type="button" className="text-foreground underline underline-offset-4 pointer-coarse:py-2" onClick={() => setSearch({ whole: search.whole ? undefined : true })}>
            {search.whole ? "只看读过的" : "显示全书"}
          </button>
        </p>
      )}
      {counted.isError ? (
        <Failure error={counted.error} busy={counted.isFetching} onRetry={() => retry(counted)} />
      ) : !ranked ? (
        <Loading>正在统计…</Loading>
      ) : ranked.length === 0 ? (
        <p className="text-sm text-muted-foreground">{groups.length > 0 && end < chapters.length ? "读到的部分里还没有角色出场。" : "没有找到角色。可以用「加名字」自己加。"}</p>
      ) : (
        <>
          <SamePerson
            groups={hints}
            ambiguous={ambiguous}
            onDismiss={(name) => settle(settleAmbiguous(people, name), `「${name.word}」不再提示。`)}
            open={showHints}
            onOpenChange={setShowHints}
            disabled={busy || counted.isPlaceholderData}
            isTaken={({ to, aliases }, chosen, name) =>
              [...ranked, ...aliases.map((a) => a.person)].some((p) => p !== to && !chosen.flatMap(whole).some((a) => a.person.main === p.main) && [p.name, ...p.words].includes(name))
            }
            onMerge={({ to, aliases }, chosen, name) => {
              const picked = chosen.flatMap(whole);
              const rows = [...picked.map((a) => a.person), to];
              const mains = rows.map((p) => p.main);
              const rest = aliases.filter((a) => !a.found && !chosen.includes(a));
              const isReal = [...rows.flatMap((p) => p.words), ...picked.map((a) => a.full)].includes(name);
              const next = isReal ? mergeAs(people, mains, name) : mergeAs(people, mains, to.main, name);
              const apart = rest.length > 0 ? `没勾选的${quote(rest.map((a) => a.person.name))}记为不是同一个人，不再提示。` : "";
              settle(keepApart(next, to, rest), `已把${quote(rows.map((p) => p.name))}合并为「${name}」。${apart}${HOW_TO_SPLIT}`);
            }}
            onApart={({ to, aliases }) => settle(keepApart(people, to, aliases), `已记下${quote(aliases.map((a) => a.person.name))}和「${to.name}」不是同一个人，不再提示。`)}
          />
          <div>
            <Segmented
              label="看法"
              value={graph ? "relations" : "tracks"}
              onChange={(view) => setSearch({ view: view === "relations" ? view : undefined })}
              options={[
                { value: "tracks", label: "出场" },
                { value: "relations", label: "关系" },
              ]}
            />
          </div>
          {graph ? (
            near.data ? (
              relations.length > 0 ? (
                <RelationGraph
                  bookId={book.id}
                  people={cast}
                  relations={relations}
                  chapters={chapters}
                  search={search}
                  // 换了人，「出场」里选中的章节就不是这个人的了。
                  setSearch={(next) => setSearch("name" in next ? { ...next, at: undefined } : next)}
                />
              ) : (
                <p className="text-sm text-muted-foreground">还没有两个角色常在同一段里出现。</p>
              )
            ) : near.isError ? (
              <Failure error={near.error} busy={near.isFetching} onRetry={() => retry(near)} />
            ) : (
              <Loading>正在统计…</Loading>
            )
          ) : (
            <Tracks
              bookId={book.id}
              people={ranked}
              chapters={chapters}
              end={end}
              search={search}
              setSearch={setSearch}
              // 统计完之前列出的还是改动前的行，不能接着改。
              disabled={busy || counted.isPlaceholderData}
              onRowGone={() => addButton.current?.focus()}
              onSplit={(p, word) => {
                // 拆的是地址里记着的名字时换一个，展开的还是原来这一行。
                if (search.name === word) setSearch({ name: p.words.find((w) => w !== word) });
                save.mutate({ next: splitName(people, p, word), done: `已把「${word}」从「${p.name}」拆出来，不再提示合并。${p.words.length === 1 ? "其余的名字读到后再列出。" : ""}` });
              }}
              menu={(p) => (
                <PersonMenu
                  name={p.name}
                  others={ranked.filter((x) => x !== p)}
                  // 统计完之前列出的还是改动前的行，不能接着改。
                  disabled={busy || counted.isPlaceholderData}
                  onMerge={(to) => {
                    edit(mergeName(people, p.main, to.main), `已把「${p.name}」并入「${to.name}」。${HOW_TO_SPLIT}`);
                  }}
                  onRemove={() => edit(removeName(people, p.main), `已移除「${p.name}」。`)}
                />
              )}
            />
          )}
        </>
      )}
    </>
  );
}

/** 一个叫法，连同规则已经认出和它是同一个人的。 */
const whole = (a: Alias) => [a, ...(a.together ?? [])];
const HOW_TO_SPLIT = "合错了可以在「出场」里点开这个角色，把别称拆出来。";
/** 除了显示的名字，还出现过的名字。 */
const aliasesOf = (p: Person) => (p.labelled ? p.words : p.words.filter((w) => w !== p.name));

/** 还没识别过。identify 返回有没有找到词。 */
function Start({ ai, identify }: { ai: UseQueryResult<AiStatus>; identify: () => Promise<boolean> }) {
  const lines = ai.data?.enabled ? ai.data.lines : null;
  const run = useMutation({ mutationFn: identify });
  return (
    <>
      <Title />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-60 text-sm">
          <p>找出主要角色，看他们各在哪些章出场。</p>
          {ai.data && (
            <p className="text-xs text-muted-foreground">
              {lines ? `最多把 ${CANDIDATES + MORE_CANDIDATES} 个词和例句发给 ${SERVICE_NAMES[lines.service]}。` : "没有开启 AI，只按规则找，可能混进几个普通词。"}
            </p>
          )}
        </div>
        <Button size="sm" className="pointer-coarse:h-11" disabled={run.isPending || !ai.data} onClick={() => run.mutate()}>
          {run.isPending ? "正在识别…" : run.isError ? "重试" : "识别角色"}
        </Button>
        {run.data === false && <p role="status" className="basis-full text-sm text-muted-foreground">没有找到角色，正文可能太短。</p>}
        {run.isError && <p role="alert" className="basis-full text-sm text-destructive">没有识别成功：{describe(run.error)}</p>}
        {ai.isError && !ai.data && <Failure error={ai.error} busy={ai.isFetching} onRetry={() => void ai.refetch()} />}
      </div>
    </>
  );
}

const MENU_ITEM = "cursor-default rounded-md px-2 py-1.5 text-sm outline-none data-highlighted:bg-accent pointer-coarse:py-3";
const MENU = "z-50 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md";

function PersonMenu({ name, others, disabled, onMerge, onRemove }: { name: string; others: Person[]; disabled: boolean; onMerge: (to: Person) => void; onRemove: () => void }) {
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
                    <DropdownMenu.Item key={other.main} className={MENU_ITEM} onSelect={() => onMerge(other)}>
                      {other.name}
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

/** 地址里的状态：看完章节返回时还在。 */
export interface PeopleSearch extends RelationSearch {
  view?: "relations";
  at?: number;
  all?: true;
  whole?: true;
}

/** 全员一览：每人一行小柱图，柱高只和同一行比。 */
function Tracks({
  bookId,
  people,
  chapters,
  end,
  search,
  setSearch,
  disabled,
  onRowGone,
  onSplit,
  menu,
}: {
  bookId: string;
  people: Person[];
  chapters: Chapters;
  end: number;
  search: PeopleSearch;
  setSearch: (next: PeopleSearch) => void;
  disabled: boolean;
  /** 拆完后，展开的那一行不在了。 */
  onRowGone: () => void;
  onSplit: (p: Person, word: string) => void;
  menu: (p: Person) => ReactNode;
}) {
  const [ref, width] = useWidth(600);
  // 地址里记真名：显示名可能和另一个人的名字相同。
  const active = people.find((p) => search.name !== undefined && p.words.includes(search.name));
  // 展开的行总是列出来：刚加上的名字可能排在很后面。
  const shown = people.filter((p, i) => search.all || i < SHOWN || p === active);
  // 看完章节返回时，回到刚才展开的那一行。
  const activeRow = useRef<HTMLLIElement>(null);
  // 要用花括号：新版浏览器的 scrollIntoView 返回 Promise，直接返回会被 React 当成清理函数，离开页面时报错。
  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: "center" });
  }, []);
  // 拆主名后，原来的行会换成新的一行：统计完再把焦点放回展开的那一行，除非所有者已经去了别处。
  const splitFrom = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (disabled || !splitFrom.current) return;
    if ([splitFrom.current, document.body].includes(document.activeElement as HTMLElement)) {
      if (activeRow.current) activeRow.current.querySelector("button")?.focus({ preventScroll: true });
      else onRowGone();
    }
    splitFrom.current = null;
  }, [disabled]);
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
            const pick = (i: number) => setSearch({ name: p.words[0], at: bins[Math.min(bins.length - 1, Math.max(0, i))]!.peak });
            return (
              <li key={p.main} ref={on ? activeRow : undefined}>
                <div className={cn(row, "-mx-2 rounded-lg px-2", on && "bg-muted/40")}>
                  <button
                    type="button"
                    title={p.words.join("、")}
                    aria-expanded={on}
                    onClick={() => setSearch({ name: on ? undefined : p.words[0], at: undefined })}
                    className="group/name min-h-11 min-w-0 max-sm:py-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className={cn("line-clamp-2 text-sm leading-tight wrap-anywhere underline-offset-4 group-hover/name:underline", on && "font-medium")}>
                      {/* 全名太长时在点后面换行。 */}
                      {p.name.split(new RegExp(`(?<=[${DOTS}])`)).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]))}
                    </span>
                    <span className="block text-xs text-muted-foreground tabular-nums sm:hidden">{num(p.total)} 次</span>
                    {aliasesOf(p).length > 0 && <span className="block text-xs text-muted-foreground tabular-nums">{aliasesOf(p).length} 个别称</span>}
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
                      const to = { ArrowRight: index + 1, ArrowUp: index + 1, ArrowLeft: index - 1, ArrowDown: index - 1, Home: 0, End: bins.length - 1 }[e.key];
                      if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
                      e.preventDefault();
                      pick(to);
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
                    <PersonDetail
                      bookId={bookId}
                      person={p}
                      chapters={chapters}
                      at={at}
                      disabled={disabled}
                      onSplit={(word) => {
                        // 叉会消失，焦点移到这一行的名字。
                        splitFrom.current = activeRow.current?.querySelector("button") ?? null;
                        splitFrom.current?.focus({ preventScroll: true });
                        onSplit(p, word);
                      }}
                    />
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
function PersonDetail({
  bookId,
  person,
  chapters,
  at,
  disabled,
  onSplit,
}: {
  bookId: string;
  person: Person;
  chapters: Chapters;
  at: number | null;
  disabled: boolean;
  onSplit: (word: string) => void;
}) {
  const aliases = aliasesOf(person);
  const item = (label: string, order: number) => (
    <p className="flex min-w-0 items-baseline gap-2">
      <span className="shrink-0">{label}</span>
      <ChapterLink bookId={bookId} chapters={chapters} order={order} mark={person.words} />
    </p>
  );
  return (
    <div aria-live="polite" className="grid gap-x-6 gap-y-1 rounded-lg bg-muted/60 px-3 py-2.5 text-sm text-muted-foreground sm:grid-cols-3">
      {item("首次出场", person.first)}
      {item(`最多 ${person.counts[person.peak]} 次`, person.peak)}
      {at === null ? <p>点图上的位置看是哪一章</p> : item(`选中 · ${person.counts[at]} 次`, at)}
      {aliases.length > 0 && (
        <div role="group" aria-label={`${person.name}的别称`} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 sm:col-span-3">
          <span>别称</span>
          {aliases.map((word) => (
            <span key={word} className="flex min-w-0 items-center rounded-md border bg-background pl-2 text-foreground pointer-coarse:min-h-11">
              <span className="min-w-0 wrap-anywhere">{word}</span>
              <button
                type="button"
                aria-label={`把「${word}」拆出来`}
                title={`把「${word}」拆出来`}
                disabled={disabled}
                onClick={() => onSplit(word)}
                className="ml-0.5 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 pointer-coarse:size-11"
              >
                <XIcon aria-hidden className="size-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}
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
