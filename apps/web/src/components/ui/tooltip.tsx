import type { ReactNode } from "react";
import { Tooltip } from "radix-ui";

/** 悬停或聚焦时显示的说明。按钮自己的读屏名称（aria-label）另外给出，这里只给看得见的人。 */
export function Tip({ text, children }: { text: string; children: ReactNode }) {
  return (
    // 说明不接鼠标：盖在相邻按钮上时也不挡点击。对话框里 Radix 会内联 pointer-events:auto，所以要加 !。
    <Tooltip.Provider delayDuration={300} disableHoverableContent>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            sideOffset={4}
            className="pointer-events-none! z-50 max-w-60 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
          >
            {text}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
