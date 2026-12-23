import type { JobEvent } from "@/api/types";
import { describeEvent } from "@/domain/detail";
import { blockReasonLabel } from "@/domain/labels";
import { momentOf } from "@/lib/dates";

/** All that happened to the job, the latest first. */
export function History({ events }: { events: JobEvent[] }) {
  if (!events.length) return null;
  return (
    <details className="rounded-lg bg-panel">
      <summary className="rounded-lg px-4 py-3 font-sign text-lg font-bold sm:px-5">
        History <span className="ml-1 font-medium text-faint">{events.length}</span>
      </summary>
      <ol className="border-t border-line px-4 py-2 sm:px-5">
        {events.toReversed().map((event) => {
          const { what, by } = describeEvent(event);
          return (
            <li key={event.id} className="grid gap-x-5 py-1.5 text-sm sm:grid-cols-[11rem_minmax(0,1fr)]">
              <time dateTime={event.created_at ?? undefined} className="text-soft">
                {momentOf(event.created_at)}
              </time>
              <span className="[overflow-wrap:anywhere]">
                {what} <span className="text-soft">{by}</span>
                {event.reason_code && <span className="text-soft"> ({blockReasonLabel(event.reason_code)})</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </details>
  );
}
