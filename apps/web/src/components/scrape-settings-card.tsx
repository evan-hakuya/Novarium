import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { describeError } from "@/api/books";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon } from "lucide-react";
import {
  checkScrape,
  clearScrapeKey,
  fetchScrapeStatus,
  saveScrapeKey,
  saveScrapeSources,
  scrapeFailureReason,
  scrapeStatusQueryKey,
  sourceNames,
  type ScrapeStatus,
} from "@/api/scrape";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** 设置页的刮削卡片（ADR 0006、0009）：启用与排序刮削源；填写、替换、清除 DaoSearch 密钥，测试连接。 */
export function ScrapeSettingsCard() {
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: scrapeStatusQueryKey, queryFn: fetchScrapeStatus });
  const [key, setKey] = useState("");
  const [done, setDone] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [editingKey, setEditingKey] = useState(false);
  const check = useMutation({ mutationFn: checkScrape });
  const onSaved = (next: Awaited<ReturnType<typeof fetchScrapeStatus>>) => {
    queryClient.setQueryData(scrapeStatusQueryKey, next);
    setKey("");
    check.reset();
  };
  const save = useMutation({
    mutationFn: saveScrapeKey,
    onSuccess: (next) => {
      onSaved(next);
      setDone(true);
    },
  });
  const clear = useMutation({
    mutationFn: clearScrapeKey,
    onSuccess: (next) => {
      onSaved(next);
      setDone(false);
    },
  });
  const busy = save.isPending || clear.isPending;
  const quota = check.data;
  function closeClear() {
    if (clear.isPending) return;
    clear.reset();
    setConfirmClear(false);
  }

  const configured = !!status.data?.configured;
  // DaoSearch 一行里的密钥状态；点「设置密钥」「管理密钥」在这一行下面展开密钥表单。
  const keyStatus = status.data && (
    <>
      <span id="daosearch-key-status" className="text-xs text-muted-foreground max-sm:sr-only">
        {configured ? <code>{status.data.keyHint}</code> : "未设置密钥"}
      </span>
      <Button
        variant="link"
        size="xs"
        aria-expanded={editingKey}
        aria-controls={editingKey ? "daosearch-key-panel" : undefined}
        className="pointer-coarse:h-11"
        onClick={() => {
          // 收起时清掉没保存的输入和上次的结果，再展开时不会误以为是新结果。
          if (editingKey) {
            setKey("");
            setDone(false);
            check.reset();
          }
          setEditingKey((v) => !v);
        }}
      >
        {configured ? "管理密钥" : "设置密钥"}
      </Button>
    </>
  );
  const keyPanel = editingKey && (
    <form
      id="daosearch-key-panel"
      className="flex flex-col gap-3 rounded-md bg-muted/40 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim()) save.mutate(key.trim());
      }}
    >
      <p className="text-xs text-muted-foreground">设置密钥后才能启用 DaoSearch。密钥在 DaoSearch 开发者页生成。DaoSearch 按次消耗点数，6 小时内重复的请求不消耗。</p>
      {configured && (
        <p className="text-sm">
          当前密钥：<code>{status.data?.keyHint}</code>
        </p>
      )}
      <div className="flex flex-col gap-2">
        <Label htmlFor="daosearch-key">{configured ? "新密钥" : "API 密钥"}</Label>
        <div className="flex gap-2">
          <Input
            id="daosearch-key"
            type="password"
            autoComplete="off"
            value={key}
            disabled={busy}
            onChange={(e) => {
              setKey(e.target.value);
              setDone(false);
            }}
          />
          <Button type="submit" disabled={busy || !key.trim()}>
            {save.isPending ? "保存中…" : "保存"}
          </Button>
        </div>
        {done && <span className="text-sm text-muted-foreground">已保存</span>}
        {save.isError && <span className="text-sm text-destructive">{describeError(save.error)}</span>}
      </div>
      {configured && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Button type="button" variant="outline" size="sm" disabled={busy || check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? "测试中…" : "测试连接"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              clear.reset();
              setConfirmClear(true);
            }}
          >
            清除密钥
          </Button>
          {quota && (
            <span className="text-muted-foreground">
              连接正常，今日剩余 {quota.remaining ?? "?"}
              {quota.limit !== null && ` / ${quota.limit}`} 点
            </span>
          )}
          {check.isError && <span className="text-destructive">连接失败：{scrapeFailureReason(check.error)}</span>}
        </div>
      )}
    </form>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>刮削</CardTitle>
        <CardDescription>同时搜索勾选的刮削源，同一本书合为一条，排在前面的优先采用。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {status.isError && <p className="text-sm text-destructive">{describeError(status.error)}</p>}
        {status.data && <SourceOrder sources={status.data.sources} daoSearchStatus={keyStatus} daoSearchPanel={keyPanel} />}
      </CardContent>
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={(open) => !open && closeClear()}
        title="清除 DaoSearch 密钥？"
        description="清除后不显示刮削功能。"
        confirmLabel={clear.isPending ? "清除中…" : "清除密钥"}
        confirmVariant="destructive"
        pending={clear.isPending}
        error={clear.isError ? describeError(clear.error) : null}
        onConfirm={() =>
          clear.mutate(undefined, {
            onSuccess: () => {
              setConfirmClear(false);
              // 「清除密钥」按钮随之消失，弹窗关闭后焦点会落到页面开头；改为放到密钥输入框。
              setTimeout(() => document.getElementById("daosearch-key")?.focus(), 0);
            },
          })
        }
      />
    </Card>
  );
}

