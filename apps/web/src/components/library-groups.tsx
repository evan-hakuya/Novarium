import { useEffect, useRef, useState, type RefObject } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, Folder, FolderCog, GripVertical, Plus, Trash2 } from "lucide-react";
import { batchBooks, booksQueryKey, describeError, type BookDetail } from "@/api/books";
import { createGroup, deleteGroup, fetchGroups, groupsQueryKey, orderGroups, renameGroup, type LibraryGroup } from "@/api/groups";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

/** 标签页里固定的两项；分组的 ID 是 UUID，不会相同。 */
export const ALL_BOOKS = "all";
export const UNGROUPED = "none";
const MAX_NAME_LENGTH = 20;

/** 移到哪里：已有的分组、新建一个，或移出分组（groupId 为 null）。 */
export type GroupTarget = { groupId: string | null } | { groupName: string };

/** 名字的问题；没有问题时为 null。self 是正在改名的分组。 */
function nameProblem(name: string, groups: readonly LibraryGroup[], self?: string): string | null {
  if (!name) return "先输入名字。";
  if (name === "全部" || name === "未分组") return `「${name}」是固定的，换一个名字。`;
  return groups.some((g) => g.id !== self && g.name === name) ? "已经有这个分组了。" : null;
}

/** 对话框打开时焦点落在它自己身上：落在输入框会弹出手机键盘。 */
const focusDialog = (e: Event) => {
  e.preventDefault();
  (e.currentTarget as HTMLElement).focus();
};

/** 书库顶部的分组标签页。 */
export function GroupTabs({ groups, value, onChange, manageRef, onManage }: { groups: readonly LibraryGroup[]; value: string; onChange: (value: string) => void; manageRef: RefObject<HTMLButtonElement | null>; onManage: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // 分组多时，当前标签可能在看不到的地方。只横向滚动这一排，不动页面。
  useEffect(() => {
    const tab = box.current?.querySelector("[data-state=active]")?.getBoundingClientRect();
    if (!box.current || !tab) return;
    const view = box.current.getBoundingClientRect();
    if (tab.left < view.left) box.current.scrollLeft += tab.left - view.left;
    else if (tab.right > view.right) box.current.scrollLeft += tab.right - view.right;
  }, [value, groups]);
  return (
    <div className="flex items-center gap-1 border-b">
      <Tabs ref={box} value={value} onValueChange={onChange} className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
        <TabsList variant="line" aria-label="分组" className="h-9! justify-start pointer-coarse:h-11!">
          {[{ id: ALL_BOOKS, name: "全部" }, ...groups, { id: UNGROUPED, name: "未分组" }].map((g) => (
            <TabsTrigger key={g.id} value={g.id} title={g.name} className="flex-none px-2.5">
              <span className="max-w-40 truncate">{g.name}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Button ref={manageRef} size="icon-sm" variant="ghost" aria-label="管理分组" title="管理分组" className="shrink-0 text-muted-foreground pointer-coarse:size-11" onClick={onManage}>
        <FolderCog aria-hidden />
      </Button>
    </div>
  );
}

/** 输入名字新建分组。onAdd 的 onDone 在建好后调用，失败时保留输入的名字。 */
function NewGroup({ groups, label, disabled, onAdd }: { groups: readonly LibraryGroup[]; label: string; disabled?: boolean; onAdd: (name: string, onDone: () => void) => void }) {
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (disabled) return;
        const found = nameProblem(name.trim(), groups);
        setProblem(found);
        if (!found) onAdd(name.trim(), () => setName(""));
      }}
    >
      <div className="flex gap-2">
        <Input
          aria-label="新分组的名字"
          placeholder="新分组的名字"
          maxLength={MAX_NAME_LENGTH}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setProblem(null);
          }}
          className="pointer-coarse:h-11"
        />
        <Button type="submit" variant="outline" className="pointer-coarse:h-11" disabled={disabled}>
          <Plus aria-hidden />
          {label}
        </Button>
      </div>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </form>
  );
}

