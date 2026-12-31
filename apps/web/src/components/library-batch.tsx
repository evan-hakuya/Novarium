import { useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BookOpen, CircleCheck, FolderInput, Tag, Trash2, Undo2 } from "lucide-react";
import { ApiError, batchBooks, booksQueryKey, describeError, type BatchAction, type BookSummary } from "@/api/books";
import { groupsQueryKey } from "@/api/groups";
import { trashQueryKey } from "@/api/trash";
import { ChipInput } from "@/components/chip-input";
import { MoveDialog, UNGROUPED } from "@/components/library-groups";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { filterOptions, visibleTags } from "@/lib/library";
import { cn } from "@/lib/utils";

const TAG_LIMIT = 12;
/** 书库页用它知道批量操作还在进行：这时不能退出选择模式，否则看不到失败的说明。 */
export const batchMutationKey = ["library-batch"];

/** 选择模式下的一行：点整行都算勾选。 */
export function SelectableRow({ title, checked, onToggle, children }: { title: string; checked: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <label className={cn("flex cursor-pointer items-center gap-2 px-2 py-2 transition-colors hover:bg-muted/50 sm:gap-3 sm:px-3", checked && "bg-muted/60")}>
      <Checkbox checked={checked} onCheckedChange={onToggle} aria-label={`选择《${title}》`} />
      {children}
    </label>
  );
}

/** 没收到服务端的明确回答时，可能已经改完，不能说没有改动。 */
const failure = (error: unknown) =>
  // upgrading 是执行前就拒绝了。
  error instanceof ApiError && (error.status < 500 || error.code === "upgrading") ? `没有改动任何书：${describeError(error)}` : "没有收到结果，可能已经改完。请看一下列表再决定要不要重试。";

