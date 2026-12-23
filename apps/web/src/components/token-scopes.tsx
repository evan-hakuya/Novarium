import { useId } from "react";
import type { TokenScope } from "@/api/tokens";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";

export const DEFAULT_SCOPES: TokenScope[] = ["progress"];

const SCOPES: { id: TokenScope | "read"; name: string; note: string }[] = [
  { id: "read", name: "查看", note: "浏览和搜索书库，读目录、正文、封面和插图。每个访问令牌都有。" },
  { id: "progress", name: "记录阅读进度", note: "读到哪一章会记进书库和统计。给别人用时建议关掉。" },
  { id: "edit", name: "编辑正文", note: "从阅读 App 打开本章网页就能改章节、分卷和正文，不用登录。" },
  { id: "metadata", name: "编辑书籍信息", note: "改书名、作者、简介、标签和封面，以及刮削。" },
];

/** 勾选访问令牌的权限。「查看」固定勾上。 */
export function ScopeFields({ value, onChange, disabled }: { value: TokenScope[]; onChange: (next: TokenScope[]) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-2 text-sm font-medium">权限</legend>
      {SCOPES.map(({ id: scope, name, note }) => (
        <div key={scope} className="flex items-start gap-2">
          <Checkbox
            id={`${id}-${scope}`}
            aria-describedby={`${id}-${scope}-note`}
            className="mt-0.5 pointer-coarse:after:-inset-3.5"
            checked={scope === "read" || value.includes(scope)}
            disabled={disabled || scope === "read"}
            onCheckedChange={(on) => scope !== "read" && onChange(on === true ? [...value, scope] : value.filter((s) => s !== scope))}
          />
          <div className="flex min-w-0 flex-col gap-0.5">
            <label htmlFor={`${id}-${scope}`} className="text-sm">{name}</label>
            <p id={`${id}-${scope}-note`} className="text-xs text-muted-foreground">{note}</p>
          </div>
        </div>
      ))}
      <p role="status" className="text-xs text-amber-700 empty:hidden dark:text-amber-400">
        {(value.includes("edit") || value.includes("metadata")) && "拿到这个书源或章节网页链接的人也能修改你的书，不要分享。"}
      </p>
    </fieldset>
  );
}

/** 访问令牌列表里的权限一览。 */
export const ScopeSummary = ({ value }: { value: TokenScope[] }) => (
  <ul aria-label="权限" className="mt-1 flex w-fit flex-wrap gap-1">
    {SCOPES.filter((s) => s.id === "read" || value.includes(s.id)).map((s) => (
      <li key={s.id}>
        <Badge variant="secondary">{s.name}</Badge>
      </li>
    ))}
  </ul>
);
