import { clsx } from "clsx";
import { HunterError, messageOf } from "@/api/client";
import { Message } from "@/ui/States";

/** A line beside what it is about. */
export interface Said {
  tone: "error" | "warn" | "info";
  text: string;
}

export const isDenied = (error: unknown) => error instanceof HunterError && error.isDenied;

/** What went wrong, unless the session ended: the page gives way to the gate then. */
export const failed = (error: unknown): Said | null =>
  isDenied(error) ? null : { tone: "error", text: messageOf(error) };

/**
 * An error is read out at once. Anything else is written here and said by the notice at the
 * bottom of the page, so that it is not heard twice.
 */
export function SaidLine({ said, className }: { said: Said | null; className?: string }) {
  if (!said) return null;
  if (said.tone === "error")
    return (
      <div className={className}>
        <Message tone="error">{said.text}</Message>
      </div>
    );
  return (
    <p
      className={clsx(
        "rounded-md px-3 py-2 text-sm text-ink",
        said.tone === "warn" ? "bg-blaze-tint" : "bg-brand-tint",
        className,
      )}
    >
      {said.text}
    </p>
  );
}
