"use client";

import type { ReactNode } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

/**
 * Mobile bottom sheet built on the same accessible Base UI dialog as
 * `components/ui/dialog` (focus trap, Escape, labelled title), styled as a
 * sheet that slides up from the bottom edge and respects the iOS safe area.
 */
export function BottomSheet({
  open,
  onOpenChange,
  children,
  className,
  testId,
  showClose = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  className?: string;
  testId?: string;
  showClose?: boolean;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] duration-200 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
        <DialogPrimitive.Popup
          data-testid={testId}
          className={cn(
            "fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[1.75rem] border-t border-border bg-popover text-sm text-popover-foreground shadow-[0_-20px_60px_-20px_rgb(0_0_0/0.5)] outline-none duration-300 data-open:animate-in data-open:slide-in-from-bottom data-closed:animate-out data-closed:slide-out-to-bottom",
            className,
          )}
        >
          <div className="flex justify-center pt-2.5 pb-1" aria-hidden>
            <span className="h-1.5 w-10 rounded-full bg-foreground/15" />
          </div>
          {showClose && (
            <DialogPrimitive.Close
              className="absolute top-3 right-3 z-10 flex size-9 items-center justify-center rounded-full bg-surface-2 text-muted-foreground transition hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <XIcon className="size-4" aria-hidden />
              <span className="sr-only">{t.app.close}</span>
            </DialogPrimitive.Close>
          )}
          <div className="pb-safe min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1">{children}</div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function SheetTitle({ className, children }: { className?: string; children: ReactNode }) {
  return <DialogPrimitive.Title className={cn("pr-10 text-xl font-bold tracking-tight", className)}>{children}</DialogPrimitive.Title>;
}

export function SheetDescription({ className, children }: { className?: string; children: ReactNode }) {
  return <DialogPrimitive.Description className={cn("text-sm text-muted-foreground", className)}>{children}</DialogPrimitive.Description>;
}

/** Sticky action area at the bottom of a sheet. */
export function SheetFooter({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("sticky bottom-0 -mx-5 mt-4 flex gap-2 border-t border-border bg-popover/95 px-5 pt-3 pb-3 backdrop-blur", className)}>
      {children}
    </div>
  );
}
