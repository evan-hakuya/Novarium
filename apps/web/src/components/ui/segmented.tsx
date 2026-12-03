import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** 多选一的分段控件（aria-pressed），不是切换面板的标签页。书库排序、用量的层级与样式切换共用。 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  disabled,
}: {
  options: readonly { value: T; label: ReactNode }[];
  value: T | undefined;
  onChange: (value: T) => void;
  /** 没有可见标题时作为整组的名称。 */
  label?: string;
  disabled?: boolean;
}) {
  return (
    <div role={label ? "group" : undefined} aria-label={label} className="inline-flex rounded-lg bg-muted p-[3px]">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          disabled={disabled}
          className={cn(
            "inline-flex h-7 items-center gap-1 rounded-md border border-transparent px-2.5 text-[0.8rem] font-medium whitespace-nowrap transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 pointer-coarse:h-10 [&_svg]:size-3.5",
            value === o.value
              ? "bg-background text-foreground shadow-sm dark:border-input dark:bg-input/30"
              : "text-muted-foreground hover:text-foreground",
          )}
          onClick={() => value !== o.value && onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
