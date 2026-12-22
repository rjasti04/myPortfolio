import { STATS } from "@/content/stats";

export function Stats() {
  return (
    <div className="stats-grid">
      {STATS.map(({ value, suffix, label }) => (
        <div key={label} className="stat-card glass-light reveal">
          <div className="stat-number" data-target={value} data-suffix={suffix}>
            {value + suffix}
          </div>
          <div className="stat-label">{label}</div>
        </div>
      ))}
    </div>
  );
}
