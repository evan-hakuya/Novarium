import { useRef, useState, type ReactNode } from "react";
import { Tooltip } from "radix-ui";

/** 悬停或聚焦时显示的说明。when 返回 false 时不弹，参数是触发它的元素。读屏名称由按钮的 aria-label 给出，提示作为补充描述。Provider 在 main.tsx。 */
export function Tip({ text, side, when, children }: { text: string; side?: "top" | "bottom"; when?: (trigger: HTMLElement) => boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Tooltip.Root open={open} onOpenChange={(next) => setOpen(next && (!when || (!!trigger.current && when(trigger.current))))}>
      {/* 只有键盘聚焦才弹出：对话框打开时自动聚焦第一个按钮，不该弹提示。 */}
      <Tooltip.Trigger
        asChild
        ref={trigger}
        onFocus={(e) => !e.currentTarget.matches(":focus-visible") && e.preventDefault()}
        // 按着鼠标经过（框选）时不弹。
        onPointerMove={(e) => e.buttons > 0 && e.preventDefault()}
      >
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        {/* 说明不接鼠标：盖在相邻按钮上也不挡点击。对话框里 Radix 会内联 pointer-events:auto，所以要加 !。 */}
        <Tooltip.Content
          side={side}
          sideOffset={4}
          className="pointer-events-none! z-50 max-w-60 rounded-md break-words border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
        >
          {text}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
