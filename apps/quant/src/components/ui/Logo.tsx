/**
 * Quant's mark: a Q made of the line itself. The ring is track, and the train leaves it as the
 * letter's tail. `public/icon.png` is the same drawing, for the browser's tab.
 */
function LogoMark() {
  return (
    <svg aria-hidden="true" viewBox="2 2 44 44" className="h-[1em] w-auto shrink-0">
      <path
        d="M40 22V15L30.5 5.5H15.5L5.5 15.5V30.5L15 40H22"
        fill="none"
        strokeWidth="7"
        className="stroke-[var(--q-track)]"
      />
      <path d="M22 28.4 28.4 22 46 39.6V46H39.6Z" className="fill-[var(--q-accent)]" />
    </svg>
  );
}

/** The mark with the name beside it, as tall as the text around it. `nameClass` hides the name where it has no room. */
export function Logo({ nameClass }: { nameClass?: string }) {
  return (
    <span className="q-display inline-flex items-center gap-[0.35em] font-semibold whitespace-nowrap">
      <LogoMark />
      <span className={nameClass}>Quant</span>
    </span>
  );
}
