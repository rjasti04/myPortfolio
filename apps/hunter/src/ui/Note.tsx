import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useNotify } from "@/app/notices";
import { useNote } from "@/lib/notes";
import { Button } from "./Button";

/**
 * A note that explains a page, which its reader can hide for good. Hidden, the focus goes to
 * the page's title, so that it is not lost with the button.
 */
export function Note({ name, children }: { name: string; children: ReactNode }) {
  const [isShown, hide] = useNote(name);
  const notify = useNotify();
  if (!isShown) return null;
  return (
    <aside
      aria-label="About this page"
      className="mt-4 flex max-w-3xl items-start gap-3 rounded-lg bg-brand-tint py-2 pr-1.5 pl-4 text-sm"
    >
      <p className="min-w-0 flex-1 py-1.5">{children}</p>
      <Button
        isIcon
        look="quiet"
        icon={X}
        aria-label="Hide this note"
        onClick={() => {
          hide();
          document.querySelector<HTMLElement>("h1")?.focus();
          notify({ text: "Note hidden." });
        }}
      />
    </aside>
  );
}
