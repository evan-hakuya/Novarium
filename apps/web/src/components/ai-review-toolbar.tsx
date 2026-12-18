import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import type { AiReview } from "@/lib/use-ai-review";

type Scope = Parameters<AiReview["start"]>[0];

/**
 * 章节异常面板右上的 AI 复核操作：复核可疑行（主要）、复核全部（次要）、进度与取消、撤销全部 AI 修正。
 * AI 未开启时不显示。
 */
export function AiReviewToolbar({ ai, disabled, byToc }: { ai: AiReview; disabled?: boolean; byToc?: boolean }) {
  const [scope, setScope] = useState<Scope | null>(null);
  if (!ai.available) return null;
  // 按 EPUB 目录分章时标题已由目录定下（ADR 0010）。
  if (byToc && !ai.progress) return <span className="text-xs text-muted-foreground">按 EPUB 目录分章，不做 AI 复核章节</span>;
  const description = scope ? ai.confirmText(scope) : null;
  if (scope && description === null) setScope(null);
  if (ai.progress) {
    const percent = Math.round((ai.progress.done / ai.progress.total) * 100);
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <div className="h-1.5 w-32 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full bg-primary transition-all" style={{ width: `${percent}%` }} />
        </div>
        AI 复核中 {ai.progress.done}/{ai.progress.total}
        {ai.progress.waitSeconds !== null && <span role="status">等待限流，约 {ai.progress.waitSeconds} 秒</span>}
        <Button size="xs" variant="outline" onClick={ai.cancel}>
          取消
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
      {ai.error && <span className="text-destructive">{ai.error}</span>}
      {ai.fixedCount > 0 && (
        <Button size="xs" variant="ghost" disabled={disabled} onClick={ai.undoAll}>
          撤销全部 AI 修正
        </Button>
      )}
      {ai.unjudgedCount === 0 ? (
        <span className="text-muted-foreground">AI 已复核全部候选行</span>
      ) : (
        <>
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled || !ai.ready}
            title="发送全部还没判断的候选行，包括编号连续、正文正常的章节标题"
            onClick={() => setScope("all")}
          >
            复核全部（{ai.unjudgedCount} 行）
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={disabled || !ai.ready || ai.unjudgedSuspiciousCount === 0}
            onClick={() => setScope("suspicious")}
          >
            {ai.unjudgedSuspiciousCount === 0 ? "可疑行已复核" : `AI 复核可疑行（${ai.unjudgedSuspiciousCount} 行）`}
          </Button>
        </>
      )}
      <ConfirmDialog
        open={description !== null}
        onOpenChange={(open) => !open && setScope(null)}
        title="开始 AI 复核？"
        description={description ?? ""}
        confirmLabel="开始复核"
        onConfirm={() => {
          if (!scope) return;
          const chosen = scope;
          setScope(null);
          void ai.start(chosen);
        }}
      />
    </div>
  );
}
