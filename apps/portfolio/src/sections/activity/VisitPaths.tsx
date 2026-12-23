import { pathOf } from "./filter";
import { type Funnel, useLog } from "./log";

interface VisitPathsProps {
  selected: string | null;
  onSelect: (path: string | null) => void;
}

/** The sections of this visit, the busiest first. Each one filters the log. */
export function VisitPaths({ selected, onSelect }: VisitPathsProps) {
  const { funnel, funnelFailed } = useLog();
  return (
    <div className="act-card act-paths">
      <h2 className="act-card-title">Where you went</h2>
      <div className="act-paths-list" id="activity-funnel">
        {funnel?.steps.length ? (
          rowsOf(funnel).map(({ path, hits, title, share, width }) => (
            <button
              key={path}
              type="button"
              className="act-path"
              aria-pressed={selected === path}
              title={title}
              onClick={() => onSelect(selected === path ? null : path)}
            >
              <span className="act-path-fill" style={{ width: `${width}%` }} />
              <span className="act-path-name">{path}</span>
              <span className="act-path-hits">{hits}</span>
              <span className="act-path-share">{share}%</span>
            </button>
          ))
        ) : funnelFailed ? (
          <p className="act-paths-empty" data-state="error">
            Couldn't load where you went.{" "}
            <span>Select Refresh to try again. Your events are still being recorded.</span>
          </p>
        ) : (
          funnel && <p className="act-paths-empty">No navigation recorded yet.</p>
        )}
      </div>
    </div>
  );
}

function rowsOf({ steps, transitions }: Funnel) {
  const peak = Math.max(1, ...steps.map(({ hits }) => hits));
  const total = steps.reduce((sum, { hits }) => sum + hits, 0) || 1;
  return steps.map(({ path, hits, share = hits / total }) => {
    const next = transitions.find(({ from }) => from === path)?.to;
    return {
      path: pathOf(path),
      hits,
      title: `${pathOf(path)} - ${hits} of ${total} events.${next ? ` Most often followed by ${next}.` : ""}`,
      share: Math.round(share * 100),
      width: Math.round((hits / peak) * 100),
    };
  });
}
