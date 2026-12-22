import type { ReactNode } from "react";
import { CircleCheck } from "lucide-react";

/** 操作完成的提示条，右侧可以放一个按钮。 */
export function Notice({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm">
      <span className="flex min-w-0 items-start gap-1.5">
        <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span className="min-w-0 break-words">{children}</span>
      </span>
      {action}
    </div>
  );
}
