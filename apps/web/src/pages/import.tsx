import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isZipBytes, manuscriptHead, readEpubInfo, type ProcessOptions } from "@novarium/core";
import { Link, useBlocker, useNavigate } from "@tanstack/react-router";
import {
  booksQueryKey,
  describeError,
  emptyDescription,
  findDuplicates,
  formatBytes,
  formatDateTime,
  importBook,
  MAX_UPLOAD_BYTES,
  saveNewVersion,
  uploadCover,
  type DuplicateBook,
} from "@/api/books";
import { fetchDefaultProcessOptions, processOptionsQueryKey } from "@/api/settings";
import {
  activeSources,
  applyScrape,
  fetchScrapeStatus,
  scrapeFailureReason,
  scrapeStatusQueryKey,
  sourceNames,
  type ScrapeField,
  type ScrapeSelection,
  type ScrapedBook,
  type ScrapeSourceId,
} from "@/api/scrape";
import { SuggestionLine, useAiMetadata } from "@/components/ai-metadata";
import { AiReviewToolbar } from "@/components/ai-review-toolbar";
import { BatchImport } from "@/components/batch-import";
import { ChapterSourceRow } from "@/components/chapter-source-row";
import { OptionsPanel } from "@/components/options-panel";
import { useBarHeight } from "@/lib/phone-bar";
import { PreviewBrowser, showOrphanPanel, StaleLink } from "@/components/preview-browser";
import { BookCover, BookLabels } from "@/components/book-metadata";
import { BookDescriptionView } from "@/components/book-description";
import { RemoteCover, ScrapeDialog, type ScrapeApply } from "@/components/scrape-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { guessBookName } from "@/lib/book-name";
import { splitBatchFiles } from "@/lib/batch-import";
import { ImageSourceContext, useLocalImageSource } from "@/lib/epub-images";
import { markJustImported } from "@/lib/import-notice";
import { hashBytes } from "@/lib/ai-cache";
import { deleteDraft, DRAFT_VERSION, loadDraft, saveDraft, usableDraft, type ImportDraft } from "@/lib/import-draft";
import { manualEntries, orphanCount } from "@/lib/manual-edits";
import { applyToTarget, mergeSelection } from "@/lib/scrape-preview";
import { countPending, reviewNumbers } from "@/lib/number-review";
import { volumeNames } from "@/lib/process";
import { useAiReview } from "@/lib/use-ai-review";
import { useProcessPreview } from "@/lib/use-process-preview";
import { cn } from "@/lib/utils";

interface Source {
  file: File;
  bytes: ArrayBuffer;
  /** EPUB 自带的封面，导入后写入（ADR 0010）。 */
  cover?: File | null;
}

const stepText = { original: "上传原稿", text: "上传整理后的正文", index: "保存章节索引" } as const;

/** 导入的四步。手机上一屏只显示一步。 */
const stepTitles = ["原稿", "书目信息", "检查章节", "确认导入"] as const;

/**
 * 导入页选定的刮削结果。selection 只含导入成功后才写入的部分（表单以外的字段与列表）；books 是读到的各源作品，
 * 再次刮削时用来算出「书上现有」（#332）；title 是刮削到的书名；before 是填入前的表单值，取消时恢复。
 */
interface ScrapePick {
  selection: ScrapeSelection;
  books: Partial<Record<ScrapeSourceId, ScrapedBook>>;
  /** 各源作品的书页，空字符串表示没有书页。 */
  urls: Partial<Record<ScrapeSourceId, string>>;
  before: { title: string; author: string; intro: string };
}

/** 导入后要写入的项的文字，例如「标签、封面」。 */
const lateText = (s: ScrapeSelection) =>
  [...new Set([...Object.keys(s.lists), ...Object.keys(s.fields)])].map((f) => lateFieldText[f as ScrapeField]).join("、");

/** 导入成功后才写入的字段。书名、作者、简介直接填进表单。 */
const lateFieldText: Partial<Record<ScrapeField, string>> = {
  tags: "标签",
  cover: "封面",
  genre: "分类",
  subgenre: "子分类",
  status: "连载状态",
  aliases: "别名",
  authorEn: "作者英文名",
  wordCount: "源站字数",
  released: "首发日期",
  sourceUpdatedAt: "源站更新",
  facets: "平台标记",
  mature: "成人向",
  sourceUrl: "源站链接",
  alsoOn: "其他平台",
};

