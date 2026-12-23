import * as Radix from "@radix-ui/react-dropdown-menu";
import { createContext, type ReactElement, type ReactNode, useContext, useEffect, useRef } from "react";

const ChoiceContext = createContext<(run: () => void) => void>(() => {});

/**
 * A menu on a button. It leaves the page scrolling. What is chosen runs once the menu has
 * closed and its button has the focus again, so that a dialog it opens gives it back there.
 */
export function Menu({
  trigger,
  label,
  children,
  side,
}: {
  trigger: ReactElement;
  label?: string;
  children: ReactNode;
  side?: "top" | "bottom";
}) {
  const chosen = useRef<(() => void) | null>(null);
  const onClosed = () => {
    if (chosen.current) queueMicrotask(chosen.current);
    chosen.current = null;
  };
  // Gone before it ran, as when the session ends: it is not for whoever comes next.
  useEffect(() => () => void (chosen.current = null), []);
  return (
    <Radix.Root modal={false}>
      <Radix.Trigger asChild>{trigger}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          align="end"
          side={side}
          sideOffset={4}
          collisionPadding={8}
          onCloseAutoFocus={onClosed}
          className="z-40 max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-48 overflow-y-auto rounded-lg border border-line bg-panel p-1 text-ink shadow-float"
        >
          {label && <Radix.Label className="px-3 pt-2 pb-1 text-xs text-faint">{label}</Radix.Label>}
          <ChoiceContext value={(run) => void (chosen.current = run)}>{children}</ChoiceContext>
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

const item =
  "flex min-h-9 w-full items-center gap-2.5 rounded-md px-3 text-sm font-medium outline-none select-none pointer-coarse:min-h-11 data-[highlighted]:bg-brand-tint";

export function MenuItem({ onSelect, children }: { onSelect: () => void; children: ReactNode }) {
  const choose = useContext(ChoiceContext);
  return (
    <Radix.Item className={item} onSelect={() => choose(onSelect)}>
      {children}
    </Radix.Item>
  );
}

/** Out of the app, to another part of the site. */
export function MenuLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Radix.Item asChild className={item}>
      <a href={href}>{children}</a>
    </Radix.Item>
  );
}

export const MenuLine = () => <Radix.Separator className="my-1 h-px bg-line" />;
