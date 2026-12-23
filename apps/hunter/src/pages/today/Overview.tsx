import { Link } from "react-router-dom";
import { useJobsView } from "@/app/jobs-view";
import { type Filters, NO_FILTERS } from "@/domain/filters";
import { columnsOf, totalsOf } from "@/domain/jobs";

/** Where all the jobs are. Each figure leads to the jobs behind it. */
export function Overview({ counts }: { counts: Record<string, number> }) {
  const { change } = useJobsView();
  const totals = totalsOf(counts);
  if (!totals.all) return null;

  const show = (filters: Partial<Filters>) => () => change({ filters: { ...NO_FILTERS, ...filters } });
  const groups: [string, number, Partial<Filters>][] = [
    ["need you", totals.needUser, { attention: true }],
    ["in progress", totals.inProgress, { status: "group:progress" }],
    ["with employers", totals.withEmployer, { status: "group:employer" }],
  ];

  return (
    <section aria-label="Where your jobs are" className="rounded-lg bg-panel px-4 py-4 sm:px-5">
      <ul className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        {groups.map(([text, count, filters]) => (
          <li key={text}>
            <Link
              to="/jobs"
              onClick={show(filters)}
              className="group inline-flex min-h-6 items-baseline gap-1.5 rounded"
            >
              <span className="font-sign text-lg font-bold">{count}</span>{" "}
              <span className="text-soft underline-offset-4 group-hover:underline">{text}</span>
            </Link>
          </li>
        ))}
      </ul>
      <ol className="mt-3 grid grid-cols-4 gap-1 sm:grid-cols-8">
        {columnsOf([], counts).map(({ id, title, count }) => (
          <li key={id}>
            <Link
              to="/jobs"
              // Skipped jobs are among the closed ones, and hidden until asked for.
              onClick={show({ status: `stage:${id}`, skipped: id === "closed" })}
              className="block h-full rounded-md bg-inset px-2 pt-1.5 pb-2 hover:bg-brand-tint"
            >
              <span className={`block font-sign text-xl font-bold ${count ? "" : "text-faint"}`}>{count}</span>{" "}
              <span className="block text-xs leading-tight text-soft">{title}</span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
