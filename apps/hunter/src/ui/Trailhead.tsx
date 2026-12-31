import type { ReactNode } from "react";
import { Mark } from "./Mark";

const post = "w-6 rounded-t bg-post";

/** The sign where the trail begins: Hunter's name on its board, and below it what to do next. */
export function Trailhead({ corner, children }: { corner: ReactNode; children: ReactNode }) {
  return (
    <div className="trailhead flex min-h-dvh flex-col">
      <header className="flex items-center justify-between px-4 py-2 sm:px-6">
        <a
          href="/"
          className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4 hover:no-underline"
        >
          Back to rjasti.com
        </a>
        {corner}
      </header>
      <main className="flex flex-1 flex-col px-4 pt-6">
        <div className="relative mx-auto flex w-full max-w-[31.25rem] flex-1 flex-col gap-3 pb-16">
          <div aria-hidden className="absolute inset-x-6 -top-4 bottom-0 flex justify-between sm:inset-x-11">
            <span className={post} />
            <span className={post} />
          </div>
          <div className="relative rounded-xl bg-board p-1.5 text-center text-on-rail shadow-float">
            <div className="rounded-md border-2 border-on-rail px-4 py-4 sm:py-5">
              <Mark className="text-[clamp(3.25rem,15vw,5.25rem)] leading-none" />
              <p className="mt-2.5 font-sign text-lg font-semibold text-balance">Every application, on one trail</p>
            </div>
          </div>
          <div className="relative rounded-xl bg-panel px-5 pt-6 pb-4 shadow-float sm:px-8 sm:pt-7">{children}</div>
        </div>
      </main>
    </div>
  );
}
