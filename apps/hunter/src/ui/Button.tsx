import { clsx } from "clsx";
import { LoaderCircle, type LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes, MouseEvent, Ref } from "react";
import { Link, type LinkProps } from "react-router-dom";

type Look = "primary" | "outline" | "quiet" | "danger" | "onRail";

const LOOKS: Record<Look, string> = {
  primary: "bg-brand text-on-brand hover:bg-brand-strong",
  outline: "border border-edge bg-panel text-ink hover:border-brand-text hover:bg-brand-tint",
  quiet: "text-brand-text hover:bg-brand-tint",
  danger: "bg-bad text-on-brand hover:bg-bad-strong",
  /** On green, or on the red of an error. */
  onRail: "text-current underline-offset-4 hover:underline",
};

const shape = (look: Look, isIcon: boolean, className?: string) =>
  clsx(
    "inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-md font-semibold whitespace-nowrap",
    "text-sm transition-colors duration-100 pointer-coarse:min-h-11 aria-disabled:cursor-default aria-disabled:opacity-65 disabled:pointer-events-none disabled:opacity-55",
    isIcon ? "w-9 pointer-coarse:w-11" : "px-3",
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
  /** Only the icon shows. `aria-label` names the button. */
  isIcon?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  look = "outline",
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
  const press = (event: MouseEvent<HTMLButtonElement>) => (isBusy ? event.preventDefault() : onClick?.(event));
  return (
    <button
      type={type}
      className={shape(look, isIcon, className)}
      aria-busy={isBusy || undefined}
      aria-disabled={isBusy || undefined}
      title={isIcon ? rest["aria-label"] : undefined}
      onClick={press}
      {...rest}
    >
      {Glyph && <Glyph aria-hidden size={isIcon ? 18 : 16} className={isBusy ? "animate-spin" : undefined} />}
      {children}
    </button>
  );
}

/** A link that looks like a button, for going somewhere. */
export function ButtonLink({ look = "outline", icon: Icon, className, children, ...rest }: LinkProps & Shared) {
  return (
    <Link className={shape(look, false, className)} {...rest}>
      {Icon && <Icon aria-hidden size={16} />}
      {children}
    </Link>
  );
}
