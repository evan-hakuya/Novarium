import type { ErrorComponentProps } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/use-can";

/** 页面渲染出错时代替整页或页面内容。两个出口都重新加载网页，不沿用出错时的状态。 */
export function ErrorPage({ error }: ErrorComponentProps) {
  const owner = useCan()("owner");
  return (
    <div role="alert" className="mx-auto flex max-w-xl flex-col gap-4 p-6">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">页面出错了</h1>
      <p className="text-sm text-muted-foreground">刷新页面通常就能恢复。</p>
      <div className="flex flex-wrap gap-2">
        <Button className="pointer-coarse:h-11" onClick={() => location.reload()}>
          刷新页面
        </Button>
        {owner && (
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
