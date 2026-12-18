import { TriangleAlertIcon } from "lucide-react";
import type { ProcessOptions, VersionDraft } from "@novarium/core";
import { Segmented } from "@/components/ui/segmented";

const SOURCES = [
  { value: "toc", label: "EPUB 目录" },
  { value: "rules", label: "规则识别" },
] as const;

/** EPUB 的分章依据（ADR 0010）：放在「整理选项」上方，只对 EPUB 显示。目录不足 2 项时固定为规则识别。 */
export function ChapterSourceRow({
  epub,
  options,
  onChange,
  disabled,
}: {
  epub: NonNullable<VersionDraft["epub"]>;
  options: ProcessOptions;
  onChange: (next: ProcessOptions) => void;
  disabled?: boolean;
}) {
  const fallback = epub.tocSize < 2;
  const value = fallback ? "rules" : options.chapterSource;
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-sm font-medium">分章依据</span>
        <Segmented
          label="分章依据"
          options={SOURCES}
          value={value}
          disabled={disabled || fallback}
          onChange={(chapterSource) => onChange({ ...options, chapterSource })}
        />
      </div>
      {fallback ? (
        <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          这本 EPUB 的目录不足 2 项，已改用规则识别。
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {value === "toc" ? "按书里自带的目录分章，目录的上一层是卷。" : "按内置规则和本书的章节正则识别章节标题。"}
        </p>
      )}
    </div>
  );
}