/** 选一个分组就移过去，不再确认。current 是这些书现在共同的分组（UNGROUPED 为未分组），不一致时为 null。 */
export function MoveDialog({
  open,
  title,
  current,
  pending,
  error,
  onMove,
  onClose,
  onCloseAutoFocus,
}: {
  open: boolean;
  title: string;
  current: string | null;
  pending: boolean;
  error: string | null;
  /** name 是移到的分组的名字，移出分组时为 null。 */
  onMove: (target: GroupTarget, name: string | null) => void;
  onClose: () => void;
  onCloseAutoFocus?: (e: Event) => void;
}) {
  const groups = useQuery({ queryKey: groupsQueryKey, queryFn: fetchGroups, enabled: open });
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !pending && onClose()}>
      <DialogContent className="max-w-sm outline-none" tabIndex={-1} aria-describedby={undefined} dismissible={!pending} onOpenAutoFocus={focusDialog} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogTitle className="pr-8 break-words">{title}</DialogTitle>
        {groups.isPending && <p className="text-sm text-muted-foreground">加载中</p>}
        {groups.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>{describeError(groups.error)}</span>
            <Button size="xs" variant="outline" disabled={groups.isFetching} onClick={() => void groups.refetch()}>
              重试
            </Button>
          </div>
        )}
        {!!groups.data?.length && (
          <ul className="flex max-h-72 flex-col overflow-y-auto rounded-lg border">
            {[...groups.data, { id: UNGROUPED, name: "未分组" }].map((g) => (
              <li key={g.id} className="not-last:border-b">
                <button
                  type="button"
                  aria-pressed={current === g.id}
                  disabled={pending}
                  className="flex min-h-10 w-full items-center gap-2 px-3 text-left text-sm outline-none hover:bg-muted/50 focus-visible:bg-muted disabled:opacity-50 pointer-coarse:min-h-11"
                  onClick={() => (g.id === UNGROUPED ? onMove({ groupId: null }, null) : onMove({ groupId: g.id }, g.name))}
                >
                  <span className={cn("min-w-0 flex-1 truncate", g.id === UNGROUPED && "text-muted-foreground")}>{g.name}</span>
                  {current === g.id && <Check aria-hidden className="size-4" />}
                </button>
              </li>
            ))}
          </ul>
        )}
        {groups.data && <NewGroup groups={groups.data} label="新建并移入" disabled={pending} onAdd={(name) => onMove({ groupName: name }, name)} />}
        {error && (
          <p role="alert" className="text-sm whitespace-pre-line text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 书详情页：显示这本书的分组，点开可以换。 */
export function BookGroupButton({ bookId, title, group }: { bookId: string; title: string; group: BookDetail["group"] }) {
  const queryClient = useQueryClient();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const refresh = () => Promise.all([[...booksQueryKey], [...booksQueryKey, bookId], [...groupsQueryKey]].map((queryKey) => queryClient.invalidateQueries({ queryKey, exact: true })));
  const move = useMutation({
    mutationFn: (target: GroupTarget) => batchBooks([bookId], "group", target),
    // 等新的分组读到再关，按钮上不会先闪一下旧的。
    onSuccess: async () => {
      await refresh();
      setOpen(false);
    },
    onError: refresh,
  });
  return (
    <>
      <Button
        ref={button}
        size="sm"
        variant="outline"
        className="max-w-full pointer-coarse:h-11"
        onClick={() => {
          move.reset();
          setOpen(true);
        }}
      >
        <Folder aria-hidden />
        <span className="truncate">分组：{group?.name ?? "未分组"}</span>
      </Button>
      <MoveDialog
        open={open}
        title={`把《${title}》移到分组`}
        current={group?.id ?? UNGROUPED}
        pending={move.isPending}
        error={move.isError ? describeError(move.error) : null}
        onMove={(target) => move.mutate(target)}
        onClose={() => setOpen(false)}
        onCloseAutoFocus={() => button.current?.focus()}
      />
    </>
  );
}

const manageKey = ["manage-groups"];

/** 管理分组：改名、排序、新建、删除。count 是每个分组的本数。 */
export function ManageGroupsDialog({ open, onClose, onCloseAutoFocus, groups, count }: { open: boolean; onClose: () => void; onCloseAutoFocus: () => void; groups: readonly LibraryGroup[]; count: (id: string) => number }) {
  const queryClient = useQueryClient();
  const dialog = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [removing, setRemoving] = useState<LibraryGroup | null>(null);
  /** 单独存：连着做几步时，useMutation 只留最后一步的结果，前面失败的会看不到。 */
  const [error, setError] = useState<string | null>(null);
  // 改动逐个提交，先改界面上的名单；最后一个完成后才重新读取，免得中途读到旧的顺序。
  const steps = {
    mutationKey: manageKey,
    scope: { id: "groups" },
    onError: (e: Error) => setError(describeError(e)),
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: manageKey }) > 1) return;
      return Promise.all([groupsQueryKey, booksQueryKey].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    },
  };
  const change = useMutation({ ...steps, mutationFn: (run: () => Promise<unknown>) => run() });
  const create = useMutation({ ...steps, mutationFn: createGroup });
  const apply = (next: LibraryGroup[], run: () => Promise<unknown>) => {
    setError(null);
    void queryClient.cancelQueries({ queryKey: groupsQueryKey });
    queryClient.setQueryData(groupsQueryKey, next);
    change.mutate(run);
  };
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= groups.length) return;
    const next = [...groups];
    next.splice(to, 0, ...next.splice(from, 1));
    apply(next, () => orderGroups(next.map((g) => g.id)));
  };
  const close = () => {
    setError(null);
    onClose();
  };
  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && close()}>
        <DialogContent ref={dialog} className="max-w-md outline-none" tabIndex={-1} onOpenAutoFocus={focusDialog} onCloseAutoFocus={onCloseAutoFocus}>
          <DialogTitle>管理分组</DialogTitle>
          <DialogDescription>书库的标签页按这里的顺序排。</DialogDescription>
          {groups.length > 0 && (
            <ul className="flex max-h-80 flex-col divide-y overflow-y-auto rounded-lg border">
              {groups.map((g, i) => (
                <li
                  key={g.id}
                  onDragOver={(e) => dragging !== null && e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragging !== null) move(dragging, i);
                    setDragging(null);
                  }}
                  className={cn("px-2 py-1.5", dragging === i && "opacity-50")}
                >
                  <GroupRow
                    group={g}
                    groups={groups}
                    count={count(g.id)}
                    isFirst={i === 0}
                    isLast={i === groups.length - 1}
                    onDrag={(on) => setDragging(on ? i : null)}
                    onMove={(by) => move(i, i + by)}
                    onRename={(name) => apply(groups.map((x) => (x.id === g.id ? { ...x, name } : x)), () => renameGroup(g.id, name))}
                    onRemove={() => {
                      setError(null);
                      setRemoving(g);
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
          <NewGroup
            groups={groups}
            label="新建"
            disabled={create.isPending}
            onAdd={(name, onDone) => {
              setError(null);
              create.mutate(name, { onSuccess: onDone });
            }}
          />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              没有保存：{error}
            </p>
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(next) => !next && setRemoving(null)}
        // 删除后原来的按钮没有了，焦点回到「管理分组」。
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          dialog.current?.focus();
        }}
        title={`删除分组「${removing?.name}」？`}
        description={removing && count(removing.id) > 0 ? `里面的 ${count(removing.id)} 本书不会删除，会回到「未分组」。` : "这个分组里没有书。"}
        confirmLabel="删除分组"
        confirmVariant="destructive"
        onConfirm={() => {
          const { id } = removing!;
          apply(groups.filter((g) => g.id !== id), () => deleteGroup(id));
          setRemoving(null);
        }}
      />
    </>
  );
}

