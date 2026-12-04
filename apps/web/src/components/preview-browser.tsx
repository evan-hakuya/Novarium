import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { NOTICE_WORDS, type ProcessOptions } from "@novarium/core";
import { Link } from "@tanstack/react-router";
import { PencilIcon, TriangleAlertIcon } from "lucide-react";
import { ChapterBrowser, ChapterText } from "@/components/chapter-browser";
import { NumberReviewPanel } from "@/components/number-review-panel";
import { TextSearch } from "@/components/text-search";
import { Button } from "@/components/ui/button";
import type { AiReviewItem } from "@/lib/ai-review";
import { EDIT_LIMIT_TEXT, editParagraph, orphanEdits } from "@/lib/manual-edits";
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
  editable = false,
  initialEditing = false,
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
  /** 显示「编辑」开关（ADR 0008）；批量导入不支持编辑。 */
  editable?: boolean;
  /** 打开时就进入编辑模式（书详情页的「编辑」入口）。 */
  initialEditing?: boolean;
}) {
  const [selected, setSelected] = useState(0);
  const [reveal, setReveal] = useState(0);
  const [editing, setEditing] = useState(editable && initialEditing);
  const [limitHit, setLimitHit] = useState(false);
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
  const orphans = useMemo(() => orphanEdits(options, version.orphans), [options, version.orphans]);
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
      {orphans.length > 0 && (
        <section aria-labelledby="orphan-edits" className="flex flex-col gap-2 rounded-lg border border-amber-500/50 p-3 text-sm">
          <h3 id="orphan-edits" className="flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
            <TriangleAlertIcon aria-hidden className="size-4" />
            失效的手动修改 {orphans.length} 处
          </h3>
          <p className="text-xs text-muted-foreground">
            找不到这些修改原来指向的那一行（整理选项、替换规则或原稿改过）。删除后才能保存，需要时在正文中重新修改。
          </p>
          <ul className="flex flex-col gap-1">
            {orphans.map((o) => (
              <li key={o.key} className="flex items-center justify-between gap-3">
                <span className="min-w-0 break-all">{o.text}</span>
                <Button size="xs" variant="outline" disabled={disabled} onClick={() => onChangeOptions(o.remove(options))}>
                  删除
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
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
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <TextSearch
            chapters={version.chapters}
            textOf={textOf}
            onJump={(hit) => {
              setSelected(hit.order);
              setTarget({ order: hit.order, line: hit.kind === "body" ? { start: hit.start, end: hit.end } : undefined, open: true });
              setReveal((n) => n + 1);
            }}
          />
        </div>
        {editable && (
          <Button
            variant={editing ? "default" : "outline"}
            aria-pressed={editing}
            // 读屏名字固定为「编辑」，按下状态由 aria-pressed 表达；「编辑中」只是看得见的文字。
            aria-label="编辑"
            onClick={() => {
              setEditing(!editing);
              setLimitHit(false);
            }}
          >
            <PencilIcon aria-hidden />
            {editing ? "编辑中" : "编辑"}
          </Button>
        )}
      </div>
      {editing && (
        <p id="edit-mode-hint" className="text-xs text-muted-foreground">
          点击正文中的一段修改它。每次修改后重新整理全书，修改记在整理选项中，保存后才生效。
          {limitHit && (
            <span role="alert" className="text-destructive">
              {" "}
              {EDIT_LIMIT_TEXT}，这次修改没有记录。
            </span>
          )}
        </p>
      )}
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
            highlight={target?.order === c.order && !editing ? target.line : undefined}
            editDisabled={disabled}
            onEditLine={
              editing
                ? (line, k, next) => {
                    const updated = editParagraph(options, version, version.chapters[c.order]!, line, k, next);
                    setLimitHit(!updated);
                    if (updated) onChangeOptions(updated);
                  }
                : undefined
            }
          />
        )}
      />
    </div>
  );
}
