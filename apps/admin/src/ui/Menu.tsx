import * as Radix from "@radix-ui/react-dropdown-menu";
import { createContext, type ReactElement, type ReactNode, useContext, useEffect, useRef } from "react";

const ChoiceContext = createContext<(run: () => void) => void>(() => {});

/**
 * A menu on a button: arrow keys move through it, Escape closes it and gives the focus back.
 * It leaves the page scrolling. What is chosen runs once the menu has closed.
 */
export function Menu({
  trigger,
  label,
  children,
  align = "end",
  side = "bottom",
  defaultOpen = false,
}: {
  trigger: ReactElement;
  label?: ReactNode;
  children: ReactNode;
  align?: "start" | "end";
  side?: "top" | "bottom";
  /** Open from the start: pressed before this module had arrived (`LazyMenu`). */
  defaultOpen?: boolean;
}) {
  const chosen = useRef<(() => void) | null>(null);
  const onClosed = () => {
    if (chosen.current) queueMicrotask(chosen.current);
    chosen.current = null;
  };
  // Gone before it ran, as when the session ends: it is not for whoever comes next.
  useEffect(() => () => void (chosen.current = null), []);
  return (
    <Radix.Root modal={false} defaultOpen={defaultOpen}>
      <Radix.Trigger asChild>{trigger}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          align={align}
          side={side}
          sideOffset={6}
          collisionPadding={8}
          onCloseAutoFocus={onClosed}
          className="z-40 max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-56 overflow-y-auto rounded-xl border border-line bg-surface p-1.5 text-fg shadow-lift"
        >
          {label && (
            <Radix.Label className="mb-1.5 border-b border-line px-2.5 pt-1.5 pb-2 text-sm text-fg-soft">
              {label}
            </Radix.Label>
          )}
          <ChoiceContext value={(run) => void (chosen.current = run)}>{children}</ChoiceContext>
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

const item =
  "flex min-h-9 w-full items-center gap-2 rounded-md px-2.5 outline-none select-none transition-colors duration-150 pointer-coarse:min-h-11 data-[highlighted]:bg-hover aria-[current=page]:font-semibold aria-[current=page]:text-accent-fg";

export function MenuItem({
  onSelect,
  isCurrent = false,
  children,
}: {
  onSelect: () => void;
  isCurrent?: boolean;
  children: ReactNode;
}) {
  const choose = useContext(ChoiceContext);
  return (
    <Radix.Item className={item} aria-current={isCurrent ? "page" : undefined} onSelect={() => choose(onSelect)}>
      {children}
    </Radix.Item>
  );
}

/** Out of the app, to another page of the site. */
export function MenuLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Radix.Item asChild className={item}>
      <a href={href}>{children}</a>
    </Radix.Item>
  );
}

export const MenuLine = () => <Radix.Separator className="my-1.5 h-px bg-line" />;
