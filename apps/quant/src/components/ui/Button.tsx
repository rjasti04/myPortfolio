import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";

/** `stop` opens something destructive; `danger` is the button that does it. */
export type ButtonVariant = "primary" | "outline" | "ghost" | "stop" | "danger";
export type ButtonSize = "sm" | "md" | "icon";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "border-[var(--q-accent)] bg-[var(--q-accent)] text-[var(--q-on-accent)] hover:border-[var(--q-accent-strong)] hover:bg-[var(--q-accent-strong)]",
  outline: "border-[var(--q-control)] bg-[var(--q-bg-plate)] text-[var(--q-text-primary)] hover:bg-[var(--q-bg-hover)]",
  ghost: "border-transparent text-[var(--q-text-primary)] hover:bg-[var(--q-bg-hover)]",
  stop: "border-[var(--q-negative)] bg-[var(--q-bg-plate)] text-[var(--q-negative)] hover:bg-[var(--q-negative-soft)]",
  danger:
    "border-[var(--q-negative)] bg-[var(--q-negative)] text-[var(--q-on-negative)] hover:border-[var(--q-negative-strong)] hover:bg-[var(--q-negative-strong)]",
};

/** A locked button is an outline with nothing in it. Its label should say what locks it. */
const LOCKED_CLASSES =
  "cursor-not-allowed border-dashed border-[var(--q-text-secondary)] text-[var(--q-text-secondary)]";

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: "min-h-10 gap-1.5 px-3 text-sm",
  md: "min-h-11 gap-2 px-4 text-sm",
  icon: "h-10 w-10",
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "outline",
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
        "inline-flex select-none items-center justify-center border-2 text-center font-semibold leading-tight transition-colors duration-[var(--q-duration-fast)]",
        SIZE_CLASSES[size],
        disabled && !loading ? LOCKED_CLASSES : VARIANT_CLASSES[variant],
        loading ? "cursor-progress" : !disabled && "cursor-pointer",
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
