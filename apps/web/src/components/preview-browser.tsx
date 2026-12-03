import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { NOTICE_WORDS, type ProcessOptions } from "@novarium/core";
import { Link } from "@tanstack/react-router";
import { ChapterBrowser, ChapterText } from "@/components/chapter-browser";
import { NumberReviewPanel } from "@/components/number-review-panel";
import { TextSearch } from "@/components/text-search";
import type { AiReviewItem } from "@/lib/ai-review";
import { isAdvisory, pendingOrders, reviewNumbers } from "@/lib/number-review";
import { chapterText, type ProcessedVersion } from "@/lib/process";

const NO_AI_ITEMS: AiReviewItem[] = [];

/**
 * 浏览本地整理结果：章节序号异常的处理与章节正文。
 * 修复会改变正文顺序，由调用方重新整理（onChangeOptions）；忽略只改记录（onPatchOptions）。
 */
export function PreviewBrowser({
  version,
  options,
  onChangeOptions,
  onPatchOptions,
  aiItems = NO_AI_ITEMS,
  aiAvailable = false,
  toolbar,
  disabled,
}: {
  version: ProcessedVersion;
  options: ProcessOptions;
  onChangeOptions: (next: ProcessOptions) => void;
  onPatchOptions: (next: ProcessOptions) => void;
  /** AI 复核结果，与章节序号异常一起显示。 */
  aiItems?: AiReviewItem[];
  /** AI 复核是否已开启。未开启时提示正文中独立请假条/公告短行的存在。 */
  aiAvailable?: boolean;
  toolbar?: ReactNode;
  disabled?: boolean;
}) {
  const [selected, setSelected] = useState(0);
  const [reveal, setReveal] = useState(0);
  // 最近一次跳转要高亮的行或搜索结果；只在跳转到的那一章显示，换章后不再显示。
  // open：没有高亮时，窄屏也直接打开正文（搜索命中章节标题）。
  const [target, setTarget] = useState<{ order: number; line?: string | { start: number; end: number }; open?: boolean }>();
  const textOf = useCallback((order: number) => chapterText(version.text, version.chapters[order]!), [version]);
  // 重新整理后搜索结果的位置指向旧正文，不再高亮。
  const [shownVersion, setShownVersion] = useState(version);
  if (shownVersion !== version) {
    setShownVersion(version);
    setTarget(undefined);
  }
  const items = useMemo(() => [...reviewNumbers(version.chapters, options), ...aiItems], [version.chapters, options, aiItems]);
  // 挡住导入的异常所在章节标为警告，只供参考的标为提示。
  const flagged = useMemo(() => pendingOrders(items.filter((i) => !isAdvisory(i))), [items]);
  const noted = useMemo(() => pendingOrders(items.filter(isAdvisory)), [items]);
  const leaveNoteCount = useMemo(
    () =>
      aiAvailable
        ? 0
        : version.candidates.filter((c) => c.rule === "body" && c.suspicious && NOTICE_WORDS.test(c.text)).length,
    [aiAvailable, version.candidates],
  );

  // 重新整理后章节可能变少，越界时回到第一章。
  useEffect(() => {
    if (selected >= version.chapters.length) setSelected(0);
  }, [version.chapters.length, selected]);

  return (
    <div className="flex flex-col gap-4">
      <NumberReviewPanel
        items={items}
        chapterTitle={(order) => version.chapters[order]?.title ?? `#${order}`}
        onJump={(order, line) => {
          setSelected(order);
          setTarget({ order, line });
          setReveal((n) => n + 1);
        }}
        options={options}
        onChangeOptions={onChangeOptions}
        onPatchOptions={onPatchOptions}
        toolbar={toolbar}
        note={
          leaveNoteCount > 0 ? (
            <p className="text-xs text-muted-foreground">
              正文中发现 {leaveNoteCount} 处疑似请假条或作者公告短行，未开启 AI 复核时会保留在正文中；可在
              <Link to="/settings" className="underline underline-offset-2 hover:text-foreground">
                设置
              </Link>
              中开启 AI 复核，将其拆分为作者公告章节。
            </p>
          ) : undefined
        }
        disabled={disabled}
      />
      <TextSearch
        chapters={version.chapters}
        textOf={textOf}
        onJump={(hit) => {
          setSelected(hit.order);
          setTarget({ order: hit.order, line: hit.kind === "body" ? { start: hit.start, end: hit.end } : undefined, open: true });
          setReveal((n) => n + 1);
        }}
      />
      <ChapterBrowser
        chapters={version.chapters}
        selected={selected}
        onSelect={(order) => {
          setSelected(order);
          // 从列表打开别的章节后，再切回来也不再停在高亮行所在的页。
          if (order !== selected) setTarget(undefined);
        }}
        flagged={flagged}
        noted={noted}
        revealKey={reveal}
        revealTarget={target?.line || target?.open ? "content" : "list"}
        renderContent={(c) => (
          // 每次跳转换 key 重新挂载，让正文打开高亮行所在的页。
          <ChapterText
            key={`${c.order}:${reveal}`}
            text={textOf(c.order)}
            highlight={target?.order === c.order ? target.line : undefined}
          />
        )}
      />
    </div>
  );
}
