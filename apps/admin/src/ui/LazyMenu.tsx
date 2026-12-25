import type * as MenuModule from "./Menu";
import {
  cloneElement,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  useEffect,
  useRef,
  useState,
} from "react";

type Menus = typeof MenuModule;
type Intent = "pointer" | "keyboard" | null;

let menus: Menus | null = null;
let loading: Promise<Menus> | null = null;
/** The menus on the page now: each becomes the real one as soon as it has arrived. */
const waitingMenus = new Set<(module: Menus) => void>();
const load = () =>
  (loading ??= import("./Menu").then((module) => {
    menus = module;
    for (const arrive of waitingMenus) arrive(module);
    return module;
  }));

/** The keys that open a menu button (WAI-ARIA menu button), each to the first item. */
const OPENING_KEYS = new Set(["Enter", " ", "ArrowDown"]);

/**
 * `Menu`, kept off the first load: until the trigger is hovered, focused or pressed it is a
 * plain button, and the menu library arrives then. A press made before it has arrived opens
 * the menu once it has, from the keyboard to its first item, as the menu itself would.
 */
export function LazyMenu({
  trigger,
  label,
  align,
  side,
  children,
}: {
  trigger: ReactElement<{ ref?: Ref<HTMLButtonElement> }>;
  label?: ReactNode;
  align?: "start" | "end";
  side?: "top" | "bottom";
  /** The items, from the loaded module. */
  children: (menus: Menus) => ReactNode;
}) {
  const [loaded, setLoaded] = useState(menus);
  const [isOpenAtStart, setIsOpenAtStart] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const waiting = useRef<{ intent: Intent; hadFocus: boolean } | null>(null);

  const start = (intent: Intent) => {
    if (loaded) return;
    const pending = waiting.current;
    if (pending) {
      pending.intent = intent ?? pending.intent;
      return;
    }
    waiting.current = { intent, hadFocus: false };
    void load().then((module) => {
      const pending = waiting.current;
      if (pending) pending.hadFocus = document.activeElement === button.current;
      setIsOpenAtStart(pending?.intent === "pointer");
      setLoaded(() => module);
    });
  };

  // Another menu brought the module: become the real one now, not in the middle of a press
  // of this one, whose focus and touch would land on the button it replaces.
  useEffect(() => {
    if (loaded) return;
    const arrive = (module: Menus) => {
      if (!waiting.current) setLoaded(() => module);
    };
    waitingMenus.add(arrive);
    return () => void waitingMenus.delete(arrive);
  }, [loaded]);

  // The loaded menu's button is a new element: give it the focus the plain one had, and
  // replay a key press it missed through the menu's own handler.
  useEffect(() => {
    const pending = waiting.current;
    if (!loaded || !pending) return;
    waiting.current = null;
    if (pending.intent === "pointer") return;
    const node = button.current;
    if (pending.hadFocus || pending.intent === "keyboard") node?.focus();
    if (pending.intent === "keyboard") {
      node?.dispatchEvent(
        new globalThis.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
    }
  }, [loaded]);

  if (loaded) {
    return (
      <loaded.Menu
        trigger={cloneElement(trigger, { ref: button })}
        label={label}
        align={align}
        side={side}
        defaultOpen={isOpenAtStart}
      >
        {children(loaded)}
      </loaded.Menu>
    );
  }
  return cloneElement(trigger as ReactElement<Record<string, unknown>>, {
    ref: button,
    "aria-haspopup": "menu",
    "aria-expanded": false,
    onPointerEnter: () => start(null),
    onFocus: () => start(null),
    onPointerDown: (event: PointerEvent) => {
      const opens = event.button === 0 && !event.ctrlKey;
      // As the menu's own button does: the tap's focus would land outside the opened menu
      // and close it again.
      if (opens) event.preventDefault();
      start(opens ? "pointer" : null);
    },
    onKeyDown: (event: KeyboardEvent) => {
      const opens = OPENING_KEYS.has(event.key);
      if (opens) event.preventDefault();
      start(opens ? "keyboard" : null);
    },
  });
}