function GroupRow({
  group,
  groups,
  count,
  isFirst,
  isLast,
  onDrag,
  onMove,
  onRename,
  onRemove,
}: {
  group: LibraryGroup;
  groups: readonly LibraryGroup[];
  count: number;
  isFirst: boolean;
  isLast: boolean;
  onDrag: (on: boolean) => void;
  onMove: (by: 1 | -1) => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  /** 正在输入的名字；没有改动时为 null。 */
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const name = draft.trim();
    const found = nameProblem(name, groups, group.id);
    setProblem(found);
    setDraft(null);
    if (!found && name !== group.name) onRename(name);
  };
  return (
    <>
      <div className="flex items-center gap-1 max-sm:flex-wrap">
        <span draggable aria-hidden onDragStart={() => onDrag(true)} onDragEnd={() => onDrag(false)} className="cursor-grab px-1 text-muted-foreground max-md:hidden">
          <GripVertical className="size-4" />
        </span>
        <Input
          aria-label={`分组名：${group.name}`}
          value={draft ?? group.name}
          maxLength={MAX_NAME_LENGTH}
          className="min-w-0 flex-1 border-transparent hover:border-input max-sm:basis-full pointer-coarse:h-11"
          onChange={(e) => {
            setDraft(e.target.value);
            setProblem(null);
          }}
          // Safari 在输入法上屏后才触发 keydown，此时 keyCode 为 229。
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && commit()}
          onBlur={commit}
        />
        <span className="w-12 shrink-0 text-right text-xs text-muted-foreground tabular-nums max-sm:mr-auto max-sm:pl-2.5 max-sm:text-left">{count} 本</span>
        <Button size="icon-sm" variant="ghost" className="aria-disabled:opacity-50 pointer-coarse:size-11" aria-label={`上移 ${group.name}`} aria-disabled={isFirst} onClick={() => onMove(-1)}>
          <ArrowUp aria-hidden />
        </Button>
        <Button size="icon-sm" variant="ghost" className="aria-disabled:opacity-50 pointer-coarse:size-11" aria-label={`下移 ${group.name}`} aria-disabled={isLast} onClick={() => onMove(1)}>
          <ArrowDown aria-hidden />
        </Button>
        <Button size="icon-sm" variant="ghost" className="text-destructive pointer-coarse:size-11" aria-label={`删除 ${group.name}`} onClick={onRemove}>
          <Trash2 aria-hidden />
        </Button>
      </div>
      {problem && (
        <p role="alert" className="px-2 text-sm text-destructive">
          {problem}
        </p>
      )}
    </>
  );
}
