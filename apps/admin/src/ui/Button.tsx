import { clsx } from "clsx";
import { LoaderCircle, type LucideIcon } from "lucide-react";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, MouseEvent, Ref } from "react";

export type Look = "primary" | "secondary" | "quiet" | "danger";

const LOOKS: Record<Look, string> = {
  // The one thing to do here. A view, a panel or a question has one at most.
  primary: "border-transparent bg-accent font-semibold text-on-accent hover:bg-accent-strong",
  secondary: "border-edge bg-surface font-medium text-fg hover:bg-hover",
  quiet: "border-transparent font-medium text-fg-soft hover:bg-hover hover:text-fg",
  danger: "border-transparent bg-bad font-semibold text-on-bad hover:bg-bad-strong",
};

/** 36 px to a mouse, or 30 in a row of a list, and 44 px to a finger. */
export const control = (look: Look, { isIcon = false, isSmall = false } = {}, className?: string) =>
  clsx(
    "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border text-sm whitespace-nowrap transition-colors duration-150",
    "pointer-coarse:min-h-11 aria-disabled:cursor-default aria-disabled:opacity-60 disabled:pointer-events-none disabled:opacity-45",
    isSmall ? "min-h-7.5" : "min-h-9",
    isIcon ? clsx("pointer-coarse:w-11", isSmall ? "w-7.5" : "w-9") : isSmall ? "px-2.5" : "px-3.5",
    LOOKS[look],
    className,
  );

interface Shared {
  look?: Look;
  icon?: LucideIcon;
  /** For a row of a list: 30 px to a mouse. */
  isSmall?: boolean;
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, Shared {
  /** Waits for an answer: it keeps the focus, and ignores another press. */
  isBusy?: boolean;
  /** Only the icon shows. `aria-label` names the button, and is its tooltip. */
  isIcon?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  look = "secondary",
  icon: Icon,
  isBusy = false,
  isIcon = false,
  isSmall = false,
  className,
  children,
  onClick,
  type = "button",
  ...rest
}: ButtonProps) {
  const Glyph = isBusy ? LoaderCircle : Icon;
  // aria-busy, not `disabled`: disabling the focused button would drop the focus to the page.
  const press = (event: MouseEvent<HTMLButtonElement>) => (isBusy ? event.preventDefault() : onClick?.(event));
  return (
    <button
      type={type}
      className={control(look, { isIcon, isSmall }, className)}
      aria-busy={isBusy || undefined}
      aria-disabled={isBusy || undefined}
      title={isIcon ? rest["aria-label"] : undefined}
      onClick={press}
      {...rest}
    >
      {Glyph && (
        <Glyph aria-hidden size={isIcon && !isSmall ? 17 : 15} className={isBusy ? "animate-spin" : undefined} />
      )}
      {children}
    </button>
  );
}

/** A link out of the app, to another page of the site, that looks like a button. */
export function ButtonAnchor({
  look = "secondary",
  icon: Icon,
  isSmall,
  className,
  children,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & Shared) {
  return (
    <a className={control(look, { isSmall }, className)} {...rest}>
      {Icon && <Icon aria-hidden size={15} />}
      {children}
    </a>
  );
}