/** 选择模式的底部操作栏（#416）。shown 是当前显示的书：搜索或筛选后看不到的书不参与操作。 */
export function LibraryBatchBar({
  books,
  shown,
  selected,
  onSelect,
  trashed,
  onTrashed,
  onStart,
  onUndo,
  undoing,
  undoError,
  cleared,
  onRestore,
  onExit,
}: {
  books: readonly BookSummary[];
  shown: readonly BookSummary[];
  selected: ReadonlySet<string>;
  onSelect: (next: Set<string>) => void;
  /** 最近一次移到回收站的书，可以撤销；由书库页保存，做别的操作后还在。 */
  trashed: { text: string } | null;
  onTrashed: (ids: string[], text: string) => void;
  /** 开始别的操作：不再显示上次撤销失败的说明。 */
  onStart: () => void;
  onUndo: (onDone: (count: number) => void) => void;
  undoing: boolean;
  undoError: string | null;
  /** 刚点空白或按 Esc 清掉的勾选，可以恢复。 */
  cleared: ReadonlySet<string> | null;
  onRestore: () => void;
  onExit: () => void;
}) {
  const queryClient = useQueryClient();
  const bar = useRef<HTMLElement>(null);
  /** 打开对话框时就定下操作哪些书：期间列表可能重新读取，不能让没看到的书混进来。 */
  const [dialog, setDialog] = useState<{ kind: "group" | "tag" | "unread" | "trash"; books: BookSummary[] } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [tags, setTagsState] = useState<string[]>([]);
  /** 和 tags 相同，但立刻更新：点「添加」时输入框才把没按回车的文字变成标签，那次渲染里的 tags 还是旧的。 */
  const latestTags = useRef<string[]>([]);
  const setTags = (next: string[]) => {
    latestTags.current = next;
    setTagsState(next);
  };
  const [tagHint, setTagHint] = useState(false);
  const current = shown.filter((b) => selected.has(b.id));
  const n = current.length;
  const restorable = n > 0 || !cleared ? 0 : shown.filter((b) => cleared.has(b.id)).length;
  const targets = dialog?.books ?? current;
  const count = targets.length;
  const withProgress = targets.filter((b) => b.reading);
  const allShown = shown.length > 0 && n === shown.length;

  const run = useMutation({
    mutationKey: batchMutationKey,
    mutationFn: ({ ids, action, extra }: { ids: string[]; action: BatchAction; extra?: Parameters<typeof batchBooks>[2]; done: string }) => batchBooks(ids, action, extra),
    onMutate: () => {
      setMessage(null);
      onStart();
    },
    onSuccess: (_, { ids, action, done }) => {
      setDialog(null);
      setMessage(done);
      if (action !== "trash" && action !== "group") return;
      // 处理完的书取消勾选，接着选下一批。
      const moved = new Set(ids);
      onSelect(new Set([...selected].filter((id) => !moved.has(id))));
      if (action === "trash") onTrashed(ids, done);
    },
    // 选中的书变了：对话框里的名单已经过时，再点确认也不会成功。关掉它，下次打开用新的名单。分组重名时留着，改个名字就行。
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409 && error.code !== "group_exists") setDialog(null);
    },
    // 失败时也重新读取：可能有书已经在别的页面删除，或者改完了只是没收到回应。
    onSettled: () => Promise.all([booksQueryKey, trashQueryKey, groupsQueryKey].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });
  const start = (action: BatchAction, done: string, extra?: Parameters<typeof batchBooks>[2]) => run.mutate({ ids: targets.map((b) => b.id), action, extra, done });
  const open = (kind: "group" | "tag" | "unread" | "trash") => {
    run.reset();
    setDialog({ kind, books: current });
  };
  const close = () => {
    run.reset();
    setDialog(null);
  };
  // 触发对话框的按钮可能已经禁用，焦点回到操作栏。
  const focusBar = (e?: Event) => {
    e?.preventDefault();
    bar.current?.focus({ preventScroll: true });
  };
  const busy = run.isPending || undoing;
  const error = run.isError ? failure(run.error) : null;
  const markUnread = () => start("unread", `已把 ${count} 本书标为未读。`, { confirmed: withProgress.map((b) => b.id) });

  const actions = [
    { label: "移到分组", short: "分组", Icon: FolderInput, onClick: () => open("group") },
    {
      label: "添加标签",
      short: "加标签",
      Icon: Tag,
      onClick: () => {
        setTags([]);
        setTagHint(false);
        open("tag");
      },
    },
    { label: "标为读完", short: "读完", Icon: CircleCheck, onClick: () => start("finished", `已把 ${n} 本书标为读完。`) },
    // 标为未读会删掉进度，有进度时先确认。
    { label: "标为未读", short: "未读", Icon: BookOpen, onClick: () => (withProgress.length > 0 ? open("unread") : markUnread()) },
    { label: "移到回收站", short: "回收站", Icon: Trash2, onClick: () => open("trash"), destructive: true },
  ];
  const libraryTags = filterOptions(books).find((g) => g.key === "tag")?.values ?? [];
  const names = targets.slice(0, 3).map((b) => `《${b.title}》`).join("") + (count > 3 ? `等 ${count} 本书` : "");
  const groupIds = new Set(targets.map((b) => b.groupId ?? UNGROUPED));

  return (
    <>
      <section
        ref={bar}
        tabIndex={-1}
        aria-label="批量操作"
        className="outline-none sticky bottom-3 z-20 order-last flex flex-col gap-2 rounded-xl border bg-background p-2 text-sm shadow-lg sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3"
      >
        {/* 播报用的容器一直在，只换文字：和文字一起插入时有的读屏不会读。 */}
        <p role="status" className="sr-only">
          {message}
        </p>
        {message && message !== trashed?.text && (
          <p aria-hidden className="basis-full px-1 break-words">
            {message}
          </p>
        )}
        {trashed && (
          <div className="flex min-h-7 basis-full items-center justify-between gap-2 px-1">
            <span className="min-w-0 break-words">{trashed.text}</span>
            <Button
              size="sm"
              variant="outline"
              className="pointer-coarse:h-11"
              disabled={busy}
              onClick={() =>
                onUndo((restored) => {
                  run.reset();
                  setMessage(`已放回 ${restored} 本书。`);
                  focusBar();
                })
              }
            >
              <Undo2 aria-hidden />
              {undoing ? "撤销中…" : "撤销"}
            </Button>
          </div>
        )}
        {((error && !dialog) || undoError) && (
          <p role="alert" className="basis-full px-1 whitespace-pre-line text-destructive">
            {undoError ?? error}
          </p>
        )}
        <div className="flex items-center gap-2 px-1">
          <span aria-live="polite" className={cn("font-medium whitespace-nowrap tabular-nums", restorable > 0 && "max-sm:sr-only")}>
            {run.isPending ? "处理中…" : n > 0 ? `已选 ${n} 本` : "点书来选择"}
          </span>
          {restorable > 0 && (
            <Button
              size="sm"
              variant="outline"
              className="pointer-coarse:h-11"
              disabled={busy}
              onClick={() => {
                onRestore();
                focusBar();
              }}
            >
              <Undo2 aria-hidden />
              恢复刚才的 {restorable} 本
            </Button>
          )}
          {shown.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              className="text-muted-foreground pointer-coarse:h-11"
              disabled={busy}
              onClick={() => {
                const next = new Set(selected);
                for (const { id } of shown) {
                  if (allShown) next.delete(id);
                  else next.add(id);
                }
                onSelect(next);
              }}
            >
              {allShown ? "全不选" : `全选 ${shown.length} 本`}
            </Button>
          )}
          {/* 手机上「完成」在第一行右端，宽屏在整栏右端。 */}
          <Button size="sm" variant="secondary" className="ml-auto pointer-coarse:h-11 sm:hidden" disabled={busy} onClick={onExit}>
            完成
          </Button>
        </div>
        {/* 操作和「完成」一起折行，折行后仍靠右。 */}
        <div className="sm:ml-auto sm:flex sm:items-center sm:gap-x-3">
          <div className="grid grid-cols-5 gap-1.5 sm:flex">
            {actions.map(({ label, short, Icon, onClick, destructive }) => (
              <Button
                key={label}
                size="sm"
                variant="outline"
                aria-label={label}
                disabled={n === 0 || busy}
                className={cn("max-sm:h-13 max-sm:flex-col max-sm:gap-0.5 sm:pointer-coarse:h-11", destructive && "text-destructive")}
                onClick={onClick}
              >
                <Icon aria-hidden />
                <span className="sm:hidden">{short}</span>
                <span className="max-sm:hidden">{label}</span>
              </Button>
            ))}
          </div>
          <div className="hidden border-l pl-3 sm:block">
            <Button size="sm" variant="secondary" className="pointer-coarse:h-11" disabled={busy} onClick={onExit}>
              完成
            </Button>
          </div>
        </div>
      </section>

      <MoveDialog
        open={dialog?.kind === "group"}
        title={count === 1 ? `把${names}移到分组` : `把 ${count} 本书移到分组`}
        current={groupIds.size === 1 ? [...groupIds][0]! : null}
        pending={run.isPending}
        error={error}
        onMove={(target, name) => start("group", name === null ? `已把 ${count} 本书移出分组。` : `已把 ${count} 本书移到「${name}」。`, target)}
        onClose={close}
        onCloseAutoFocus={focusBar}
      />
      <Dialog open={dialog?.kind === "tag"} onOpenChange={(next) => !next && !run.isPending && close()}>
        <DialogContent className="max-w-md" dismissible={!run.isPending} onCloseAutoFocus={focusBar}>
          <DialogTitle>给 {count} 本书添加标签</DialogTitle>
          <DialogDescription>书上原有的标签保留，已有的不重复添加。</DialogDescription>
          <div className="flex flex-col gap-2">
            <Label htmlFor="batch-tags">标签</Label>
            <ChipInput id="batch-tags" values={tags} maxLength={20} removeLabel="移除标签" onChange={setTags} />
          </div>
          {libraryTags.length > 0 && (
            <div role="group" aria-label="书库里已有的标签" className="flex flex-col gap-2">
              <span className="text-sm text-muted-foreground">书库里已有的标签</span>
              <div className="flex flex-wrap gap-1.5">
                {visibleTags(libraryTags, tags, TAG_LIMIT).map(({ value }) => {
                  const on = tags.includes(value);
                  return (
                    <Button
                      key={value}
                      size="xs"
                      variant={on ? "default" : "outline"}
                      aria-pressed={on}
                      className="pointer-coarse:h-11"
                      onClick={() => setTags(on ? tags.filter((t) => t !== value) : [...tags, value])}
                    >
                      {value}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}
          {(error || (tagHint && tags.length === 0)) && (
            <p role="alert" className="text-sm whitespace-pre-line text-destructive">
              {error ?? "先输入或选一个标签。"}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={run.isPending} onClick={close}>
              取消
            </Button>
            {/* 按下时不让输入框失去焦点：那会改变对话框高度，按钮移开，点击落空。点击时再移走焦点，收下没按回车的文字。没有标签时也不禁用。 */}
            <Button
              size="sm"
              className="pointer-coarse:h-11"
              disabled={run.isPending}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.currentTarget.focus();
                const all = latestTags.current;
                if (all.length > 0) start("tag", `已给 ${count} 本书添加标签：${all.join("、")}。`, { tags: all });
                else setTagHint(true);
              }}
            >
              {run.isPending ? "添加中…" : "添加"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={dialog?.kind === "unread"}
        onOpenChange={(next) => !next && close()}
        onCloseAutoFocus={focusBar}
        title={`把 ${count} 本书标为未读？`}
        description={`其中 ${withProgress.length} 本有阅读进度，标为未读后进度会清空，不能撤销。`}
        confirmLabel={run.isPending ? "处理中…" : "标为未读"}
        confirmVariant="destructive"
        pending={run.isPending}
        error={error}
        onConfirm={markUnread}
      />
      <ConfirmDialog
        open={dialog?.kind === "trash"}
        onOpenChange={(next) => !next && close()}
        onCloseAutoFocus={focusBar}
        title={`把 ${count} 本书移到回收站？`}
        description={`${names}会移到回收站，保留 30 天，期间可以恢复。阅读客户端将读不到这些书。`}
        confirmLabel={run.isPending ? "处理中…" : "移到回收站"}
        confirmVariant="destructive"
        pending={run.isPending}
        error={error}
        onConfirm={() => start("trash", `已把 ${count} 本书移到回收站，保留 30 天。`)}
      />
    </>
  );
}
