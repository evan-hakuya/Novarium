import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { booksQueryKey, describeError, formatBytes, formatDateTime, type BookDetail } from "@/api/books";
import { fetchPrevious, previousQueryKey, rollbackVersion, type PreviousVersion } from "@/api/trash";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { volumeNames } from "@/lib/process";
import { cn } from "@/lib/utils";

/** 书详情页标题下的「退回上一版」（ADR 0013）。没有上一版或读取失败时不显示。 */
export function PreviousVersionLine({ data, onRolledBack }: { data: BookDetail; onRolledBack: (processedAt: string) => void }) {
  const { book, version, chapters } = data;
  const queryClient = useQueryClient();
  const previous = useQuery({ queryKey: previousQueryKey(book.id), queryFn: () => fetchPrevious(book.id) });
  /** 打开对话框时看到的上一版：确认的就是它，后台刷新不会换掉。 */
  const [target, setTarget] = useState<PreviousVersion | null>(null);
  const rollback = useMutation({
    mutationFn: (to: PreviousVersion) => rollbackVersion(book.id, to.versionId),
    onSuccess: async (_, to) => {
      await queryClient.invalidateQueries({ queryKey: booksQueryKey });
      setTarget(null);
      onRolledBack(to.processedAt);
    },
    // 上一版已经变了（例如在别的页面保存过）：重新读取，关掉后能看到新的。
    onError: () => void queryClient.invalidateQueries({ queryKey: ["books", book.id] }),
  });
  // 对话框开着时上一版到期或变化：对话框留着显示原因。
  if (!previous.data && !target) return null;
  const close = () => !rollback.isPending && setTarget(null);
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
      {previous.data && (
      <p className="mt-1 flex w-fit flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <span>
          整理于 {formatDateTime(version.createdAt)}，上一版保留到 {formatDateTime(previous.data.expiresAt).slice(0, 10)}
        </span>
        <Button
          size="xs"
          variant="link"
          className="h-auto px-0 pointer-coarse:min-h-11"
          onClick={() => {
            rollback.reset();
            setTarget(previous.data!);
          }}
        >
          退回上一版
        </Button>
      </p>
      )}
      <Dialog open={target !== null} onOpenChange={(open) => !open && close()}>
        <DialogContent className="max-w-lg" dismissible={!rollback.isPending}>
          <DialogTitle>退回上一版？</DialogTitle>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <td className="w-20 py-1" />
                <th scope="col" className="py-1 font-normal">现在的版本</th>
                <th scope="col" className="py-1 font-normal">上一版</th>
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
          <DialogDescription>
            退回后，现在的版本会成为「上一版」，再保留 30 天，可以随时换回来。书名、简介、标签和封面不变。阅读客户端刷新目录后看到退回的版本。
          </DialogDescription>
          {rollback.isError && <p role="alert" className="text-sm text-destructive">{describeError(rollback.error)}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" className="pointer-coarse:h-11" disabled={rollback.isPending} onClick={close}>
              取消
            </Button>
            <Button size="sm" className="pointer-coarse:h-11" disabled={rollback.isPending} onClick={() => target && rollback.mutate(target)}>
              {rollback.isPending ? "退回中…" : "退回上一版"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
