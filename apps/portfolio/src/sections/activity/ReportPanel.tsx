import "@site/admin.css";
import { useEffect } from "react";
import { Icon } from "@/components/Icon";
import { type Bar, BarList, Card, count, FailedCard, Nothing, PagedBars, peakOf, percent, plural, Tile } from "./Cards";
import { daysIn, isRange, type Period } from "./period";
import {
  type AiUsage,
  type Answer,
  type Overview,
  type Pages,
  type Place,
  type Places,
  type Report,
  showReport,
  useReport,
} from "./report";
import { TrafficCard } from "./TrafficCard";

/** The whole tab. Its code and its stylesheet are loaded when a visitor first comes to it. */
export default function ReportPanel({ isOpen }: { isOpen: boolean }) {
  const { report, isLoading } = useReport();
  useEffect(() => {
    if (isOpen) showReport();
  }, [isOpen]);
  return (
    <div
      className="admin-panel"
      id="app-act-overview"
      // The new figures are read out, once all of them are here.
      aria-live="polite"
      aria-busy={isLoading || undefined}
      data-busy={isLoading}
    >
      {report ? <Figures {...report} /> : <Placeholder />}
    </div>
  );
}

const Placeholder = () => (
  <div className="admin-skeleton" aria-hidden="true">
    {Array.from({ length: 6 }, (_, index) => (
      <span key={index} className="admin-skeleton-line" />
    ))}
  </div>
);

const isHere = <T extends object>(answer: Answer<T>): answer is T => typeof answer === "object";

function Figures({ period, overview, pages, places, ai }: Report) {
  const hasOverview = isHere(overview);
  return (
    <>
      <Headline overview={hasOverview ? overview : null} />
      <div className="admin-grid admin-grid--split">
        {hasOverview ? (
          <TrafficCard daily={overview.daily_events} period={period} />
        ) : (
          <FailedCard title="Traffic" icon="chart-line" />
        )}
        {hasOverview ? <DevicesCard devices={overview.devices} /> : <FailedCard title="Devices" icon="laptop" />}
      </div>
      <div className="admin-grid admin-grid--3">
        {hasOverview ? (
          <EventsCard events={overview.event_types} />
        ) : (
          <FailedCard title="Event mix" icon="layer-group" />
        )}
        {isHere(pages) ? <PagesCard {...pages} /> : <FailedCard title="Where visitors go" icon="compass" />}
        <PlacesCard places={places} period={period} />
      </div>
      {isHere(ai) ? <AiCard {...ai} /> : <FailedCard title="AI usage" icon="robot" />}
    </>
  );
}

const sumOf = (rows: readonly { count: number }[]): number => rows.reduce((sum, row) => sum + row.count, 0);

function Headline({ overview }: { overview: Overview | null }) {
  const events = overview && sumOf(overview.event_types);
  const hint = (text: string) => (overview ? text : "Couldn't load");
  return (
    <div className="admin-kpis">
      <Tile
        label="Sessions"
        icon="display"
        value={overview && count(overview.sessions)}
        hint={hint("Browser tabs that opened the site")}
      />
      <Tile
        label="Distinct IPs"
        icon="network-wired"
        value={overview && count(overview.distinct_ips)}
        hint={hint("All sessions, signed in or not")}
      />
      <Tile
        label="Live now"
        icon="circle"
        tone={overview?.active_sessions ? "live" : "quiet"}
        value={overview && count(overview.active_sessions)}
        hint={hint("Sessions still sending a heartbeat")}
      />
      <Tile
        label="Events"
        icon="layer-group"
        value={events === null ? null : count(events)}
        hint={
          events !== null && overview?.sessions
            ? `${(events / overview.sessions).toFixed(1)} per session`
            : hint("Everything the sessions recorded")
        }
      />
    </div>
  );
}

/** By device and not by rank, so that two of them never swap colours. */
const DEVICE_COLORS = new Map([
  ["desktop", "accent"],
  ["mobile", "secondary"],
  ["tablet", "data"],
]);
// `String`, so that one odd value from the API does not take the whole section away.
const colorOf = (device: string): string =>
  `admin-split-seg--${DEVICE_COLORS.get(String(device).toLowerCase()) ?? "muted"}`;

function DevicesCard({ devices }: { devices: Overview["devices"] }) {
  const rows = devices.filter((row) => row.count > 0);
  const total = sumOf(rows);
  const [lead] = rows;
  return (
    <Card title="Devices" icon="laptop" className="admin-card--devices">
      {lead ? (
        <>
          <p className="admin-split-hero">
            <span className="admin-split-hero-value">{percent(lead.count / total)}</span>
            <span className="admin-split-hero-label">of sessions on {lead.device}</span>
          </p>
          <div className="admin-split-key">
            <div className="admin-split" aria-hidden="true">
              {rows.map((row) => (
                <span
                  key={row.device}
                  className={`admin-split-seg ${colorOf(row.device)}`}
                  style={{ flexGrow: row.count }}
                />
              ))}
            </div>
            <ul className="admin-legend">
              {rows.map((row) => (
                <li key={row.device} className="admin-legend-item">
                  <span className={`admin-legend-swatch ${colorOf(row.device)}`} aria-hidden="true" />
                  <span className="admin-legend-label">{row.device}</span>
                  <span className="admin-legend-value">{count(row.count)}</span>
                  <span className="admin-legend-share">{percent(row.count / total)}</span>
                </li>
              ))}
            </ul>
          </div>
        </>
      ) : (
        <Nothing>No sessions in this window.</Nothing>
      )}
    </Card>
  );
}

