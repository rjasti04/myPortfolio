import { createContext, useContext, useState, type ReactNode, type SyntheticEvent } from "react";

const Lit = createContext<number | null>(null);

/** The team that is pointed at or focused anywhere on the page, so that its way can be lit up. */
export const useLit = (): number | null => useContext(Lit);

const teamOf = ({ target }: SyntheticEvent): number | null => {
  const team = target instanceof Element && target.closest<HTMLElement | SVGElement>("[data-team]")?.dataset.team;
  return team ? Number(team) : null;
};

/** The page's content. It keeps the team by itself, so that pointing redraws what uses it and not the whole page. */
export function LitArea({ className, children }: { className?: string; children: ReactNode }) {
  const [lit, setLit] = useState<number | null>(null);
  return (
    <div
      className={className}
      onPointerOver={(event) => setLit(teamOf(event))}
      onPointerLeave={() => setLit(null)}
      onFocus={(event) => setLit(teamOf(event))}
      onBlur={() => setLit(null)}
    >
      <Lit value={lit}>{children}</Lit>
    </div>
  );
}
