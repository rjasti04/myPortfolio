import type { ReactNode } from "react";
import * as RadixDialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  maxWidthClass?: string;
  preventClose?: boolean;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  maxWidthClass = "max-w-lg",
  preventClose = false,
}: DialogProps) {
  return (
    <RadixDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && preventClose) return;
        onOpenChange(next);
      }}
    >
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[var(--q-z-modal)] bg-[var(--q-bg-overlay)] backdrop-blur-[2px]" />
        <RadixDialog.Content
          onEscapeKeyDown={(e) => {
            if (preventClose) e.preventDefault();
          }}
          onPointerDownOutside={(e) => {
            if (preventClose) e.preventDefault();
          }}
          className={cn(
            "fixed left-1/2 top-1/2 z-[var(--q-z-modal)] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2",
            "rounded-[var(--q-radius-lg)] border border-[var(--q-border-default)] bg-[var(--q-bg-elevated)] shadow-[var(--q-shadow-lg)]",
            "flex max-h-[85vh] flex-col focus:outline-none",
            maxWidthClass
          )}
        >
          <div className="flex items-start justify-between gap-4 border-b border-[var(--q-border-subtle)] px-5 py-4">
            <div>
              <RadixDialog.Title className="text-base font-semibold text-[var(--q-text-primary)]">
                {title}
              </RadixDialog.Title>
              {description && (
                <RadixDialog.Description className="mt-1 text-xs text-[var(--q-text-secondary)]">
                  {description}
                </RadixDialog.Description>
              )}
            </div>
            {!preventClose && (
              <RadixDialog.Close asChild>
                <Button variant="ghost" size="icon" aria-label="Close dialog">
                  <X className="h-4 w-4" />
                </Button>
              </RadixDialog.Close>
            )}
          </div>
          <div className="overflow-y-auto px-5 py-4">{children}</div>
          {footer && (
            <div className="flex items-center justify-end gap-2 border-t border-[var(--q-border-subtle)] px-5 py-3">
              {footer}
            </div>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = true,
  loading = false,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={body}
      preventClose={loading}
      maxWidthClass="max-w-md"
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button
            variant={destructive ? "danger" : "primary"}
            loading={loading}
            onClick={() => {
              void onConfirm();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <span className="sr-only">{body}</span>
    </Dialog>
  );
}

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  side?: "left" | "right";
  children: ReactNode;
  footer?: ReactNode;
}

export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  side = "right",
  children,
  footer,
}: DrawerProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[var(--q-z-modal)] bg-[var(--q-bg-overlay)] backdrop-blur-[2px]" />
        <RadixDialog.Content
          className={cn(
            "fixed top-0 bottom-0 z-[var(--q-z-modal)] flex w-[min(92vw,440px)] flex-col",
            "border-[var(--q-border-default)] bg-[var(--q-bg-elevated)] shadow-[var(--q-shadow-lg)] focus:outline-none",
            side === "right" ? "right-0 border-l" : "left-0 border-r"
          )}
        >
          <div className="flex items-start justify-between gap-4 border-b border-[var(--q-border-subtle)] px-5 py-4">
            <div>
              <RadixDialog.Title className="text-base font-semibold text-[var(--q-text-primary)]">
                {title}
              </RadixDialog.Title>
              {description && (
                <RadixDialog.Description className="mt-1 text-xs text-[var(--q-text-secondary)]">
                  {description}
                </RadixDialog.Description>
              )}
            </div>
            <RadixDialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="Close panel">
                <X className="h-4 w-4" />
              </Button>
            </RadixDialog.Close>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer && (
            <div className="flex items-center justify-end gap-2 border-t border-[var(--q-border-subtle)] px-5 py-3">
              {footer}
            </div>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
