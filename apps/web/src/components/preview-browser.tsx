import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { addReplaceRule, NOTICE_WORDS, setLineKind, type ProcessOptions, type TitleKind } from "@novarium/core";
import { Link } from "@tanstack/react-router";
import { PencilIcon, TriangleAlertIcon } from "lucide-react";
import { ChapterBrowser, ChapterText } from "@/components/chapter-browser";
import { NumberReviewPanel } from "@/components/number-review-panel";
import { TextSearch } from "@/components/text-search";
import type { MenuAction } from "@/components/row-menu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { AiReviewItem } from "@/lib/ai-review";
import { EDIT_LIMIT_TEXT, editParagraph, canReplaceHit, orphanEdits, renameTitle, replaceHit, setSelectionKind, titleLineOf, type LineRef } from "@/lib/manual-edits";
import { isAdvisory, pendingOrders, reviewNumbers } from "@/lib/number-review";
import { chapterText, type ProcessedVersion } from "@/lib/process";

const NO_AI_ITEMS: AiReviewItem[] = [];

/** 手机上第一次进入编辑模式时提示长按，之后不再提示。 */
const LONG_PRESS_HINT_KEY = "novarium:long-press-hint";
function takeLongPressHint(): boolean {
  if (!matchMedia("(pointer: coarse)").matches || localStorage.getItem(LONG_PRESS_HINT_KEY)) return false;
  localStorage.setItem(LONG_PRESS_HINT_KEY, "1");
  return true;
}

/** 标题的最长字数：再长就不像标题了，也接近行级修正 key 的长度上限。 */
const MAX_TITLE_INPUT = 100;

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
  const [longPressHint, setLongPressHint] = useState(() => editable && initialEditing && takeLongPressHint());
  // 正在重命名的章节或卷。
  const [renaming, setRenaming] = useState<{ at: LineRef; kind: TitleKind; name: string } | null>(null);
  /** 记录一次结构修改；达到上限时提示，不记录。 */
  const apply = (next: ProcessOptions | null) => {
    setLimitHit(!next);
    if (next) onChangeOptions(next);
  };
  const rowActions = ({ kind, index }: { kind: "chapter" | "volume"; index: number }): MenuAction[] => {
    const chapter = version.chapters[index]!;
    const at = titleLineOf(version, chapter, kind);
    const off = !at || !!disabled;
    const set = (to: TitleKind | "body") => apply(setLineKind(options, at!.line, at!.occurrence, to));
    const rename = (titleKind: TitleKind) => setRenaming({ at: at!, kind: titleKind, name: at!.line });
    if (kind === "volume") {
      return [
        { label: "重命名", disabled: off, onSelect: () => rename("volume") },
        { label: "取消分卷", disabled: off, onSelect: () => set("body") },
      ];
    }
    return [
      { label: "重命名", disabled: off, onSelect: () => rename(chapter.notice ? "notice" : "chapter") },
      { label: "取消分章（并入上一章）", disabled: off, onSelect: () => set("body") },
      { label: "设为作者公告", disabled: off || chapter.notice, onSelect: () => set("notice") },
      { label: "设为分卷", disabled: off, onSelect: () => set("volume") },
    ];
  };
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
            replace={
              editing
                ? {
                    disabled,
                    canReplace: (hit, query, replacement) => canReplaceHit(version, hit, query, replacement),
                    hasRule: (find, replacement) => options.replaceRules.some((r) => r.find === find && r.replace === replacement),
                    onReplace: (hit, query, replacement) => {
                      const next = replaceHit(options, version, hit, query, replacement);
                      if (next !== undefined) apply(next);
                    },
                    onReplaceAll: (query, replacement) => apply(addReplaceRule(options, { find: query, replace: replacement })),
                  }
                : undefined
            }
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
              setLongPressHint(!editing && takeLongPressHint());
            }}
          >
            <PencilIcon aria-hidden />
            {editing ? "编辑中" : "编辑"}
          </Button>
        )}
      </div>
      {editing && (
        <p id="edit-mode-hint" className="text-xs text-muted-foreground">
          点击正文中的一段修改它；选中一行中的文字可以设为章节、分卷或作者公告；在章节列表中右键或点「⋯」重命名、取消分章。
          每次修改后重新整理全书，修改记在整理选项中，保存后才生效。
          {longPressHint && <span className="font-medium text-foreground"> 手机上长按章节列表中的章节或卷名打开菜单。</span>}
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
        rowActions={editing ? rowActions : undefined}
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
            onSetSelection={
              editing
                ? (raw, k, start, end, kind) => apply(setSelectionKind(options, version, version.chapters[c.order]!, raw, k, start, end, kind))
                : undefined
            }
          />
        )}
      />
      <Dialog open={!!renaming} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent className="max-w-md">
          <DialogTitle>重命名{renaming?.kind === "volume" ? "分卷" : "章节"}</DialogTitle>
          <DialogDescription>改的是正文中的标题行，章节号按新标题重新读取。</DialogDescription>
          {renaming && (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const name = renaming.name.trim();
                if (!name || name === renaming.at.line) return;
                setRenaming(null);
                apply(renameTitle(options, version, renaming.at, renaming.kind, name));
              }}
            >
              <Input
                autoFocus
                aria-label="新名称"
                maxLength={MAX_TITLE_INPUT}
                value={renaming.name}
                onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setRenaming(null)}>
                  取消
                </Button>
                <Button type="submit" disabled={!renaming.name.trim() || renaming.name.trim() === renaming.at.line || disabled}>
                  重命名
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
