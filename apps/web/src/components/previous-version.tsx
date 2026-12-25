import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { booksQueryKey, describeError, formatBytes, formatDateTime, type BookDetail } from "@/api/books";
import { fetchPrevious, previousQueryKey, rollbackVersion, type PreviousVersion } from "@/api/trash";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { volumeNames } from "@/lib/process";
import { cn } from "@/lib/utils";

/** 书详情页的「回退版本」（ADR 0013）。没有旧版本或读取失败时不显示。 */
export function RollbackButton({ data, onRolledBack }: { data: BookDetail; onRolledBack: (processedAt: string) => void }) {
  const { book, version, chapters } = data;
  const queryClient = useQueryClient();
  const previous = useQuery({ queryKey: previousQueryKey(book.id), queryFn: () => fetchPrevious(book.id) });
  /** 打开对话框时看到的旧版本：确认的就是其中选中的，后台刷新不会换掉。 */
  const [choices, setChoices] = useState<PreviousVersion[] | null>(null);
  const [target, setTarget] = useState<PreviousVersion | null>(null);
  const rollback = useMutation({
    mutationFn: (to: PreviousVersion) => rollbackVersion(book.id, to.versionId),
    onSuccess: async (_, to) => {
      await queryClient.invalidateQueries({ queryKey: booksQueryKey });
      setChoices(null);
      onRolledBack(to.processedAt);
    },
    // 旧版本已经变了（例如在别的页面保存过）：重新读取，关掉后能看到新的。
    onError: () => void queryClient.invalidateQueries({ queryKey: ["books", book.id] }),
  });
  // 对话框开着时旧版本到期或变化：对话框留着显示原因。
  if (!previous.data?.length && !choices) return null;
  const close = () => !rollback.isPending && setChoices(null);
  const volumes = (n: number) => (n ? `${n} 卷` : "没有");
  const rows: [label: string, now: string, before: string][] = target
    ? [
        ["整理时间", formatDateTime(version.createdAt), formatDateTime(target.processedAt)],
        ["章节", `${chapters.length} 章`, `${target.chapterCount} 章`],
        ["分卷", volumes(volumeNames(chapters).length), volumes(target.volumeCount)],
        ["正文大小", formatBytes(version.textSize), formatBytes(target.textSize)],
        ["原稿", book.originalName, target.originalName],
      ]
    : [];
  return (
    <>
      {!!previous.data?.length && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            rollback.reset();
            setChoices(previous.data);
            setTarget(previous.data[0]!);
          }}
        >
          回退版本
        </Button>
      )}
      <Dialog open={choices !== null} onOpenChange={(open) => !open && close()}>
        <DialogContent className="max-w-lg" dismissible={!rollback.isPending}>
          <DialogTitle>回退到哪一版？</DialogTitle>
          <fieldset disabled={rollback.isPending} className="divide-y rounded-lg border">
            <legend className="sr-only">旧版本</legend>
            {choices?.map((v, i) => (
              <label
                key={v.versionId}
                className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm first-of-type:rounded-t-lg last:rounded-b-lg has-checked:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
              >
                <input
                  type="radio"
                  name="previous-version"
                  className="size-4 shrink-0 accent-primary outline-none"
                  checked={v === target}
                  onChange={() => {
                    rollback.reset();
                    setTarget(v);
                  }}
                />
                <span className="flex min-w-0 flex-1 flex-wrap justify-between gap-x-3 tabular-nums">
                  <span className="flex items-center gap-2 font-medium">
                    {formatDateTime(v.processedAt)}
                    {/* 只有一个时没有可比的，不标。 */}
                    {choices.length > 1 && i === 0 && <Badge>最近</Badge>}
                    {choices.length > 1 && i === choices.length - 1 && <Badge variant="outline">最早</Badge>}
                  </span>
                  <span className="text-muted-foreground">
                    {v.chapterCount} 章 · 保留到 {formatDateTime(v.expiresAt).slice(5, 10)}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <td className="w-20 py-1" />
                <th scope="col" className="py-1 font-normal">现在的版本</th>
                <th scope="col" className="py-1 font-normal">选中的版本</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, now, before]) => (
                <tr key={label} className="border-t">
                  <th scope="row" className="py-1.5 text-left font-normal text-muted-foreground">{label}</th>
                  <td className={cn("py-1.5 pr-2 tabular-nums", label === "原稿" && "break-all")}>{now}</td>
                  {/* 和现在不同的地方加粗。 */}
                  <td className={cn("py-1.5 tabular-nums", label === "原稿" && "break-all", now !== before && "font-semibold")}>{before}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <DialogDescription>回退后，现在的版本会保留 30 天，可以换回来。</DialogDescription>
          {rollback.isError && <p role="alert" className="text-sm text-destructive">{describeError(rollback.error)}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" className="pointer-coarse:h-11" disabled={rollback.isPending} onClick={close}>
              取消
            </Button>
            <Button size="sm" className="pointer-coarse:h-11" disabled={rollback.isPending} onClick={() => target && rollback.mutate(target)}>
              {rollback.isPending ? "回退中…" : "回退版本"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