/** What visitors did, in words. The name in the database stays on hover. */
const EVENT_NAMES = new Map([
  ["page_view", "Page views"],
  ["click", "Clicks"],
  ["scroll_depth", "Scroll milestones"],
  ["terminal_command", "Terminal commands"],
  ["theme_change", "Theme changes"],
  ["copy_email", "Emails copied"],
  ["copy_phone", "Phone numbers copied"],
  ["contact_submission", "Messages sent"],
  ["contact_prompt", "Contact prompts"],
  ["ai_llm_telemetry", "AI replies"],
  ["client_error", "Client errors"],
]);

function EventsCard({ events }: { events: Overview["event_types"] }) {
  const bars = events.map((row) => ({
    label: EVENT_NAMES.get(row.type) ?? row.type,
    title: row.type,
    value: row.count,
  }));
  return (
    <Card title="Event mix" icon="layer-group">
      {bars.length ? <PagedBars bars={bars} noun="events" /> : <Nothing>No events in this window.</Nothing>}
    </Card>
  );
}

function PagesCard({ steps, transitions, total_hits }: Pages) {
  const bars = steps.map(({ path, hits, share }): Bar => {
    const next = transitions.find(({ from }) => from === path);
    return {
      label: path || "—",
      value: hits,
      detail: next ? `${percent(share)} · then ${next.to}` : percent(share),
    };
  });
  return (
    <Card title="Where visitors go" icon="compass" meta={`${count(total_hits)} page events`}>
      {bars.length ? (
        <PagedBars bars={bars} noun="pages" isCode />
      ) : (
        <Nothing>No navigation recorded in this window.</Nothing>
      )}
    </Card>
  );
}

/** By its smallest part that is known. Often that is the region, which is how "Virginia" gets between cities. */
function barOf({ city, region, country, visitors, sessions }: Place): Bar {
  const parts = [city, region, country].flatMap((part) => part || []);
  // "Osaka, Osaka, Japan" is one city.
  const [name = "Unknown", ...rest] = parts.filter((part, index) => part !== parts[index - 1]);
  return {
    label: name,
    title: parts.join(", "),
    value: visitors,
    detail: [rest.join(", "), plural(sessions, "session")].filter(Boolean).join(" · "),
  };
}

const MIN_PLACE_DAYS = 7;

function PlacesCard({ places, period }: { places: Answer<Places>; period: Period }) {
  const card = { title: "Visitors by city", icon: "location-dot" };
  const isShort = daysIn(period) < MIN_PLACE_DAYS;
  if (places === "refused" && (isShort || isRange(period))) {
    return (
      <Card {...card}>
        <Nothing>
          {isShort
            ? `City counts are shown for windows of ${MIN_PLACE_DAYS} days or more.`
            : "City counts are shown for the preset windows, not a custom range."}
        </Nothing>
      </Card>
    );
  }
  if (!isHere(places)) return <FailedCard {...card} />;

  const { locations, total_visitors: total, located_visitors: located, window_days: days } = places;
  const missing = total - located;
  const meta = [total > 0 && `${count(located)} of ${count(total)} located`];
  // The server counts whole weeks only, so this can be another period than in the other cards.
  if (!isRange(period) && days !== period) meta.push(`last ${count(days)} days`);
  return (
    <Card {...card} meta={meta.filter(Boolean).join(" · ")}>
      {locations.length ? (
        <PagedBars bars={locations.map(barOf)} noun="places">
          {missing > 0 && (
            <p className="admin-note">
              <Icon name="circle-info" />
              <span>
                Approximate, from IP address. {count(missing)} {missing === 1 ? "visitor has" : "visitors have"} no
                stored location yet.
              </span>
            </p>
          )}
        </PagedBars>
      ) : (
        <Nothing>
          {total ? "None of this window's visitors has a stored location yet." : "No visitors in this window."}
        </Nothing>
      )}
    </Card>
  );
}

/** "us.anthropic.claude-haiku-4-5-20251001-v1:0" is "claude-haiku-4-5-20251001". */
const modelName = (id: string | null): string =>
  (id || "unknown")
    .replace(/^(us|eu|apac|global)\./, "")
    .replace(/^anthropic\./, "")
    .replace(/-v\d+(:\d+)?$/, "");

function AiCard({ turns, mean_latency_ms: latency, input_tokens, output_tokens, by_model }: AiUsage) {
  const bars = by_model.map((row) => ({
    label: modelName(row.model_id),
    title: row.model_id ?? undefined,
    value: row.turns,
    detail: `${count(row.input_tokens)} in · ${count(row.output_tokens)} out`,
  }));
  return (
    <Card title="AI usage" icon="robot" meta="Amazon Bedrock">
      <div className="admin-ai">
        <div className="admin-stats">
          <Tile label="Turns" value={count(turns)} />
          <Tile label="Mean latency" value={latency === null ? null : `${count(Math.round(latency))} ms`} />
          <Tile label="Input tokens" value={count(input_tokens)} />
          <Tile label="Output tokens" value={count(output_tokens)} />
        </div>
        {bars.length > 0 && (
          <div className="admin-ai-models">
            <h3 className="admin-subhead">By model</h3>
            <BarList bars={bars} peak={peakOf(bars)} isCode />
          </div>
        )}
      </div>
    </Card>
  );
}
