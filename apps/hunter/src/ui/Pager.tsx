import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "./Button";

interface PagerProps {
  /** From 0. */
  page: number;
  size: number;
  total: number;
  /** What is paged, for the names of the buttons: "jobs". */
  noun: string;
  onPage: (page: number) => void;
}

/** A page that is still there after the list got shorter. */
export const pageWithin = (page: number, size: number, total: number): number =>
  Math.min(page, Math.max(0, Math.ceil(total / size) - 1));

/** Where one page is enough, there is no pager. */
export function Pager({ page, size, total, noun, onPage }: PagerProps) {
  if (total <= size) return null;
  const last = Math.ceil(total / size) - 1;
  return (
    <nav aria-label={`Pages of ${noun}`} className="flex items-center justify-end gap-1 px-2 py-1.5">
      <p className="mr-2 text-sm text-soft" aria-live="polite">
        {page * size + 1}–{Math.min(total, (page + 1) * size)} of {total}
      </p>
      <Button
        isIcon
        look="quiet"
        icon={ChevronLeft}
        aria-label={`Previous ${noun}`}
        aria-disabled={page === 0 || undefined}
        onClick={() => page > 0 && onPage(page - 1)}
      />
      <Button
        isIcon
        look="quiet"
        icon={ChevronRight}
        aria-label={`Next ${noun}`}
        aria-disabled={page === last || undefined}
        onClick={() => page < last && onPage(page + 1)}
      />
    </nav>
  );
}
