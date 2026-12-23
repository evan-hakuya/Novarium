import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useBlocker } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProcessOptions } from "@novarium/core";
import { CircleCheck, Download, Upload } from "lucide-react";
import { backupQueryKey, fetchBackupInfo, fetchBookFiles, restoreBookFiles, saveLastBackup, type BackupBook, type BackupInfo } from "@/api/backup";
import { booksQueryKey, describeError, formatBytes, formatDateTime } from "@/api/books";
import { fetchDefaultProcessOptions, saveDefaultProcessOptions } from "@/api/settings";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { BackupFileError, createBackup, failureReason, openBackup, type OpenedBackup, type Progress } from "@/lib/backup";
import { saveFile } from "@/lib/save-file";

type BackupState =
  | { kind: "starting" }
  | ({ kind: "running" } & Progress)
  | ({ kind: "failed"; reason: string } & Progress)
  | { kind: "error"; reason: string }
  | { kind: "done"; name: string; size: number; count: number };
type RestoreState =
  | { kind: "reading" }
  | { kind: "confirm" }
  | { kind: "saving" }
  | ({ kind: "running" } & Progress)
  | ({ kind: "failed"; reason: string } & Progress)
  | { kind: "error"; reason: string }
  | { kind: "done"; count: number; skipped: number; settings: boolean };
/** 选好的备份：add 是要加入的书，skip 是已在书库中的本数，trashed 是仍在回收站里的本数。 */
type Selected = { name: string; backup: OpenedBackup; add: { id: string; title: string }[]; skip: number; trashed: number };

const muted = "text-sm text-muted-foreground";
const today = () => formatDateTime(new Date().toISOString()).slice(0, 10);

