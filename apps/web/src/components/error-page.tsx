import { useQuery } from "@tanstack/react-query";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { fetchSession, sessionQueryKey } from "@/api/auth";
import { Button } from "@/components/ui/button";

/** 页面渲染出错时代替整页或页面内容。两个出口都重新加载网页，不沿用出错时的状态。 */
export function ErrorPage({ error }: ErrorComponentProps) {
  // 只对受限会话隐藏「回书库」；会话没读到（例如断网）时照样给出。
  const session = useQuery({ queryKey: sessionQueryKey, queryFn: fetchSession, staleTime: 30_000 });
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-4 p-6">
      <div role="alert" className="flex flex-col gap-4">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">页面出错了</h1>
        <p className="text-sm text-muted-foreground">刷新页面通常就能恢复。</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className="pointer-coarse:h-11" onClick={() => location.reload()}>
          刷新页面
        </Button>
        {!session.data?.scopes && (
          <Button variant="outline" className="pointer-coarse:h-11" asChild>
            <a href="/">回书库</a>
          </Button>
        )}
      </div>
      <details className="text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer pointer-coarse:py-3">错误信息</summary>
        <p className="mt-2 rounded-lg bg-muted p-3 font-mono break-words whitespace-pre-wrap">{String(error)}</p>
      </details>
    </div>
  );
}
