import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker } from "@tanstack/react-router";
import { isZipBytes, manuscriptHead, readEpubInfo, type ProcessOptions } from "@novarium/core";
import { booksQueryKey, describeError, findDuplicates, formatBytes, importBook, MAX_UPLOAD_BYTES, uploadCover } from "@/api/books";
import { fetchDefaultProcessOptions, processOptionsQueryKey } from "@/api/settings";
import { OptionsPanel } from "@/components/options-panel";
import { PreviewBrowser } from "@/components/preview-browser";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { batchClashes, batchStatus, summarize, type BatchItem, type BatchStatus } from "@/lib/batch-import";
import { guessBookName } from "@/lib/book-name";
import { processInWorker, WORKER_STALE } from "@/lib/process";
import { useProcessPreview } from "@/lib/use-process-preview";

const statusVariant: Record<BatchStatus, "default" | "secondary" | "outline" | "destructive"> = {
  等待: "outline",
  整理中: "outline",
  需检查: "destructive",
  缺书名: "destructive",
  重名: "destructive",
  可导入: "secondary",
  导入中: "outline",
  已导入: "default",
  失败: "destructive",
};

const processFailed = "整理没有完成，可以重试，或移出后单独导入以调整整理选项。";

/** 一次导入多本 TXT 或 EPUB：逐本整理，所有者看过列表后一起导入。不运行刮削与 AI。 */
export function BatchImport({ files, rejected, onExit }: { files: File[]; rejected: { name: string; reason: string }[]; onExit: () => void }) {
  const queryClient = useQueryClient();
  const [items, setItems] = useState<BatchItem[]>(() =>
    files.map((file, key) => ({
      key,
      file,
      ...guessBookName(file.name),
      named: false,
      options: null,
      phase: "waiting",
      summary: null,
      duplicates: [],
      importAnyway: false,
      error: null,
      failedAt: null,
      bookId: null,
    })),
  );
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // 离开页面后，还在跑的整理和导入不再写回列表。
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const update = useCallback((key: number, patch: Partial<BatchItem>) => {
    if (mounted.current) setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  }, []);
  const [importing, setImporting] = useState(false);
  const [checking, setChecking] = useState<number | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  // 已开始整理的书；StrictMode 下 effect 会执行两次，不能整理两遍。
  const started = useRef(new Set<number>());

  // 每次只整理一本：几本大书同时整理会占用太多内存。打开「检查」时也暂停，它自己也在整理。
  const processing = items.some((i) => i.phase === "processing");
  const busy = processing || checking !== null;
  const next = busy ? undefined : items.find((i) => i.phase === "waiting");
  useEffect(() => {
    if (!next || started.current.has(next.key)) return;
    const item = next;
    started.current.add(item.key);
    update(item.key, { phase: "processing", error: null, failedAt: null });
    void (async () => {
      try {
        const bytes = await item.file.arrayBuffer();
        const raw = new Uint8Array(bytes);
        // EPUB 的书名、作者取自 OPF（ADR 0010）。读完再整理：processInWorker 会接管这个缓冲区。
        const info = item.named || !isZipBytes(raw) ? null : await readEpubInfo(raw);
        const named = item.named ? item : guessBookName(item.file.name, info ? "" : await manuscriptHead(raw, 1000));
        const guess = { title: info?.title ?? named.title, author: info?.author ?? named.author };
        const options =
          item.options ??
          ({ ...(await queryClient.fetchQuery({ queryKey: processOptionsQueryKey, queryFn: fetchDefaultProcessOptions })), chapterPattern: null } as ProcessOptions);
        const version = await processInWorker(bytes, options);
        if (version.text.byteLength > MAX_UPLOAD_BYTES) {
          update(item.key, { phase: "failed", failedAt: "process", error: "整理后的正文超过 100 MB 上限。" });
          return;
        }
        const duplicates = guess.title.trim() ? await findDuplicates(guess.title, guess.author) : [];
        update(item.key, {
          phase: "done",
          title: guess.title,
          author: guess.author,
          named: true,
          options,
          summary: summarize(version, options),
          duplicates,
        });
      } catch (e) {
        console.error(e);
        const stale = e instanceof Error && e.message === WORKER_STALE;
        update(item.key, { phase: "failed", failedAt: "process", error: stale ? WORKER_STALE : processFailed });
      }
    })();
  }, [next, queryClient, update]);

  /** 改了书名或作者后重新查重名。 */
  async function recheck(key: number) {
    const item = itemsRef.current.find((i) => i.key === key);
    if (!item || item.phase !== "done" || !item.title.trim()) return;
    try {
      update(key, { duplicates: await findDuplicates(item.title, item.author) });
    } catch {
      // 查重失败时导入前还会再查一次。
    }
  }

  async function importOne(key: number) {
    const item = itemsRef.current.find((i) => i.key === key);
    if (!item?.options) return;
    update(key, { phase: "importing", error: null, failedAt: null });
    try {
      // 书库可能在批量开始后有了同名书，包括本批先导入的那本。
      if (!item.importAnyway) {
        const duplicates = await findDuplicates(item.title, item.author);
        if (duplicates.length > 0) {
          update(key, { phase: "done", duplicates });
          return;
        }
      }
      // 列表只保留概况，导入时用记下的选项重新整理，避免几十本的正文同时留在内存里。
      const bytes = await item.file.arrayBuffer();
      const raw = new Uint8Array(bytes);
      // shortcut: 导入时再读一次 OPF 与封面，不把几十本的封面留在列表里；读得慢时再考虑缓存。
      const info = isZipBytes(raw) ? await readEpubInfo(raw) : null;
      const version = await processInWorker(bytes, item.options);
      const bookId = await importBook({
        title: item.title.trim(),
        author: item.author.trim(),
        intro: info?.description ?? "",
        original: item.file,
        text: version.text,
        chapters: version.chapters,
        options: item.options,
      });
      const cover = info?.cover;
      // shortcut: EPUB 封面写入失败时不提示，书照常导入，可在书详情页换封面。
      if (cover) {
        const file = new File([cover.bytes as Uint8Array<ArrayBuffer>], cover.path.split("/").pop()!, { type: cover.mediaType });
        await uploadCover(bookId, file).catch(() => undefined);
      }
      update(key, { phase: "imported", bookId });
    } catch (e) {
      console.error(e);
      update(key, { phase: "failed", failedAt: "import", error: describeError(e) });
    }
  }

  async function importAll() {
    setImporting(true);
    setChecking(null);
    for (const { key } of itemsRef.current) {
      // 每本导入前按最新列表重算：前面那本导入后，本批同名的书要跳过。
      const list = itemsRef.current;
      const item = list.find((i) => i.key === key);
      if (item && batchStatus(item, batchClashes(list).has(key)) === "可导入") await importOne(key);
    }
    await queryClient.invalidateQueries({ queryKey: booksQueryKey });
    if (mounted.current) setImporting(false);
  }

  async function retry(item: BatchItem) {
    if (item.failedAt === "process") {
      started.current.delete(item.key);
      return update(item.key, { phase: "waiting" });
    }
    setImporting(true);
    await importOne(item.key);
    await queryClient.invalidateQueries({ queryKey: booksQueryKey });
    if (mounted.current) setImporting(false);
  }

  const clashes = batchClashes(items);
  const statusOf = (i: BatchItem) => batchStatus(i, clashes.has(i.key));
  const counts = items.reduce<Partial<Record<BatchStatus, number>>>((n, i) => {
    const s = statusOf(i);
    return { ...n, [s]: (n[s] ?? 0) + 1 };
  }, {});
  const ready = counts["可导入"] ?? 0;
  const waiting = (counts["等待"] ?? 0) + (counts["整理中"] ?? 0);
  const left = items.filter((i) => i.phase !== "imported").length;
  const blocker = useBlocker({ shouldBlockFn: () => left > 0, enableBeforeUnload: () => left > 0, disabled: left === 0, withResolver: true });
  const locked = importing;

  return (
    <section aria-labelledby="batch-title" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="batch-title" className="font-heading text-xl font-semibold">
          批量导入 {items.length} 本
        </h2>
        <Button variant="outline" size="sm" disabled={locked || processing} onClick={() => (left > 0 ? setConfirmExit(true) : onExit())}>
          重新选择文件
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        逐本用默认整理选项整理，看过后点「导入全部可导入的」。需检查、缺书名和重名的书不会导入；刮削和 AI 识别可在导入后到书详情页进行。
      </p>
      {rejected.length > 0 && (
        <div className="rounded-lg border px-3 py-2 text-sm">
          <p className="font-medium">以下 {rejected.length} 个文件没有加入：</p>
          <ul className="mt-1 list-disc pl-5 text-muted-foreground">
            {rejected.map((r) => (
              <li key={r.name}>
                {r.name}：{r.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      <ul aria-label="批量导入的书" className="flex flex-col divide-y rounded-xl border">
        {items.map((item) => {
          const status = statusOf(item);
          const clash = clashes.has(item.key);
          const editable = item.phase === "done" && !locked;
          return (
            <li key={item.key} aria-label={item.file.name} className="flex flex-col gap-2 p-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant={statusVariant[status]}>{status}</Badge>
                <span className="min-w-0 flex-1 truncate text-muted-foreground" title={item.file.name}>
                  {item.file.name}
                </span>
                {item.summary && (
                  <span className="text-muted-foreground tabular-nums">
                    {item.summary.chapters} 章{item.summary.volumes > 0 && ` · ${item.summary.volumes} 卷`} · {formatBytes(item.summary.bytes)}
                    {item.summary.pending > 0 && <span className="text-destructive"> · {item.summary.pending} 处异常待处理</span>}
                  </span>
                )}
              </div>
              {item.phase === "imported" && item.bookId ? (
                <p className="text-sm">
                  《{item.title}》已导入。
                  <Link to="/books/$bookId" params={{ bookId: item.bookId }} className="underline">
                    查看
                  </Link>
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    aria-label={`书名：${item.file.name}`}
                    placeholder="书名"
                    value={item.title}
                    disabled={!editable}
                    className="pointer-coarse:h-11"
                    onChange={(e) => update(item.key, { title: e.target.value })}
                    onBlur={() => void recheck(item.key)}
                  />
                  <Input
                    aria-label={`作者：${item.file.name}`}
                    placeholder="作者"
                    value={item.author}
                    disabled={!editable}
                    className="pointer-coarse:h-11"
                    onChange={(e) => update(item.key, { author: e.target.value })}
                    onBlur={() => void recheck(item.key)}
                  />
                </div>
              )}
              {item.error && (
                <p role="alert" className="text-sm text-destructive">
                  {item.error}
                </p>
              )}
              {item.phase === "done" && (item.duplicates.length > 0 || clash) && (
                <p className="text-sm text-muted-foreground">
                  {item.duplicates.length > 0
                    ? `书库中已有同名同作者的书${item.duplicates.map((d) => `《${d.title}》（${d.chapterCount} 章）`).join("、")}。`
                    : "和本批前面的一本书同名同作者。"}
                  {item.importAnyway ? "将作为新书导入，已有的书不变。" : "默认跳过。"}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {item.phase === "done" && (
                  <Button
                    size="sm"
                    variant={status === "需检查" ? "default" : "outline"}
                    aria-expanded={checking === item.key}
                    disabled={locked}
                    className="pointer-coarse:h-11"
                    onClick={() => setChecking((k) => (k === item.key ? null : item.key))}
                  >
                    {checking === item.key ? "收起检查" : "检查"}
                  </Button>
                )}
                {item.phase === "done" && (item.duplicates.length > 0 || clash) && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={locked}
                    className="pointer-coarse:h-11"
                    onClick={() => update(item.key, { importAnyway: !item.importAnyway })}
                  >
                    {item.importAnyway ? "改为跳过" : "仍导入为新书"}
                  </Button>
                )}
                {item.phase === "failed" && (
                  <Button size="sm" variant="outline" disabled={locked} className="pointer-coarse:h-11" onClick={() => void retry(item)}>
                    重试
                  </Button>
                )}
                {(item.phase === "done" || item.phase === "failed" || item.phase === "waiting") && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={locked}
                    className="text-muted-foreground pointer-coarse:h-11"
                    onClick={() => {
                      if (checking === item.key) setChecking(null);
                      setItems((list) => list.filter((i) => i.key !== item.key));
                    }}
                  >
                    移出
                  </Button>
                )}
              </div>
              {checking === item.key && item.options && (
                <CheckPanel item={item} onBusy={setCheckBusy} onChange={(options, summary) => update(item.key, { options, summary })} />
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p aria-live="polite" className="text-muted-foreground">
          {(Object.entries(counts) as [BatchStatus, number][]).map(([s, n]) => `${s} ${n}`).join(" · ")}
        </p>
        <Button disabled={locked || checkBusy || ready === 0 || waiting > 0} className="min-h-11 md:min-h-0" onClick={() => void importAll()}>
          {importing ? "导入中…" : `导入全部可导入的（${ready}）`}
        </Button>
      </div>
      <ConfirmDialog
        open={confirmExit}
        onOpenChange={setConfirmExit}
        title="重新选择文件？"
        description={`还有 ${left} 本没有导入，重新选择后这个列表会清空。`}
        confirmLabel="重新选择"
        confirmVariant="destructive"
        onConfirm={onExit}
      />
      <ConfirmDialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => !open && blocker.reset?.()}
        title="离开导入页？"
        description={`还有 ${left} 本没有导入，离开后要重新选择文件。`}
        confirmLabel="离开"
        confirmVariant="destructive"
        onConfirm={() => blocker.proceed?.()}
      />
    </section>
  );
}

/** 「检查」：用这本书记下的整理选项重新整理，显示与单本导入相同的选项和预览；修复与忽略记回这本书。 */
function CheckPanel({
  item,
  onChange,
  onBusy,
}: {
  item: BatchItem;
  onChange: (options: ProcessOptions, summary: BatchItem["summary"]) => void;
  /** 检查里正在整理时，列表不能导入，选项还没记回来。 */
  onBusy: (busy: boolean) => void;
}) {
  const { options, preview, processing, error, run, patchOptions } = useProcessPreview();
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const { file } = item;
  const initial = useRef(item.options!);
  useEffect(() => {
    let live = true;
    void file.arrayBuffer().then((b) => {
      if (!live) return;
      setBytes(b);
      void run(b, initial.current);
    });
    return () => {
      live = false;
    };
    // run 每次渲染都是新函数；只在打开时整理一次。
  }, [file]);
  const report = useRef(onChange);
  report.current = onChange;
  // 每次整理或忽略后，把选项和概况记回列表。
  useEffect(() => {
    if (preview) report.current(preview.options, summarize(preview.version, preview.options));
  }, [preview]);
  useEffect(() => onBusy(processing || !preview), [processing, preview, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);
  const rerun = (next: ProcessOptions) => bytes && void run(bytes, next);
  return (
    <div className="flex flex-col gap-3 rounded-xl border p-3">
      {options && <OptionsPanel options={options} onChange={rerun} disabled={processing} />}
      {processing && !preview && <p className="text-sm text-muted-foreground">整理中…</p>}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {preview && (
        <PreviewBrowser
          version={preview.version}
          options={preview.options}
          onChangeOptions={rerun}
          onPatchOptions={patchOptions}
          disabled={processing}
        />
      )}
    </div>
  );
}
