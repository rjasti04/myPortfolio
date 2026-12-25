import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";

export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg" | "icon";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "bg-[var(--q-accent-fill)] text-[var(--q-on-accent)] border border-transparent hover:enabled:bg-[var(--q-accent-fill-hover)]",
  secondary:
    "bg-[var(--q-bg-subtle)] text-[var(--q-text-primary)] border border-[var(--q-border-default)] hover:enabled:border-[var(--q-border-strong)]",
  outline:
    "bg-transparent text-[var(--q-text-primary)] border border-[var(--q-border-default)] hover:enabled:bg-[var(--q-bg-subtle)]",
  ghost:
    "bg-transparent text-[var(--q-text-secondary)] border border-transparent hover:enabled:bg-[var(--q-bg-subtle)] hover:enabled:text-[var(--q-text-primary)]",
  danger:
    "bg-[var(--q-negative-fill)] text-[var(--q-on-negative)] border border-transparent hover:enabled:bg-[var(--q-negative-fill-hover)]",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: "h-8 px-2.5 text-xs gap-1.5",
  md: "h-9 px-3.5 text-sm gap-2",
  lg: "h-10 px-4 text-sm gap-2",
  icon: "h-9 w-9 p-0",
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    loading = false,
    leftIcon,
    rightIcon,
    disabled,
    className,
    type = "button",
    children,
    ...props
  },
  ref,
) {
  const isDisabled = Boolean(disabled || loading);
  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      className={cn(
        "inline-flex items-center justify-center rounded-[var(--q-radius-sm)] font-medium whitespace-nowrap transition-colors duration-[var(--q-duration-fast)] select-none",
        "disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer",
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      )}
      {...props}
    >
      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
      ) : (
        leftIcon && (
          <span className="inline-flex shrink-0" aria-hidden="true">
            {leftIcon}
          </span>
        )
      )}
      {children}
      {!loading && rightIcon && (
        <span className="inline-flex shrink-0" aria-hidden="true">
          {rightIcon}
        </span>
      )}
    </button>
  );
});