/** 设置页的「备份与恢复」（ADR 0012）：打包与解包都在浏览器里做，期间要留在本页。 */
export function BackupCard({ onSettingsRestored }: { onSettingsRestored: (options: ProcessOptions) => void }) {
  const queryClient = useQueryClient();
  const info = useQuery({ queryKey: backupQueryKey, queryFn: fetchBackupInfo, staleTime: 0 });
  /** null 表示备份全部。 */
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [backup, setBackup] = useState<BackupState | null>(null);
  const [restore, setRestore] = useState<RestoreState | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [withSettings, setWithSettings] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const settingsId = useId();
  const backupAbort = useRef<AbortController | null>(null);
  const restoreAbort = useRef<AbortController | null>(null);
  /** 中断后继续用的进度。 */
  const backupJob = useRef<{ run: ReturnType<typeof createBackup>["run"]; info: BackupInfo; options: ProcessOptions; ids: Set<string> } | null>(null);
  const restoreJob = useRef({ next: 0, restored: 0, skipped: 0 });

  const backingUp = backup?.kind === "starting" || backup?.kind === "running" || backup?.kind === "failed";
  const restoring = restore?.kind === "running" || restore?.kind === "failed" || restore?.kind === "saving";
  const busy = backingUp || restoring;
  useEffect(
    () => () => {
      backupAbort.current?.abort();
      restoreAbort.current?.abort();
    },
    [],
  );
  const shouldBlockLeave = useCallback(() => busy, [busy]);
  const blocker = useBlocker({ shouldBlockFn: shouldBlockLeave, enableBeforeUnload: shouldBlockLeave, disabled: !busy, withResolver: true });
  // 确认框打开时任务结束了：收起确认框，留在本页看结果。
  useEffect(() => {
    if (!busy && blocker.status === "blocked") blocker.reset();
  }, [busy, blocker]);

  const books = info.data?.books ?? [];
  const chosen = picked ? books.filter((b) => picked.has(b.id)) : books;
  const changed = books.filter((b) => b.changed);
  const lastAt = info.data?.lastAt ?? null;
  const idleDays = info.data && lastAt !== null ? Math.floor((info.data.now - lastAt) / 86_400_000) : 0;

  async function runBackup() {
    const { signal } = (backupAbort.current = new AbortController());
    let progress: Progress = { done: 0, total: 0, title: "" };
    try {
      if (!backupJob.current) {
        setBackup({ kind: "starting" });
        setRestore(null); // 上一次恢复的结果不再显示；备份开始时恢复不可能在进行
        setSelected(null);
        // 重新读一次列表：打开设置页之后可能又导入了书。
        const [fresh, options] = await Promise.all([fetchBackupInfo(), fetchDefaultProcessOptions()]);
        if (signal.aborted) return;
        queryClient.setQueryData(backupQueryKey, fresh);
        const list = picked ? fresh.books.filter((b) => picked.has(b.id)) : fresh.books;
        backupJob.current = { run: createBackup(list, fetchBookFiles).run, info: fresh, options, ids: new Set(list.map((b) => b.id)) };
      }
      const job = backupJob.current;
      const { file, ids } = await job.run(job.options, (p) => setBackup({ kind: "running", ...(progress = p) }), signal);
      const name = `novarium-备份-${today()}.zip`;
      saveFile(file, name);
      backupJob.current = null;
      // 只备份了一部分、还有变化的书没包含时，不算一次完整的备份。
      if (job.info.books.every((b) => !b.changed || job.ids.has(b.id))) {
        // 没选的书没有变化，仍算备份过；选了却没有打包进去的（期间被删除）不算。
        const covered = job.info.books.filter((b) => ids.includes(b.id) || !job.ids.has(b.id)).map((b) => b.id);
        await saveLastBackup(job.info.now, covered).catch((error: unknown) => console.error(error));
      }
      setPicked(null);
      setBackup({ kind: "done", name, size: file.size, count: ids.length });
      void queryClient.invalidateQueries({ queryKey: backupQueryKey });
    } catch (error) {
      if (signal.aborted) return;
      const reason = failureReason(error);
      setBackup(backupJob.current ? { kind: "failed", reason, ...progress } : { kind: "error", reason: `备份没有开始：${reason}。` });
    }
  }
  function cancelBackup() {
    backupAbort.current?.abort();
    backupJob.current = null;
    setBackup(null);
  }

  async function choose(file: File) {
    setRestore({ kind: "reading" });
    setBackup(null);
    try {
      const opened = await openBackup(file);
      const fresh = await queryClient.fetchQuery({ queryKey: backupQueryKey, queryFn: fetchBackupInfo, staleTime: 0 });
      const existing = new Set(fresh.books.map((b) => b.id));
      const inTrash = new Set(fresh.trashed);
      const all = opened.manifest.books;
      const add = all.filter((b) => !existing.has(b.id) && !inTrash.has(b.id));
      const trashed = all.filter((b) => inTrash.has(b.id)).length;
      setSelected({ name: file.name, backup: opened, add, skip: all.length - add.length - trashed, trashed });
      setWithSettings(false);
      restoreJob.current = { next: 0, restored: 0, skipped: 0 };
      setRestore({ kind: "confirm" });
    } catch (error) {
      setRestore({ kind: "error", reason: error instanceof BackupFileError ? error.message : describeError(error) });
    }
  }
  async function runRestore() {
    if (!selected) return;
    const { signal } = (restoreAbort.current = new AbortController());
    const job = restoreJob.current;
    const { add, backup: opened } = selected;
    let title = "";
    try {
      for (; job.next < add.length; job.next++) {
        title = add[job.next]!.title;
        setRestore({ kind: "running", done: job.next, total: add.length, title });
        await restoreBookFiles(await opened.readBook(add[job.next]!.id), signal);
        job.restored++;
      }
      title = "";
      if (withSettings) {
        setRestore({ kind: "saving" });
        onSettingsRestored(await saveDefaultProcessOptions(opened.manifest.processOptions));
      }
      setSelected(null);
      setRestore({ kind: "done", count: job.restored, skipped: job.skipped, settings: withSettings });
    } catch (error) {
      if (signal.aborted) return;
      const reason = failureReason(error);
      if (title) setRestore({ kind: "failed", reason, done: job.next, total: add.length, title });
      else setRestore({ kind: "error", reason: `${add.length > 0 ? "书已经恢复，但" : ""}默认整理选项和过滤词表恢复失败：${reason}。` });
    } finally {
      void queryClient.invalidateQueries({ queryKey: booksQueryKey });
      void queryClient.invalidateQueries({ queryKey: backupQueryKey });
    }
  }
  function stopRestore() {
    restoreAbort.current?.abort();
    setSelected(null);
    setRestore(null);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>备份与恢复</CardTitle>
        <CardDescription>把书库保存为一个 zip 文件。换服务器、重新部署或误删后，可以用它恢复。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <section aria-labelledby={`${settingsId}-backup`} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h3 id={`${settingsId}-backup`} className="text-sm font-medium">备份</h3>
            {info.data && (
              <span className={muted}>
                {lastAt === null ? (
                  "还没有备份过"
                ) : changed.length > 0 && idleDays > 0 ? (
                  <span className="text-foreground">已 {idleDays} 天没备份，{changed.length} 本书有变化</span>
                ) : (
                  <>
                    上次备份 {formatDateTime(new Date(lastAt).toISOString())}
                    {changed.length > 0 && <span className="text-foreground">，之后 {changed.length} 本书有变化</span>}
                  </>
                )}
              </span>
            )}
          </div>
          {info.isError && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              <span>{describeError(info.error)}</span>
              <Button size="xs" variant="outline" disabled={info.isFetching} onClick={() => void info.refetch()}>重试</Button>
            </div>
          )}
          {backup?.kind === "running" && (
            <>
              <ProgressBar label="正在打包" {...backup} />
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" onClick={cancelBackup}>取消</Button>
                <span className={muted}>完成前请不要关闭或离开本页。</span>
              </div>
            </>
          )}
          {backup?.kind === "failed" && (
            <>
              <ProgressBar label="停在" {...backup} />
              <p role="alert" className="text-sm text-destructive">
                《{backup.title}》读取失败：{backup.reason}。备份还没有完成，没有保存文件。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => void runBackup()}>从这本继续</Button>
                <Button variant="outline" onClick={cancelBackup}>放弃</Button>
              </div>
            </>
          )}
          {(!backingUp || backup.kind === "starting") && (
            <>
              {picked && <BookPicker books={books} changed={lastAt === null ? null : changed} picked={picked} onPick={setPicked} />}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Button disabled={busy || restore?.kind === "reading" || chosen.length === 0} onClick={() => void runBackup()}>
                  <Download aria-hidden />
                  {backup?.kind === "starting" ? "准备中…" : "下载备份"}
                </Button>
                {info.data && (
                  <span className={muted}>
                    {books.length === 0
                      ? "书库里还没有书"
                      : `${picked ? `已选 ${chosen.length} 本` : `全部 ${books.length} 本`}，压缩前约 ${formatBytes(chosen.reduce((n, b) => n + b.size, 0))}`}
                  </span>
                )}
                {books.length > 0 && (
                  <Button
                    variant="link"
                    className="h-auto px-0 pointer-coarse:min-h-11"
                    disabled={busy}
                    onClick={() => setPicked(picked ? null : new Set((changed.length > 0 ? changed : books).map((b) => b.id)))}
                  >
                    {picked ? "改为备份全部" : "只备份部分书"}
                  </Button>
                )}
              </div>
              {backup?.kind === "done" && (
                <Done>
                  已下载 {backup.name}（{backup.count} 本，{formatBytes(backup.size)}），请确认浏览器已经保存好文件。
                </Done>
              )}
              {backup?.kind === "error" && <p role="alert" className="text-sm text-destructive">{backup.reason}</p>}
              <p className="text-xs text-muted-foreground">
                包含原稿、正文、封面、书目信息和整理选项，以及默认整理选项和过滤词表。不包含密码、API 密钥和访问令牌。
              </p>
            </>
          )}
        </section>
        <section aria-labelledby={`${settingsId}-restore`} className="flex flex-col gap-3 border-t pt-4">
          <h3 id={`${settingsId}-restore`} className="text-sm font-medium">恢复</h3>
          {restore?.kind === "confirm" && selected && (
            <div className="flex flex-col gap-3 rounded-md border p-3">
              <div className="flex flex-col gap-0.5">
                <p className="text-sm font-medium break-all">{selected.name}</p>
                <p className={muted}>
                  备份于 {formatDateTime(selected.backup.manifest.createdAt)}，共 {selected.backup.manifest.books.length} 本
                </p>
              </div>
              {selected.add.length > 0 ? (
                <div className="flex flex-col gap-1 text-sm">
                  <p>
                    将加入 {selected.add.length} 本
                    {selected.skip > 0 && <span className="text-muted-foreground">；另外 {selected.skip} 本已在书库中，跳过，不会覆盖</span>}：
                  </p>
                  <ul tabIndex={0} aria-label="将加入的书" className="max-h-32 list-disc overflow-y-auto pl-5 text-muted-foreground">
                    {selected.add.map((b) => (
                      <li key={b.id}>{b.title}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-sm">{selected.trashed > 0 ? "没有要加入的书。" : "备份里的书都已在书库中，不需要恢复。"}</p>
              )}
              {selected.trashed > 0 && (
                <p className="text-sm">
                  有 {selected.trashed} 本在<Link to="/trash" className="font-medium underline underline-offset-2">回收站</Link>里，请到那里恢复，这里会跳过。
                </p>
              )}
              <div className="flex items-center gap-2 pointer-coarse:min-h-11">
                <Checkbox id={settingsId} checked={withSettings} onCheckedChange={(on) => setWithSettings(on === true)} />
                <Label htmlFor={settingsId} className="leading-normal font-normal">同时恢复默认整理选项和过滤词表（替换现在的）</Label>
              </div>
              <div className="flex flex-wrap gap-2">
                {(selected.add.length > 0 || withSettings) && (
                  <Button onClick={() => void runRestore()}>{selected.add.length > 0 ? `恢复 ${selected.add.length} 本` : "恢复设置"}</Button>
                )}
                <Button variant="outline" onClick={stopRestore}>{selected.add.length > 0 || withSettings ? "取消" : "关闭"}</Button>
              </div>
            </div>
          )}
          {restore?.kind === "running" && (
            <>
              <ProgressBar label="正在恢复" {...restore} />
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" onClick={stopRestore}>停止</Button>
                <span className={muted}>完成前请不要关闭或离开本页。停止后，已恢复的书会保留。</span>
              </div>
            </>
          )}
          {restore?.kind === "saving" && <p role="status" className={muted}>正在恢复默认整理选项和过滤词表…</p>}
          {restore?.kind === "failed" && (
            <>
              <ProgressBar label="停在" {...restore} />
              <p role="alert" className="text-sm text-destructive">
                《{restore.title}》恢复失败：{restore.reason}。
                {restoreJob.current.restored > 0 && `前面 ${restoreJob.current.restored} 本已经恢复。`}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void runRestore()}>从这本继续</Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    restoreJob.current.next++;
                    restoreJob.current.skipped++;
                    void runRestore();
                  }}
                >
                  跳过这本
                </Button>
                <Button variant="outline" onClick={stopRestore}>停止</Button>
              </div>
            </>
          )}
          {!restoring && restore?.kind !== "confirm" && (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Button variant="outline" disabled={backingUp || restore?.kind === "reading"} onClick={() => fileInput.current?.click()}>
                  <Upload aria-hidden />
                  {restore?.kind === "reading" ? "读取中…" : "选择备份文件"}
                </Button>
                <input
                  ref={fileInput}
                  type="file"
                  accept=".zip,application/zip"
                  aria-label="备份文件"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = ""; // 再次选同一个文件时也要触发
                    if (file) void choose(file);
                  }}
                />
                <span className={muted}>选好后先列出会加入哪些书，确认后才写入。</span>
              </div>
              {restore?.kind === "error" && <p role="alert" className="text-sm text-destructive">{restore.reason}</p>}
              {restore?.kind === "done" && (
                <Done>
                  已恢复{restore.count > 0 || !restore.settings ? ` ${restore.count} 本` : ""}
                  {restore.settings && `${restore.count > 0 ? "，以及" : ""}默认整理选项和过滤词表`}
                  {restore.skipped > 0 && `，跳过 ${restore.skipped} 本`}。
                  {restore.count > 0 && <Link to="/" className="font-medium underline underline-offset-2">查看书库</Link>}
                </Done>
              )}
            </>
          )}
        </section>
        <ConfirmDialog
          open={busy && blocker.status === "blocked"}
          onOpenChange={(open) => !open && blocker.reset?.()}
          title={backingUp ? "备份还没有完成，要离开吗？" : "恢复还没有完成，要离开吗？"}
          description={backingUp ? "离开后备份会取消，不会保存文件。" : "离开后恢复会停止，已恢复的书会保留。"}
          confirmLabel="离开"
          confirmVariant="destructive"
          onConfirm={() => blocker.proceed?.()}
        />
      </CardContent>
    </Card>
  );
}

