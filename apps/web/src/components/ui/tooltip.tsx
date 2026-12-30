import { useRef, useState, type ReactNode } from "react";
import { Tooltip } from "radix-ui";

/** 悬停或聚焦时显示的说明。when 返回 false 时不弹，参数是触发它的元素。读屏名称由按钮的 aria-label 给出，提示作为补充描述。Provider 在 main.tsx。 */
export function Tip({ text, side, when, children }: { text: string; side?: "top" | "bottom"; when?: (trigger: HTMLElement) => boolean; children: ReactNode }) {
  // 开关交给 Radix，不合条件时只是不画：受控地拦下打开，会让 Provider 以为提示一直开着，全站的延迟失效（#463）。
  const [isWanted, setIsWanted] = useState(true);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Tooltip.Root onOpenChange={(open) => open && when && trigger.current && setIsWanted(when(trigger.current))}>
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
      {isWanted && (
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
      )}
    </Tooltip.Root>
  );
}