type Sources = ScrapeStatus["sources"];

/** 刮削源的启用与优先级（#306）。拖动把手排序；键盘和手机用「上移」「下移」。改动立刻保存。 */
function SourceOrder({
  sources,
  daoSearchStatus,
  daoSearchPanel,
}: {
  sources: Sources;
  /** DaoSearch 一行右侧的密钥状态与按钮。 */
  daoSearchStatus: ReactNode;
  /** 展开时显示在 DaoSearch 一行下面的密钥表单。 */
  daoSearchPanel: ReactNode;
}) {
  const queryClient = useQueryClient();
  const [dragging, setDragging] = useState<number | null>(null);
  const save = useMutation({
    mutationKey: ["scrape-sources"],
    mutationFn: saveScrapeSources,
    onMutate: async (next) => {
      // 先取消在途的读取，免得旧响应把刚排好的顺序盖回去。
      await queryClient.cancelQueries({ queryKey: scrapeStatusQueryKey });
      queryClient.setQueryData<ScrapeStatus>(scrapeStatusQueryKey, (old) => old && { ...old, sources: next as Sources });
    },
    // 连续点击时只认最后一次保存的结果。
    onSuccess: (next) => {
      if (queryClient.isMutating({ mutationKey: ["scrape-sources"] }) <= 1) queryClient.setQueryData(scrapeStatusQueryKey, next);
    },
    // 保存失败时重新读取，界面回到服务端的顺序。
    onError: () => queryClient.invalidateQueries({ queryKey: scrapeStatusQueryKey }),
  });
  // 「上移」「下移」到头时用 aria-disabled，不用 disabled：按钮所在的行移到最前或最后时焦点不丢。
  const move = (from: number, to: number) => {
    if (to < 0 || to >= sources.length || from === to) return;
    const next = [...sources];
    next.splice(to, 0, next.splice(from, 1)[0]!);
    save.mutate(next);
  };
  return (
    <div className="flex flex-col gap-2">
      <Label id="scrape-sources-label">刮削源（按优先级）</Label>
      <ol aria-labelledby="scrape-sources-label" className="flex max-w-xl flex-col divide-y rounded-lg border">
        {sources.map((s, i) => (
          <li
            key={s.id}
            onDragOver={(e) => dragging !== null && e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (dragging !== null) move(dragging, i);
              setDragging(null);
            }}
            className={`flex flex-col gap-2 px-2 py-1.5 ${dragging === i ? "opacity-50" : ""}`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                draggable
                onDragStart={() => setDragging(i)}
                onDragEnd={() => setDragging(null)}
                aria-hidden
                className="cursor-grab text-muted-foreground max-md:hidden"
              >
                <GripVerticalIcon className="size-4" />
              </span>
              <Checkbox
                id={`scrape-source-${s.id}`}
                aria-describedby={s.id === "daosearch" ? "daosearch-key-status" : undefined}
                checked={s.enabled && s.available}
                disabled={!s.available}
                onCheckedChange={(c) => save.mutate(sources.map((o) => (o.id === s.id ? { ...o, enabled: c === true } : o)))}
              />
              <label htmlFor={`scrape-source-${s.id}`} className="text-sm">
                {sourceNames[s.id]}
              </label>
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1">{s.id === "daosearch" && daoSearchStatus}</span>
              <Button variant="ghost" size="icon" className="pointer-coarse:size-11 aria-disabled:opacity-50" aria-label={`上移 ${sourceNames[s.id]}`} aria-disabled={i === 0} onClick={() => move(i, i - 1)}>
                <ArrowUpIcon aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="pointer-coarse:size-11 aria-disabled:opacity-50"
                aria-label={`下移 ${sourceNames[s.id]}`}
                aria-disabled={i === sources.length - 1}
                onClick={() => move(i, i + 1)}
              >
                <ArrowDownIcon aria-hidden />
              </Button>
            </div>
            {s.id === "daosearch" && daoSearchPanel}
          </li>
        ))}
      </ol>
      {save.isError && <p role="alert" className="text-sm text-destructive">保存失败：{describeError(save.error)}</p>}
    </div>
  );
}
