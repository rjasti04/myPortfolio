import { type ReactNode, useEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

interface PageHeadProps {
  /** For the window's title. */
  name: string;
  title: ReactNode;
  children?: ReactNode;
}

/** A page's title. After a change of page it takes the focus, so that a screen reader starts there. */
export function PageHead({ name, title, children }: PageHeadProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { key } = useLocation();
  // The first page of a visit has this key. There the browser decides.
  const isFirst = key === "default";
  const isBack = useNavigationType() === "POP";

  useEffect(() => {
    document.title = `${name} · Hunter`;
  }, [name]);

  useEffect(() => {
    if (isFirst) return;
    if (!isBack) window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <h1 ref={heading} tabIndex={-1} className="text-2xl font-extrabold tracking-tight sm:text-3xl">
        {title}
      </h1>
      {children}
    </div>
  );
}
