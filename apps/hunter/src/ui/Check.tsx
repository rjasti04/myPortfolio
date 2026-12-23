import { clsx } from "clsx";
import { type InputHTMLAttributes, type ReactNode, type Ref, useId } from "react";

interface CheckProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "children"> {
  /** A box, or one of a group of round buttons that share a `name`. */
  type?: "checkbox" | "radio";
  label: ReactNode;
  /** Under the label, and read with the control. */
  hint?: ReactNode;
  ref?: Ref<HTMLInputElement>;
}

/** A box or a round button with its label beside it. The whole row is the target. */
export function Check({ type = "checkbox", label, hint, className, id, ref, ...rest }: CheckProps) {
  const own = useId();
  const controlId = id ?? own;
  return (
    <div className={clsx("flex min-h-9 items-start gap-2.5 py-1.5 pointer-coarse:min-h-11", className)}>
      <input
        ref={ref}
        id={controlId}
        type={type}
        aria-describedby={hint ? `${controlId}-hint` : undefined}
        className="mt-0.5 size-4 shrink-0 accent-brand"
        {...rest}
      />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <label htmlFor={controlId} className="block text-sm">
          {label}
        </label>
        {hint && (
          <p id={`${controlId}-hint`} className="text-sm text-soft">
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}
