import { clsx } from "clsx";
import { LoaderCircle, type LucideIcon } from "lucide-react";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, MouseEvent, Ref } from "react";
import { Link, type LinkProps } from "react-router-dom";

export type Look = "primary" | "secondary" | "quiet" | "danger" | "onRail";

const LOOKS: Record<Look, string> = {
  primary: "bg-accent text-on-accent shadow-raise hover:bg-accent-strong",
  secondary: "border border-edge bg-surface text-fg shadow-raise hover:bg-hover",
  quiet: "text-fg-soft hover:bg-hover hover:text-fg",
  danger: "bg-bad text-on-accent shadow-raise hover:bg-bad-strong",
  onRail: "text-rail-soft hover:bg-rail-lit hover:text-on-rail",
};

/** 32 px to a mouse, 44 px to a finger. */
export const control = (look: Look, isIcon = false, className?: string) =>
  clsx(
    "inline-flex min-h-8 shrink-0 items-center justify-center gap-1.5 rounded-md text-sm font-medium whitespace-nowrap transition-colors duration-150",
    "pointer-coarse:min-h-11 aria-disabled:cursor-default aria-disabled:opacity-65 disabled:pointer-events-none disabled:opacity-50",
    isIcon ? "w-8 pointer-coarse:w-11" : "px-3",
    LOOKS[look],
    className,
  );

interface Shared {
  look?: Look;
  icon?: LucideIcon;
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
      className={control(look, isIcon, className)}
      aria-busy={isBusy || undefined}
      aria-disabled={isBusy || undefined}
      title={isIcon ? rest["aria-label"] : undefined}
      onClick={press}
      {...rest}
    >
      {Glyph && <Glyph aria-hidden size={isIcon ? 17 : 15} className={isBusy ? "animate-spin" : undefined} />}
      {children}
    </button>
  );
}

/** A link inside the app that looks like a button. */
export function ButtonLink({ look = "secondary", icon: Icon, className, children, ...rest }: LinkProps & Shared) {
  return (
    <Link className={control(look, false, className)} {...rest}>
      {Icon && <Icon aria-hidden size={15} />}
      {children}
    </Link>
  );
}

/** A link out of the app, to another page of the site, that looks like a button. */
export function ButtonAnchor({
  look = "secondary",
  icon: Icon,
  className,
  children,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & Shared) {
  return (
    <a className={control(look, false, className)} {...rest}>
      {Icon && <Icon aria-hidden size={15} />}
      {children}
    </a>
  );
}
