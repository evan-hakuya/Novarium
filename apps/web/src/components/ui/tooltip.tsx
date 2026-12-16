import type { ReactNode } from "react";
import { Tooltip } from "radix-ui";

/** 悬停或聚焦时显示的说明。读屏名称由按钮的 aria-label 给出，提示作为补充描述。Provider 在 main.tsx。 */
export function Tip({ text, children }: { text: string; children: ReactNode }) {
  return (
    <Tooltip.Root>
      {/* 只有键盘聚焦才弹出：对话框打开时自动聚焦第一个按钮，不该弹提示。 */}
      <Tooltip.Trigger asChild onFocus={(e) => !e.currentTarget.matches(":focus-visible") && e.preventDefault()}>
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        {/* 说明不接鼠标：盖在相邻按钮上也不挡点击。对话框里 Radix 会内联 pointer-events:auto，所以要加 !。 */}
        <Tooltip.Content
          sideOffset={4}
          className="pointer-events-none! z-50 max-w-60 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
        >
          {text}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
