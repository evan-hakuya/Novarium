import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftIcon } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useBlocker, useNavigate } from "@tanstack/react-router";
import type { ProcessOptions } from "@novarium/core";
import { booksQueryKey, describeError, fetchBook, fetchOriginal, formatBytes, saveNewVersion } from "@/api/books";
import { fetchDefaultProcessOptions, processOptionsQueryKey } from "@/api/settings";
import { AiReviewToolbar } from "@/components/ai-review-toolbar";
import { ChapterSourceRow } from "@/components/chapter-source-row";
import { OptionsPanel } from "@/components/options-panel";
import { PreviewBrowser, StaleLink } from "@/components/preview-browser";
import { ImageSourceContext, useLocalImageSource } from "@/lib/epub-images";
import { useBarHeight } from "@/lib/phone-bar";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { countPending, reviewNumbers } from "@/lib/number-review";
import { markJustImported } from "@/lib/import-notice";
import { orphanCount } from "@/lib/manual-edits";
import { locateSpot, spotFromCookie } from "@/lib/landing";
import { chapterText, locateChapter, volumeChange as describeVolumes, volumeNames } from "@/lib/process";
import { useAiReview } from "@/lib/use-ai-review";
import { useProcessPreview } from "@/lib/use-process-preview";

const route = getRouteApi("/owner/books/$bookId/reprocess");
const stepText = { original: "上传原稿", text: "上传新版本正文", index: "保存章节索引并切换版本" } as const;

/** 阅读客户端目录里看得到的内容：章节名与卷名。 */
const tocKey = (chapters: readonly { title: string; volume?: string | null }[]) => JSON.stringify(chapters.map((c) => [c.volume ?? null, c.title]));

