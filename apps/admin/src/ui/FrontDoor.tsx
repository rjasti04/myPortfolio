import type { ReactNode } from "react";
import { Brand } from "./Brand";

const bar = "flex-1 rounded-t-lg";

/** One card, two halves: what the page is for, as three bars that grow, and what to do next. */
export function FrontDoor({ corner, foot, children }: { corner: ReactNode; foot?: ReactNode; children: ReactNode }) {
  return (
    <main id="content" className="grid min-h-dvh items-start justify-items-center p-4 sm:p-10 md:items-center">
      <div className="card grid w-full max-w-[72.5rem] overflow-hidden min-[54rem]:min-h-[42.5rem] min-[54rem]:grid-cols-[1.25fr_1fr]">
        {/* Dark in both themes. The last bar is the busiest, so it is the orange one. */}
        <div
          data-theme="dark"
          className="relative min-h-53 bg-canvas px-5 py-4 text-fg min-[54rem]:px-9 min-[54rem]:py-8"
        >
          <Brand />
          <p className="mt-5 max-w-48 text-2xl font-semibold tracking-tight min-[54rem]:max-w-80 min-[54rem]:text-4xl">
            What happened on rjasti.com.
          </p>
          <div
            aria-hidden
            className="absolute right-5 bottom-0 flex h-[78%] w-[36%] items-end gap-3.5 min-[54rem]:inset-x-9 min-[54rem]:h-[72%] min-[54rem]:w-auto min-[54rem]:gap-8"
          >
            <span className={`${bar} h-[38%] bg-sunken`} />
            <span className={`${bar} h-[62%] bg-series-4/60`} />
            <span className={`${bar} h-full bg-accent`} />
          </div>
        </div>
        <div className="flex min-w-0 flex-col px-5 pt-2 pb-4 min-[54rem]:px-11 min-[54rem]:py-5">
          <div className="-mr-2 flex justify-end">{corner}</div>
          <div className="flex flex-1 flex-col justify-center pb-3">{children}</div>
          {foot}
        </div>
      </div>
    </main>
  );
}
