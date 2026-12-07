import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { EllipsisIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface MenuAction {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
}

/** 长按多久打开菜单（毫秒），手指移动超过 MOVE_PX 即取消。 */
const LONG_PRESS_MS = 500;
const MOVE_PX = 10;

/**
 * 编辑模式下章节列表中一行的菜单（ADR 0008）：右键、悬停或聚焦时出现的「⋯」、手机上常显的 44px「⋯」或长按（#256）、
 * Shift+F10 或菜单键，打开同一个菜单。桌面上「⋯」只是看不见，读屏软件始终能找到它。actions 在菜单打开时才计算（要解码正文找标题行）。
 */
export function RowMenu({ label, actions, children }: { label: string; actions: () => MenuAction[]; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  // 长按打开菜单后，松手时的 click 不再打开这一章。
  const swallowClick = useRef(false);
  // 手指点「⋯」：Radix 在按下时就打开菜单，从这里开始滑动列表也会误开；改为松手后的 click 才打开（#256）。
  const touchTrigger = useRef(false);
  const cancel = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType !== "touch") return;
    cancel();
    press.current = {
      x: e.clientX,
      y: e.clientY,
      timer: window.setTimeout(() => {
        press.current = null;
        swallowClick.current = true;
        setOpen(true);
      }, LONG_PRESS_MS),
    };
  };
  const onPointerMove = (e: PointerEvent) => {
    if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > MOVE_PX) cancel();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
      e.preventDefault();
      setOpen(true);
    }
  };

  return (
    <div
      className="group relative select-none [-webkit-touch-callout:none] [&>button:first-child]:pr-9 pointer-coarse:[&>button:first-child]:pr-12"
      onContextMenu={(e) => {
        e.preventDefault();
        setOpen(true);
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onPointerLeave={cancel}
      onTouchEnd={(e) => {
        // 长按打开菜单后松手：不让浏览器补发 mousedown 和 click，否则焦点回到这一行，菜单随即关闭。
        if (!swallowClick.current) return;
        swallowClick.current = false;
        e.preventDefault();
      }}
      onClickCapture={(e) => {
        if (!swallowClick.current) return;
        swallowClick.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
      onKeyDown={onKeyDown}
    >
      {children}
      <DropdownMenu.Root open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenu.Trigger
          aria-label={`「${label}」的操作`}
          onPointerDown={(e) => {
            touchTrigger.current = e.pointerType === "touch";
            if (touchTrigger.current) e.preventDefault();
          }}
          onClick={() => {
            if (touchTrigger.current) setOpen(true);
            touchTrigger.current = false;
          }}
          className={cn(
            "absolute top-1/2 right-1 flex size-7 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground opacity-0 outline-none",
            "group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-muted focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:opacity-100",
            // 手机上「⋯」常显、放大到 44px，点它打开菜单（#256）。
            "pointer-coarse:right-0 pointer-coarse:size-11 pointer-coarse:opacity-100",
          )}
        >
          <EllipsisIcon aria-hidden className="size-4" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" className="z-50 min-w-44 rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md">
            {(open ? actions() : []).map((a) => (
              <DropdownMenu.Item
                key={a.label}
                disabled={a.disabled}
                onSelect={a.onSelect}
                className="cursor-default rounded-sm px-2 py-1.5 outline-none select-none data-disabled:opacity-50 data-highlighted:bg-muted pointer-coarse:py-2.5"
              >
                {a.label}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}
