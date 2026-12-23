import { clsx } from "clsx";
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
  failed: "text-bad dark:text-ink",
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

export function Status({ status }: { status: string }) {
  return (
    <span className="flex items-center gap-2.5">
      <Trail status={status} />
      <span className={clsx("text-sm font-semibold", WORDS[turnOf(status)])}>{statusLabel(status)}</span>
    </span>
  );
}
