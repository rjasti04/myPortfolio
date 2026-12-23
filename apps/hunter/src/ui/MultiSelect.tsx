import { clsx } from "clsx";
import { Check, ChevronDown, X } from "lucide-react";
import { type FocusEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "./Button";

export interface OptionGroup {
  label: string;
  options: [value: string, text: string][];
}

interface MultiSelectProps {
  /** The element that names it, such as a legend. */
  labelledBy: string;
  describedBy?: string;
  groups: OptionGroup[];
  /** In the order of the options. */
  picked: string[];
  onPick: (picked: string[]) => void;
  max?: number;
  placeholder?: string;
  searchLabel?: string;
  /** Said once the most are chosen. */
  capHint?: string;
  isInvalid?: boolean;
}

/**
 * Several values from a long list. The chosen ones stand as chips, each with its own remove
 * button. The button below them opens a search over the list, which filters by name or by
 * value. At `max` the rest cannot be chosen, and a line says why.
 *
 * Keys: in the search, an arrow goes into the list and Enter picks the first match without
 * sending the form. In the list, arrows go round, Home and End jump, Enter and Space pick,
 * and typing goes back to the search. Escape closes it and gives the focus to its button.
 */
export function MultiSelect({
  labelledBy,
  describedBy,
  groups,
  picked,
  onPick,
  max = Infinity,
  placeholder = "Choose…",
  searchLabel = "Search",
  capHint,
  isInvalid = false,
}: MultiSelectProps) {
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [chipAt, setChipAt] = useState<number | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const order = groups.flatMap(({ options }) => options);
  const texts = new Map(order);
  const chosen = new Set(picked);
  const isFull = chosen.size >= max;
  const wanted = search.trim().toLowerCase();
  const matches = ([value, text]: [string, string]) =>
    !wanted || text.toLowerCase().includes(wanted) || value.toLowerCase().includes(wanted);
  const shown = groups
    .map((group) => ({ ...group, options: group.options.filter(matches) }))
    .filter(({ options }) => options.length);

  useEffect(() => {
    if (isOpen) searchBox.current?.focus();
  }, [isOpen]);

  // After a chip goes, the focus stays among the chips, or goes to the button.
  useEffect(() => {
    if (chipAt === null) return;
    const chips = wrap.current?.querySelectorAll<HTMLElement>("[data-chip]") ?? [];
    (chips[Math.min(chipAt, chips.length - 1)] ?? trigger.current)?.focus();
    setChipAt(null);
  }, [chipAt]);

  const toggle = (value: string) => {
    if (!chosen.has(value) && isFull) return;
    const next = chosen.has(value) ? picked.filter((item) => item !== value) : [...picked, value];
    const at = new Map(order.map(([code], index) => [code, index]));
    onPick(next.sort((a, b) => (at.get(a) ?? 0) - (at.get(b) ?? 0)));
  };

  const close = (toButton = false) => {
    setIsOpen(false);
    setSearch("");
    if (toButton) trigger.current?.focus();
  };

  const options = () => [...(list.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const all = options();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      (event.key === "ArrowDown" ? all[0] : all.at(-1))?.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const first = shown.flatMap(({ options: items }) => items).find(([value]) => chosen.has(value) || !isFull);
      if (first) toggle(first[0]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  };

  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = options();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (index: number) => all[(index + all.length) % all.length]?.focus();
    const value = (document.activeElement as HTMLElement | null)?.dataset.value;
    if (event.key === "ArrowDown") go(at + 1);
    else if (event.key === "ArrowUp") go(at - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(all.length - 1);
    else if ((event.key === "Enter" || event.key === " ") && value) toggle(value);
    else if (event.key === "Escape") {
      event.stopPropagation();
      close(true);
    } else {
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) searchBox.current?.focus();
      return;
    }
    event.preventDefault();
  };

  // Leaving it, by Tab or a click elsewhere, closes it.
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (isOpen && !event.currentTarget.contains(event.relatedTarget)) close();
  };

  const limit = Number.isFinite(max) ? ` of ${max}` : "";
  const summary = chosen.size ? `${chosen.size}${limit} chosen` : placeholder;

  return (
    <div ref={wrap} className="min-w-0" onBlur={onBlur}>
      {picked.length > 0 && (
        <ul aria-label="Chosen" className="mb-2 flex flex-wrap gap-1.5">
          {picked.map((value, index) => (
            <li
              key={value}
              className="inline-flex items-center gap-1 rounded-md border border-edge bg-panel py-0.5 pr-0.5 pl-2.5 text-sm"
            >
              <span className="[overflow-wrap:anywhere]">{texts.get(value) ?? value}</span>
              <Button
                data-chip
                isIcon
                look="quiet"
                icon={X}
                aria-label={`Remove ${texts.get(value) ?? value}`}
                onClick={() => {
                  onPick(picked.filter((item) => item !== value));
                  setChipAt(index);
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <button
        ref={trigger}
        type="button"
        aria-expanded={isOpen}
        aria-controls={`${id}-menu`}
        aria-labelledby={`${labelledBy} ${id}-summary`}
        aria-describedby={describedBy}
        aria-invalid={isInvalid || undefined}
        onClick={() => (isOpen ? close() : setIsOpen(true))}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !isOpen) {
            event.preventDefault();
            setIsOpen(true);
          }
        }}
        className={clsx(
          "flex min-h-9 w-full max-w-md items-center justify-between gap-2 rounded-md border border-edge bg-panel px-3 text-left text-sm",
          "pointer-coarse:min-h-11 hover:border-brand-text aria-[invalid=true]:border-bad",
        )}
      >
        <span id={`${id}-summary`}>{summary}</span>
        <ChevronDown aria-hidden size={16} className={clsx("shrink-0 transition-transform", isOpen && "rotate-180")} />
      </button>
      <div id={`${id}-menu`} hidden={!isOpen} className="mt-2 max-w-md rounded-md border border-edge bg-panel p-2">
        <input
          ref={searchBox}
          type="search"
          autoComplete="off"
          aria-label={searchLabel}
          aria-controls={`${id}-list`}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={onSearchKey}
          className="min-h-9 w-full min-w-0 rounded-md border border-edge bg-panel px-3 text-sm pointer-coarse:min-h-11 pointer-coarse:text-base"
        />
        <div
          ref={list}
          id={`${id}-list`}
          role="listbox"
          aria-multiselectable="true"
          aria-labelledby={labelledBy}
          aria-describedby={isFull ? `${id}-cap` : undefined}
          onKeyDown={onListKey}
          className="mt-2 max-h-64 overflow-y-auto overscroll-contain"
        >
          {shown.map((group, index) => (
            <div key={group.label} role="group" aria-labelledby={`${id}-group-${index}`}>
              <div
                id={`${id}-group-${index}`}
                role="presentation"
                className="px-2 pt-2 pb-1 text-xs font-semibold text-soft uppercase"
              >
                {group.label}
              </div>
              {group.options.map(([value, text]) => {
                const isOn = chosen.has(value);
                const isOff = isFull && !isOn;
                return (
                  <div
                    key={value}
                    role="option"
                    tabIndex={-1}
                    data-value={value}
                    aria-selected={isOn}
                    aria-disabled={isOff || undefined}
                    onClick={(event) => {
                      toggle(value);
                      event.currentTarget.focus();
                    }}
                    className={clsx(
                      "flex min-h-9 cursor-default items-center justify-between gap-2 rounded px-2 text-sm pointer-coarse:min-h-11",
                      "hover:bg-brand-tint focus:bg-brand-tint aria-disabled:opacity-55",
                    )}
                  >
                    <span className="[overflow-wrap:anywhere]">{text}</span>
                    {isOn && <Check aria-hidden size={16} className="shrink-0 text-brand-text" />}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {!shown.length && <p className="px-2 py-2 text-sm text-soft">No matches.</p>}
        {isFull && (
          <p id={`${id}-cap`} className="px-2 pt-2 text-sm text-soft">
            {capHint ?? `You can choose up to ${max}. Remove one to add another.`}
          </p>
        )}
      </div>
    </div>
  );
}