const orphanText = (n: number) => `还有 ${n} 处失效的手动修改`;

export function ImportPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [source, setSource] = useState<Source | null>(null);
  const { options, preview, processing, error, setError, run, reset, patchOptions } = useProcessPreview();
  const [uploadStep, setUploadStep] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [intro, setIntro] = useState("");
  const ai = useAiMetadata(source);
  // 错误显示在引发它的那一步：整理出错在「检查章节」，导入出错在「确认导入」。
  const [errorAt, setErrorAt] = useState<"process" | "import">("process");
  const rerun = useCallback(
    (next: ProcessOptions) => {
      if (!source) return;
      setErrorAt("process");
      void run(source.bytes, next);
    },
    [source, run],
  );
  const review = useAiReview({ bytes: source?.bytes ?? null, preview, processing, onChangeOptions: rerun });
  const images = useLocalImageSource(source?.bytes);
  // 书库中同名的书；不为 null 时等待所有者选择导入方式。
  const [duplicates, setDuplicates] = useState<DuplicateBook[] | null>(null);
  // 没有填写刮削源密钥时不显示刮削入口。
  const scrapeStatus = useQuery({ queryKey: scrapeStatusQueryKey, queryFn: fetchScrapeStatus, staleTime: 60_000 });
  const [scraping, setScraping] = useState(false);
  const [scrapePick, setScrapePick] = useState<ScrapePick | null>(null);
  // 书已导入、但写入刮削的标签或封面失败时，显示原因与书的链接。
  const [scrapeFailure, setScrapeFailure] = useState<{ bookId: string; what: string; reason: string } | null>(null);
  // 手机上显示的那一步（1–4）。其他步骤只是隐藏、不卸载，换步或旋转屏幕不丢状态。
  const [phoneStep, setPhoneStep] = useState(1);
  // 预览是否在编辑模式，编辑时收起整理选项（#243）。
  const [editing, setEditing] = useState(false);
  // 一次选了多个文件时进入批量导入。
  const [batch, setBatch] = useState<ReturnType<typeof splitBatchFiles<File>> | null>(null);
  // 未导入的手动修改草稿（#287）：原稿哈希，以及打开时找到、等所有者决定的那份草稿。
  const [draftHash, setDraftHash] = useState<string | null>(null);
  const [draftOffer, setDraftOffer] = useState<ImportDraft | null>(null);
  // 导入完成后立即置 true，让跳转书详情页不触发离开确认。
  const importedRef = useRef(false);
  // 已导入或确认离开：这份原稿不再存草稿，免得删了又被写回（#287）。
  const draftClosed = useRef(false);
  // 每选一次文件加一；迟到的上一份文件的哈希和草稿不再生效。
  const fileSeq = useRef(0);
  const dropDraft = (close = false) => {
    if (close) draftClosed.current = true;
    setDraftOffer(null);
    if (draftHash) void deleteDraft(draftHash).catch(() => undefined);
  };
  const hasEdits = !!options && manualEntries(options).length > 0;
  // 有手动修改就存草稿，没有了就删。提示挂着时不存，免得默认选项盖掉它；
  // 提示挂着却已经动手改了，当作放弃那份旧草稿，存新的，不让刷新丢掉新修改，也不让「恢复」盖掉它。
  if (draftOffer && hasEdits) setDraftOffer(null);
  useEffect(() => {
    if (!draftHash || draftOffer || !options || draftClosed.current) return;
    void (hasEdits ? saveDraft({ v: DRAFT_VERSION, hash: draftHash, options, at: Date.now() }) : deleteDraft(draftHash)).catch(() => undefined);
  }, [draftHash, draftOffer, options, hasEdits]);
  const shouldBlockLeave = useCallback(() => !!preview && !importedRef.current, [preview]);
  const blocker = useBlocker({
    shouldBlockFn: shouldBlockLeave,
    enableBeforeUnload: shouldBlockLeave,
    disabled: !preview,
    withResolver: true,
  });

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    if (files.length > 1) {
      reset();
      setSource(null);
      setBatch(splitBatchFiles(files));
      return;
    }
    const file = files[0];
    if (!file) return;
    importedRef.current = false;
    reset();
    setSource(null);
    setDraftHash(null);
    setDraftOffer(null);
    draftClosed.current = false;
    const seq = ++fileSeq.current;
    setScrapePick(null);
    setScrapeFailure(null);
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(`文件大小为 ${formatBytes(file.size)}，超过 100 MB 上限。`);
      return;
    }
    try {
      const bytes = await file.arrayBuffer();
      const raw = new Uint8Array(bytes);
      // EPUB 的书名、作者、简介与封面取自 OPF，优先于从文件名猜（ADR 0010）。
      const info = isZipBytes(raw) ? await readEpubInfo(raw) : null;
      const guess = guessBookName(file.name, info ? "" : await manuscriptHead(raw, 1000));
      setTitle(info?.title ?? guess.title);
      setAuthor(info?.author ?? guess.author);
      setIntro(info?.description ?? "");
      const cover = info?.cover
        ? new File([info.cover.bytes as Uint8Array<ArrayBuffer>], info.cover.path.split("/").pop()!, { type: info.cover.mediaType })
        : null;
      const defaults = await queryClient.fetchQuery({
        queryKey: processOptionsQueryKey,
        queryFn: fetchDefaultProcessOptions,
      });
      const src = { file, bytes, cover };
      setSource(src);
      focusStep.current = true;
      setPhoneStep(2);
      // 先找草稿再整理：草稿读出来之前不自动存，免得默认选项盖掉它。浏览器不给用 IndexedDB 时照常导入。
      const hash = await hashBytes(bytes);
      const draft = usableDraft(await loadDraft(hash).catch(() => undefined), Date.now());
      if (seq !== fileSeq.current) return;
      setDraftOffer(draft ?? null);
      setDraftHash(hash);
      await run(src.bytes, { ...defaults, chapterPattern: null });
    } catch (e) {
      setError(describeError(e));
    }
  }

  async function onSubmit() {
    if (!source || !preview) return;
    setErrorAt("import");
    setError(null);
    try {
      const found = await findDuplicates(title);
      if (found.length > 0) {
        setDuplicates(found);
        return;
      }
      await importAsNewBook();
    } catch (e) {
      setError(describeError(e));
    }
  }

  async function importAsNewBook() {
    if (!source || !preview) return;
    const { version, options: used } = preview;
    setDuplicates(null);
    setErrorAt("import");
    setError(null);
    try {
      const id = await importBook(
        { title, author, intro, original: source.file, text: version.text, chapters: version.chapters, options: used },
        (step) => setUploadStep(stepText[step]),
      );
      // shortcut: EPUB 封面写入失败时不提示，书照常导入，可在书详情页换封面；需要时改为和刮削失败一样提示。
      if (source.cover) await uploadCover(id, source.cover).catch(() => undefined);
      await review.clearCache();
      dropDraft(true);
      await queryClient.invalidateQueries({ queryKey: booksQueryKey });
      if (!(await applyPickAfterImport(id))) return;
      importedRef.current = true;
      markJustImported(id, "book");
      await navigate({ to: "/books/$bookId", params: { bookId: id } });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setUploadStep(null);
    }
  }

  /** 把这份原稿作为已有书的新版本：替换原稿，按重新整理的流程生成并切换版本。 */
  async function importAsNewVersion(bookId: string) {
    if (!source || !preview) return;
    const { version, options: used } = preview;
    setDuplicates(null);
    setErrorAt("import");
    setError(null);
    try {
      await saveNewVersion(
        bookId,
        { text: version.text, chapters: version.chapters, options: used },
        (step) => setUploadStep(stepText[step]),
        source.file,
      );
      await review.clearCache();
      dropDraft(true);
      await queryClient.invalidateQueries({ queryKey: ["books"] });
      if (!(await applyPickAfterImport(bookId))) return;
      importedRef.current = true;
      markJustImported(bookId, "version");
      await navigate({ to: "/books/$bookId", params: { bookId } });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setUploadStep(null);
    }
  }

  /**
   * 导入成功后写入选定的标签与封面，并记下刮削来源。读取作品通常命中服务端缓存，不再扣点。
   * 失败时书照常导入，页面显示原因与书的链接，返回 false。
   */
  async function applyPickAfterImport(bookId: string): Promise<boolean> {
    if (!scrapePick) return true;
    const fail = (what: string, reason: string) => {
      reset();
      setSource(null);
      setScrapePick(null);
      setScrapeFailure({ bookId, what, reason });
      return false;
    };
    try {
      const { coverFailed } = await applyScrape(bookId, scrapePick.selection);
      await queryClient.invalidateQueries({ queryKey: booksQueryKey });
      return coverFailed ? fail("写入刮削的封面", "封面下载失败，其他刮削信息已写入") : true;
    } catch (e) {
      const late = lateText(scrapePick.selection);
      return fail(late ? `写入刮削的${late}` : "记下刮削来源", scrapeFailureReason(e));
    }
  }

  /** 取消刮削：恢复填入前的书名、作者、简介，导入时不写入刮削结果。 */
  function cancelScrape() {
    if (!scrapePick) return;
    setTitle(scrapePick.before.title);
    setAuthor(scrapePick.before.author);
    setIntro(scrapePick.before.intro);
    setScrapePick(null);
  }

  const uploading = uploadStep !== null;

  /**
   * 对比页确认后：书名、作者、简介写进表单（清空的简介也清空表单）；其余记下，导入成功后写入。
   * 再次刮削时和上次记下的合并：这次没动的沿用上次的来源（#332）。
   */
  const onScrapeApply: ScrapeApply = async (selection, books) => {
    const { title: t, author: a, intro: i, ...late } = selection.fields;
    // 再次刮削时保留最初的表单值，取消时恢复到刮削前。
    const before = scrapePick?.before ?? { title, author, intro };
    const scrapedTitle = t && books[t]?.title?.trim();
    const scrapedAuthor = a && books[a]?.author?.trim();
    const scrapedIntro = i && books[i]?.intro?.trim();
    if (scrapedTitle) setTitle(scrapedTitle);
    if (scrapedAuthor) setAuthor(scrapedAuthor);
    if (scrapedIntro) setIntro(scrapedIntro);
    if (selection.clear.includes("intro")) setIntro("");
    const merged = mergeSelection(scrapePick?.selection ?? null, {
      ...selection,
      fields: late,
      clear: selection.clear.filter((f) => f !== "intro"),
    });
    const allBooks = { ...scrapePick?.books, ...books };
    const urls = Object.fromEntries(Object.keys(merged.refs).map((s) => [s, allBooks[s as ScrapeSourceId]?.url ?? ""]));
    setScrapePick({ selection: merged, books: allBooks, urls, before });
  };
  // 对比页的「书上现有」：表单的书名、作者、简介，加上已经记下、导入后写入的部分。
  const scrapeBase = { title, author, intro, tags: [], coverUrl: null, ...emptyDescription };
  // 选过作品后带上作品 ID：「修改」直接打开对比页，不再搜索。
  const scrapeTarget = scrapePick
    ? {
        ...applyToTarget(scrapeBase, scrapePick.selection, scrapePick.books),
        scrapes: Object.entries(scrapePick.selection.refs).flatMap(([source, ref]) => (ref ? [{ source: source as ScrapeSourceId, ref }] : [])),
      }
    : scrapeBase;
  const scrapeConfigured = activeSources(scrapeStatus.data).length > 0;
  const busy = processing || uploading;
  const version = preview?.version;
  const pending = useMemo(
    () => (preview ? countPending(reviewNumbers(preview.version.chapters, preview.options)) : 0) + review.pendingCount,
    [preview, review.pendingCount],
  );
  const suggestion = ai.suggestion;
  const adoptAll = () => {
    if (!suggestion) return;
    if (suggestion.title) setTitle(suggestion.title);
    if (suggestion.author) setAuthor(suggestion.author);
    if (suggestion.intro) setIntro(suggestion.intro);
  };
  const hasNewSuggestion =
    !!suggestion &&
    ((!!suggestion.title && suggestion.title !== title.trim()) ||
      (!!suggestion.author && suggestion.author !== author.trim()) ||
      (!!suggestion.intro && suggestion.intro !== intro.trim()));

  const volumeCount = version ? volumeNames(version.chapters).length : 0;
  // 导入按钮禁用的全部原因，显示在按钮旁并作为它的描述。
  const blockers = [
    processing && "整理中",
    uploading && "导入中",
    !title.trim() && "填写书名后才能导入",
    pending > 0 && `还有 ${pending} 处章节异常待处理`,
    orphanCount(version) > 0 && orphanText(orphanCount(version)),
    review.progress && "AI 复核进行中",
    duplicates && "先在下方选择导入方式",
  ].filter((b): b is string => !!b);
  const errorLine = error && <p className="whitespace-pre-wrap text-sm text-destructive">{error}</p>;
  // 没有原稿时（还没选或导入后被清空）只能停在第 1 步。
  const step = source ? phoneStep : 1;
  const nextBlocked = step === 1 ? !source : step === 2 ? !options : !version || blockers.length > 0;
  const goStep = (n: number) => {
    focusStep.current = true;
    setPhoneStep(n);
  };
  // 换步后（渲染完、新的一步可见时）回到顶部并聚焦这一步的标题。只在手机上，桌面不抢焦点。
  const focusStep = useRef(false);
  useEffect(() => {
    if (!focusStep.current) return;
    focusStep.current = false;
    if (!window.matchMedia("(max-width: 767.98px)").matches) return;
    if (focusOrphans.current) {
      focusOrphans.current = false;
      return showOrphanPanel();
    }
    window.scrollTo(0, 0);
    document.getElementById(`import-step-${step}`)?.focus({ preventScroll: true });
  }, [step]);
  // 手机步骤栏里的失效提示点一下回到第 3 步的失效说明（#276）。
  const focusOrphans = useRef(false);
  const showOrphans = () => {
    if (step === 3) return showOrphanPanel();
    focusOrphans.current = true;
    goStep(3);
  };
  const barRef = useRef<HTMLElement>(null);
  useBarHeight(barRef, !!source);

  // 第 4 步和编辑工具栏共用（#249）；手机上步骤栏里另有一个。
  const importButton = (
    <Button className="max-md:hidden" aria-describedby="import-status" onClick={onSubmit} disabled={blockers.length > 0}>
      导入这本书
    </Button>
  );

  if (batch) {
    return (
      <div className="flex flex-col gap-8">
        <div className="flex flex-col gap-2">
          <Link to="/" className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:underline">
            <ArrowLeftIcon aria-hidden className="size-4 shrink-0" />
            书库
          </Link>
          <h1 className="font-heading text-3xl font-semibold tracking-tight">导入</h1>
        </div>
        <BatchImport files={batch.accepted} rejected={batch.rejected} onExit={() => setBatch(null)} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8 max-md:pb-[calc(var(--phone-bar-h,0px)+var(--replace-bar-h,0px))]">
      <div className="flex flex-col gap-2">
        <Link to="/" className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:underline">
          <ArrowLeftIcon aria-hidden className="size-4 shrink-0" />
          书库
        </Link>
        <h1 className="font-heading text-3xl font-semibold tracking-tight">导入</h1>
      </div>

      {draftOffer && (
        // 放在步骤外面：手机上停在哪一步都看得见（#287）。
        <section aria-label="未导入的修改" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/50 p-3 text-sm">
          <p className="min-w-0 flex-1">
            上次打开这份原稿时有 {manualEntries(draftOffer.options).length} 条手动修改没有导入（
            {new Date(draftOffer.at).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}）。
          </p>
          <Button
            size="sm"
            className="pointer-coarse:h-11"
            disabled={busy}
            onClick={() => {
              rerun(draftOffer.options);
              setDraftOffer(null);
            }}
          >
            恢复修改
          </Button>
          <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={busy} onClick={() => dropDraft()}>
            放弃
          </Button>
        </section>
      )}

      <Step n={1} current={step}>
        <div className="flex flex-col gap-2">
          <Label htmlFor="file">TXT 或 EPUB 文件，每个不超过 100 MB；一次选多个可批量导入（最多 50 个）</Label>
          <Input id="file" type="file" multiple accept=".txt,text/plain,.epub,application/epub+zip" disabled={busy} onChange={onFile} />
        </div>
        {/* 固定一行高度：整理开始和结束时下面的预览不上下跳（#241）。 */}
        {(source || processing) && (
          <p className="min-h-5 text-sm text-muted-foreground">{processing ? `整理中：${source?.file.name ?? ""}` : ""}</p>
        )}
        {!options && errorLine}
        {scrapeFailure && (
          <p className="text-sm text-destructive">
            书已导入，但{scrapeFailure.what}失败：{scrapeFailure.reason}。请到
            <Link to="/books/$bookId" params={{ bookId: scrapeFailure.bookId }} className="underline">
              书详情页
            </Link>
            重新刮削。
          </p>
        )}
      </Step>

      {source && (
        <Step n={2} current={step}>
          {(ai.available || scrapeConfigured) && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {scrapeConfigured && !scrapePick && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setScraping(true)}>
                  刮削
                </Button>
              )}
              {ai.available && (
                <Button size="sm" variant="outline" disabled={busy || ai.pending} onClick={ai.run}>
                  {ai.pending ? "AI 识别中…" : "AI 识别元数据"}
                </Button>
              )}
              {hasNewSuggestion && (
                <Button size="sm" variant="ghost" disabled={uploading} onClick={adoptAll}>
                  全部采用
                </Button>
              )}
              {ai.empty && <span className="text-muted-foreground">AI 没有在原稿开头找到书名、作者或简介。</span>}
              {ai.error && <span className="text-destructive">{ai.error}</span>}
            </div>
          )}
          {scrapePick && (
            // 刮削预览：导入后书页上的样子。书名、作者、简介已在下方表单里，这里不重复（#336）。
            <section aria-label="刮削预览" className="flex flex-col gap-3 rounded-lg border p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-medium">刮削预览</h3>
                <ul className="flex flex-wrap gap-1.5" aria-label="刮削来源">
                  {(Object.keys(scrapePick.selection.refs) as ScrapeSourceId[]).map((s) => (
                    <li key={s}>
                      {scrapePick.urls[s] ? (
                        <a href={scrapePick.urls[s]} target="_blank" rel="noreferrer">
                          <Badge variant="outline" className="hover:bg-muted">
                            {sourceNames[s]}
                            <ExternalLinkIcon aria-hidden />
                          </Badge>
                        </a>
                      ) : (
                        <Badge variant="outline">{sourceNames[s]}</Badge>
                      )}
                    </li>
                  ))}
                </ul>
                <span className="ml-auto flex gap-1">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setScraping(true)}>
                    修改
                  </Button>
                  <Button size="sm" variant="ghost" disabled={uploading} onClick={cancelScrape}>
                    取消刮削
                  </Button>
                </span>
              </div>
              <div className="flex gap-3">
                {scrapeTarget.coverUrl ? (
                  <RemoteCover url={scrapeTarget.coverUrl} title={title} className="h-24 w-16 sm:h-32 sm:w-24" showSize />
                ) : (
                  <BookCover book={{ id: "", title, coverKey: null }} className="h-24 w-16 sm:h-32 sm:w-24" />
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <BookLabels book={scrapeTarget} />
                  <BookDescriptionView book={scrapeTarget} />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">书名、作者、简介已填入下方表单，其余在导入后写入。</p>
            </section>
          )}
          {scrapeConfigured && (
            <ScrapeDialog
              target={scrapeTarget}
              fresh={!scrapePick}
              onApply={onScrapeApply}
              open={scraping}
              onOpenChange={setScraping}
            />
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="title">书名</Label>
              <Input id="title" value={title} disabled={uploading} onChange={(e) => setTitle(e.target.value)} />
              <SuggestionLine value={suggestion?.title ?? null} current={title} onAdopt={() => suggestion?.title && setTitle(suggestion.title)} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="author">作者</Label>
              <Input
                id="author"
                value={author}
                disabled={uploading}
                aria-describedby={author.trim() ? undefined : "author-hint"}
                onChange={(e) => setAuthor(e.target.value)}
              />
              {!author.trim() && (
                <p id="author-hint" className="text-xs text-muted-foreground">
                  没有从文件名或原稿开头识别出作者，可以手动填写
                  {(scrapeConfigured || ai.available) &&
                    `，或用上方的${[scrapeConfigured && "刮削", ai.available && "AI 识别"].filter(Boolean).join("、")}`}
                  。
                </p>
              )}
              <SuggestionLine value={suggestion?.author ?? null} current={author} onAdopt={() => suggestion?.author && setAuthor(suggestion.author)} />
            </div>
            <div className="flex flex-col gap-2 sm:col-span-2">
              <Label htmlFor="intro">简介</Label>
              <Textarea id="intro" rows={3} value={intro} disabled={uploading} onChange={(e) => setIntro(e.target.value)} />
              <SuggestionLine value={suggestion?.intro ?? null} current={intro} onAdopt={() => suggestion?.intro && setIntro(suggestion.intro)} />
            </div>
          </div>
        </Step>
      )}

      {options && source && (
        <Step n={3} current={step}>
          {/* 手机上编辑时整理选项整行隐藏，给正文腾地方（#249）。 */}
          {version?.epub && (
            <div className={editing ? "max-md:hidden" : undefined}>
              <ChapterSourceRow epub={version.epub} options={options} onChange={rerun} disabled={uploading} />
            </div>
          )}
          <div className={editing ? "max-md:hidden" : undefined}>
            <OptionsPanel
              byToc={version?.epub?.byToc}
              key={source.file.name + source.file.lastModified}
              options={options}
              onChange={rerun}
              disabled={uploading}
              // 编辑时收起（#243）；平时由使用者自己展开。
              open={editing ? false : undefined}
            />
          </div>
          {version && (
            <ImageSourceContext.Provider value={images}>
              <PreviewBrowser
                version={version}
                options={preview.options}
                onChangeOptions={rerun}
                onPatchOptions={patchOptions}
                aiItems={review.items}
                aiAvailable={review.available}
                toolbar={<AiReviewToolbar ai={review} disabled={busy} byToc={version.epub?.byToc} />}
                disabled={busy}
                editable
                onEditingChange={setEditing}
                // 手机退出编辑后焦点落到步骤栏最后一个能按的按钮（下一步或导入；被挡住时是上一步）（#285）。
                exitFocus={() => [...(barRef.current?.querySelectorAll("button") ?? [])].filter((b) => !b.disabled).at(-1)}
                // 宽屏编辑时「导入这本书」也放进编辑工具栏（#249）；手机上编辑时步骤栏收起，退出编辑后在步骤栏里导入（#264）。
                saveAction={importButton}
              />
            </ImageSourceContext.Provider>
          )}
          {errorAt === "process" && errorLine}
        </Step>
      )}

      {version && (
        <>
          <Step n={4} current={step}>
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <p id="import-status" className="text-muted-foreground">
                {version.chapters.length} 章
                {volumeCount > 0 && ` · ${volumeCount} 卷`} · 整理后{" "}
                {formatBytes(version.text.byteLength)} · 原稿原样保留
                {blockers.map((b) => (
                  <span key={b} className="max-md:hidden">
                    {" · "}
                    {b === orphanText(orphanCount(version)) ? <StaleLink count={orphanCount(version)} /> : <span className="text-destructive">{b}</span>}
                  </span>
                ))}
              </p>
              {/* 宽屏编辑时「导入这本书」在编辑工具栏里，这里不再放第二个（#260）。 */}
              {!editing && importButton}
            </div>
            {uploadStep && <p className="text-sm text-muted-foreground">{uploadStep}</p>}
            {errorAt === "import" && errorLine}
            {duplicates && (
              <section className="flex flex-col gap-3 rounded-xl border border-amber-500/50 bg-amber-50/50 p-4 text-sm dark:bg-amber-950/20">
                <p className="font-medium">
                  书库中已有同名的书。选择这份原稿的导入方式：
                </p>
                <ul className="flex flex-col gap-2">
                  {duplicates.map((book) => (
                    <li key={book.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background p-3">
                      <span>
                        《{book.title}》{book.author || "佚名"} · {book.chapterCount} 章 · 原稿 {book.originalName} · 更新于{" "}
                        {formatDateTime(book.updatedAt)}
                      </span>
                      {/* 作者不同多半是另一本书，不把会换掉它原稿的按钮放在最显眼的位置。 */}
                      <Button
                        size="sm"
                        variant={author.trim() && book.author && author.trim() !== book.author ? "outline" : "default"}
                        disabled={busy}
                        onClick={() => importAsNewVersion(book.id)}
                      >
                        作为这本书的新版本
                      </Button>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">
                  作为新版本：这本书的原稿换成这份原稿，当前版本换成本次整理结果；换下的版本保留 30 天，可以回退。作为新书：书库中另建一本，已有的书不变。
                </p>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={busy} onClick={importAsNewBook}>
                    作为新书
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDuplicates(null)}>
                    取消
                  </Button>
                </div>
              </section>
            )}
          </Step>
        </>
      )}

      {source && (
        <nav
          ref={barRef}
          aria-label="导入步骤"
          // 编辑时收起步骤栏：压在正文上的只剩吸顶编辑栏与章节翻页栏；点「退出编辑」后回来，焦点落在下一步（#264、#285）。
          className={cn("fixed inset-x-0 bottom-0 z-10 flex flex-col gap-1 border-t bg-background px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden", editing && "hidden")}
        >
          {(step >= 3 || processing) && blockers.length > 0 && (
            <p id="phone-step-blockers" className="text-xs text-destructive">
              {blockers.map((b, i) => (
                <Fragment key={b}>
                  {i > 0 && " · "}
                  {/* 失效与失效区同色（琥珀），点了去处理（#276）。 */}
                  {b === orphanText(orphanCount(version)) ? (
                    <StaleLink count={orphanCount(version)} onClick={showOrphans} />
                  ) : (
                    b
                  )}
                </Fragment>
              ))}
            </p>
          )}
          <div className="flex items-center gap-2">
            <span aria-current="step" className="mr-auto text-sm text-muted-foreground tabular-nums">
              {step} / 4 {stepTitles[step - 1]}
            </span>
            <Button variant="outline" className="min-h-11" disabled={step === 1 || uploading} onClick={() => goStep(step - 1)}>
              上一步
            </Button>
            {step < 4 ? (
              <Button
                key="next"
                className="min-h-11"
                disabled={nextBlocked}
                aria-describedby={step === 3 && blockers.length > 0 ? "phone-step-blockers" : undefined}
                onClick={() => goStep(step + 1)}
              >
                下一步
              </Button>
            ) : (
              <Button
                key="import"
                className="min-h-11"
                disabled={blockers.length > 0}
                aria-describedby={blockers.length > 0 ? "phone-step-blockers" : undefined}
                onClick={onSubmit}
              >
                导入这本书
              </Button>
            )}
          </div>
        </nav>
      )}
      <ConfirmDialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => !open && blocker.reset?.()}
        title="离开导入页？"
        description="当前整理结果尚未导入，离开后会丢失已做的修改。"
        confirmLabel="离开"
        confirmVariant="destructive"
        onConfirm={() => {
          dropDraft(true);
          blocker.proceed?.();
        }}
      />
    </div>
  );
}

/** 导入流程中的一步。桌面上依次全部显示；手机上只显示 current 那一步。 */
function Step({ n, current, children }: { n: number; current: number; children: ReactNode }) {
  return (
    <section aria-labelledby={`import-step-${n}`} className={cn("flex flex-col gap-3", n !== current && "max-md:hidden")}>
      <h2 id={`import-step-${n}`} tabIndex={-1} className="font-heading text-xl font-semibold outline-none">
        <span className="mr-2 text-muted-foreground tabular-nums">{n}</span>
        {stepTitles[n - 1]}
      </h2>
      {children}
    </section>
  );
}
