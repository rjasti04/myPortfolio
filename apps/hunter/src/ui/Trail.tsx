import { clsx } from "clsx";
import type { Stage } from "@/domain/detail";
import { TRAIL, trailStep, type Turn, turnOf } from "@/domain/jobs";
import { statusLabel } from "@/domain/labels";

const HERE: Record<Turn, string> = {
  you: "bg-blaze",
  hunter: "bg-brand",
  employer: "bg-lake",
  offer: "bg-brand",
  closed: "bg-edge",
  failed: "bg-bad",
};

const WORDS: Record<Turn, string> = {
  you: "text-blaze-text",
  hunter: "text-ink",
  employer: "text-lake-text",
  offer: "text-brand-text",
  closed: "text-faint",
  failed: "text-bad-text",
};

/**
 * Six blazes: added, prepared, applied, reply, interview, offer. The tall one is where
 * the job stands, in the colour of whose move it is. The status next to it says the same.
 */
export function Trail({ status }: { status: string }) {
  const step = trailStep(status);
  const turn = turnOf(status);
  return (
    <span aria-hidden className="inline-flex h-5 shrink-0 items-center gap-[3px]">
      {TRAIL.map((name, at) => (
        <span
          key={name}
          className={clsx(
            "w-[5px] rounded-[1px]",
            at === step ? "h-5" : "h-3",
            at === step ? HERE[turn] : at < step ? "bg-edge" : "bg-line",
          )}
        />
      ))}
    </span>
  );
}

export const StatusName = ({ status }: { status: string }) => (
  <span className={clsx("text-sm font-semibold", WORDS[turnOf(status)])}>{statusLabel(status)}</span>
);

export function Status({ status }: { status: string }) {
  return (
    <span className="flex items-center gap-2.5">
      <Trail status={status} />
      <StatusName status={status} />
    </span>
  );
}

/** The trail of one job, with the name of each blaze and the day it was passed. */
export function TrailMap({ status, stages }: { status: string; stages: Stage[] }) {
  return (
    <ol aria-label="How far it is" className="grid grid-cols-3 gap-x-2 gap-y-3 sm:grid-cols-6">
      {stages.map(({ name, day, is }) => (
        <li key={name} aria-current={is === "here" ? "step" : undefined} className="flex min-w-0 gap-2">
          <span
            aria-hidden
            className={clsx(
              "w-[5px] shrink-0 rounded-[1px]",
              is === "here" ? HERE[turnOf(status)] : is === "done" ? "bg-edge" : "bg-line",
            )}
          />
          <span className="min-h-9 min-w-0 text-xs">
            <span className={clsx("block text-sm", is === "ahead" ? "text-faint" : "font-semibold")}>
              {name}
              {is === "ahead" && <span className="sr-only">, not yet</span>}
            </span>
            {day && <span className="text-soft">{day}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}