function ProgressBar({ label, done, total, title }: { label: string } & Progress) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex justify-between gap-3 text-sm">
        <span className="min-w-0 truncate">
          {label}《{title}》
        </span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {done} / {total} 本
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={label} aria-valuenow={done} aria-valuemin={0} aria-valuemax={total}>
        <div className="h-full bg-primary transition-all" style={{ width: `${(done / total) * 100}%` }} />
      </div>
    </div>
  );
}

function Done({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-start gap-1.5 text-sm">
      <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

/** changed 为 null 表示从没备份过，不分有没有变化。 */
function BookPicker({ books, changed, picked, onPick }: { books: BackupBook[]; changed: BackupBook[] | null; picked: Set<string>; onPick: (next: Set<string>) => void }) {
  const id = useId();
  // 有变化的排在前面：默认选中的就是它们，打开就能看到。
  const sorted = changed ? [...books].sort((a, b) => Number(b.changed) - Number(a.changed)) : books;
  const pick = (list: BackupBook[]) => onPick(new Set(list.map((b) => b.id)));
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" variant="outline" className="pointer-coarse:h-10" onClick={() => pick(books)}>全选</Button>
        <Button size="xs" variant="outline" className="pointer-coarse:h-10" onClick={() => pick([])}>全不选</Button>
        {changed && changed.length > 0 && (
          <Button size="xs" variant="outline" className="pointer-coarse:h-10" onClick={() => pick(changed)}>
            只选上次备份后有变化的（{changed.length} 本）
          </Button>
        )}
      </div>
      <ul className="max-h-52 overflow-y-auto">
        {sorted.map((b) => (
          <li key={b.id}>
            <label htmlFor={`${id}-${b.id}`} className="flex min-h-8 cursor-pointer items-center gap-2 rounded px-1 text-sm hover:bg-muted pointer-coarse:min-h-11">
              <Checkbox
                id={`${id}-${b.id}`}
                checked={picked.has(b.id)}
                onCheckedChange={(on) => {
                  const next = new Set(picked);
                  if (on === true) next.add(b.id);
                  else next.delete(b.id);
                  onPick(next);
                }}
              />
              <span className="min-w-0 flex-1 truncate">{b.title}</span>
              {changed && b.changed && <span className="shrink-0 text-xs text-muted-foreground">有变化</span>}
              <span className="w-18 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{formatBytes(b.size)}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}