// 重新整理：从原稿按新的整理选项生成新版本，保存后切换为当前版本。
export function ReprocessPage() {
  const { bookId } = route.useParams();
  const { edit, chapter, at } = route.useSearch();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const detail = useQuery({ queryKey: ["books", bookId], queryFn: () => fetchBook(bookId) });
  const original = useQuery({ queryKey: ["books", bookId, "original"], queryFn: () => fetchOriginal(bookId), staleTime: Infinity, gcTime: 0 });
  const manuscript = original.data?.bytes;
  const { options, preview, processing, error, setError, run, patchOptions } = useProcessPreview();
  const [saveStep, setSaveStep] = useState<string | null>(null);
  const [editing, setEditing] = useState(!!edit);
  // 手机上摘要行和「保存为新版本」固定在屏幕底部，和导入页的步骤栏一样（#249）。
  const barRef = useRef<HTMLDivElement>(null);
  useBarHeight(barRef, !!preview);
  const rerun = useCallback((next: ProcessOptions) => manuscript && void run(manuscript, next), [manuscript, run]);
  const review = useAiReview({ bytes: manuscript ?? null, preview, processing, onChangeOptions: rerun });
  const images = useLocalImageSource(manuscript);
  const pending = useMemo(
    () => (preview ? countPending(reviewNumbers(preview.version.chapters, preview.options)) : 0) + review.pendingCount,
    [preview, review.pendingCount],
  );

  // 初始值为当前版本记录的整理选项（服务端已补齐早期版本缺少的字段）。
  useEffect(() => {
    if (detail.data && manuscript && !options) {
      void run(manuscript, detail.data.version.options);
    }
  }, [detail.data, manuscript, options, run]);

  // 整理选项（含手动修改与异常处理）与当前版本不同时，离开或刷新前先确认（#240）。保存成功后跳转不再拦截。
  const savedRef = useRef(false);
  // 选项里的修改记录可达上万条，只在选项或当前版本变化时比较一次。
  const unsaved = useMemo(
    () => !!options && !!detail.data && JSON.stringify(options) !== JSON.stringify(detail.data.version.options),
    [options, detail.data],
  );
  const shouldBlockLeave = useCallback(() => unsaved && !savedRef.current, [unsaved]);
  const blocker = useBlocker({ shouldBlockFn: shouldBlockLeave, enableBeforeUnload: shouldBlockLeave, disabled: !unsaved, withResolver: true });

  async function useLibraryFilterWords() {
    if (!options || !manuscript) return;
    const defaults = await queryClient.fetchQuery({ queryKey: processOptionsQueryKey, queryFn: fetchDefaultProcessOptions });
    void run(manuscript, { ...options, filterWords: defaults.filterWords, filterMaxLineLength: defaults.filterMaxLineLength });
  }

  async function onSave() {
    if (!preview || !detail.data) return;
    const current = detail.data;
    setError(null);
    try {
      await saveNewVersion(
        bookId,
        { text: preview.version.text, chapters: preview.version.chapters, options: preview.options },
        (step) => setSaveStep(stepText[step]),
        undefined,
        // 取自原稿的回应，不用 detail：它会在后台刷新，内存里的原稿不会。
        original.data?.versionId,
      );
      savedRef.current = true;
      if (chapter !== undefined) markJustImported(bookId, tocKey(current.chapters) === tocKey(preview.version.chapters) ? "savedText" : "savedToc");
      await review.clearCache();
      await queryClient.invalidateQueries({ queryKey: ["books", bookId] });
      await queryClient.invalidateQueries({ queryKey: booksQueryKey });
      await navigate({ to: "/books/$bookId", params: { bookId } });
    } catch (e) {
      savedRef.current = false;
      setError(describeError(e));
    } finally {
      setSaveStep(null);
    }
  }

  const loadError = detail.error ?? original.error;
  if (loadError || !detail.data || !manuscript || !options) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">重新整理</h1>
        {loadError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>{describeError(loadError)}</span>
            <Button
              size="xs"
              variant="outline"
              disabled={detail.isFetching || original.isFetching}
              onClick={() => {
                if (detail.isError) void detail.refetch();
                if (original.isError) void original.refetch();
              }}
            >
              重试
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">读取原稿…</p>
        )}
      </div>
    );
  }

  const saving = saveStep !== null;
  const current = detail.data;
  const version = preview?.version;
  const orphans = orphanCount(version);
  const initialChapter = version && chapter !== undefined ? locateChapter(current.chapters, version.chapters, chapter) : undefined;
  /** 从阅读客户端过来时正在读的那一段；正文长度和保存的版本不同时位置不可靠，不给（#436）。 */
  const initialSpot = () => {
    const [before, now] = [current.chapters[chapter!], version?.chapters[initialChapter!]];
    if (!before || !now || before.byteLength !== now.byteLength) return null;
    return locateSpot(chapterText(version!.text, now), now.title, at ?? spotFromCookie(bookId));
  };
  const volumeChange = describeVolumes(volumeNames(current.chapters), version ? volumeNames(version.chapters) : []);
  // 摘要行和编辑工具栏共用一个按钮：编辑时滚到哪里都够得着（#249）。
  const saveButton = (
    <Button onClick={onSave} disabled={processing || saving || pending > 0 || orphans > 0 || !!review.progress}>
      保存为新版本
    </Button>
  );

  return (
    <div className="flex flex-col gap-4 max-md:pb-[calc(var(--phone-bar-h,0px)+var(--replace-bar-h,0px))]">
      <Link to="/books/$bookId" params={{ bookId }} className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeftIcon aria-hidden className="size-4 shrink-0" />
        {current.book.title}
      </Link>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">重新整理</h1>
      <p className="text-sm text-muted-foreground">
        从原稿 {current.book.originalName} 按下面的整理选项重新整理。保存后新版本成为当前版本，旧版本保留 30 天，可以回退，原稿不变。
      </p>

      {/* 编辑时整理选项收起，编辑区直接出现在首屏（#241、#243）。 */}
      {/* 手机上编辑时整理选项整行隐藏，给正文腾地方（#249）。 */}
      {version?.epub && (
        <div className={editing ? "max-md:hidden" : undefined}>
          <ChapterSourceRow epub={version.epub} options={options} onChange={(next) => void run(manuscript, next)} disabled={saving} />
        </div>
      )}
      <div className={editing ? "max-md:hidden" : undefined}>
        <OptionsPanel
          options={options}
          onChange={(next) => void run(manuscript, next)}
          disabled={saving}
          open={!editing}
          byToc={version?.epub?.byToc}
        />
      </div>
      <div className={cn("flex flex-wrap items-center gap-2 text-xs text-muted-foreground", editing && "max-md:hidden")}>
        当前版本使用 {options.filterWords.length} 个过滤词。
        <Button variant="outline" size="xs" disabled={saving || processing} onClick={useLibraryFilterWords}>
          改用书库当前的过滤词表
        </Button>
      </div>

      {/* 固定一行高度：整理开始和结束时下面的预览不上下跳。 */}
      <p className="min-h-5 text-sm text-muted-foreground">{saveStep ?? (processing ? "整理中…" : "")}</p>
      {error && <p role="alert" className="whitespace-pre-wrap text-sm text-destructive">{error}</p>}

      {version && (
        <>
          <div
            ref={barRef}
            className="flex items-center justify-between gap-3 text-sm text-muted-foreground max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-10 max-md:border-t max-md:bg-background max-md:px-4 max-md:pt-3 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          >
            <span>
              当前 {current.chapters.length} 章{volumeChange.before} → 新版本 {version.chapters.length} 章{volumeChange.after}
              {volumeChange.renamed && "（卷名有变化）"} · 整理后{" "}
              {formatBytes(version.text.byteLength)}
              {pending > 0 && <span className="text-destructive"> · 还有 {pending} 处章节异常待处理</span>}
              {orphans > 0 && (
                <span>
                  {" · "}
                  <StaleLink count={orphans} />
                </span>
              )}
            </span>
            {/* 宽屏编辑时保存按钮在编辑工具栏里，这里不再放第二个（#260）。 */}
            <span className={editing ? "md:hidden" : undefined}>{saveButton}</span>
          </div>
          <ImageSourceContext.Provider value={images}>
            <PreviewBrowser
              version={version}
              options={preview.options}
              onChangeOptions={(next) => void run(manuscript, next)}
              onPatchOptions={patchOptions}
              aiItems={review.items}
              aiAvailable={review.available}
              toolbar={<AiReviewToolbar ai={review} disabled={saving || processing} byToc={version.epub?.byToc} />}
              disabled={saving || processing}
              editable
              initialEditing={edit}
              initialChapter={initialChapter}
              initialSpot={initialSpot}
              onEditingChange={setEditing}
              // 手机上保存在底栏，编辑工具栏里只在宽屏显示。
              saveAction={<span className="max-md:hidden">{saveButton}</span>}
              applyLabel="保存为新版本"
            />
          </ImageSourceContext.Provider>
        </>
      )}
      <ConfirmDialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => !open && blocker.reset?.()}
        title="离开重新整理页？"
        description="整理选项或手动修改还没有保存为新版本，离开后会丢失。"
        confirmLabel="离开"
        confirmVariant="destructive"
        onConfirm={() => blocker.proceed?.()}
      />
    </div>
  );
}
