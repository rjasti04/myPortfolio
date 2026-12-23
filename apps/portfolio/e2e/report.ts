export const MINUTE = 60_000;
export const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const day = (daysAgo: number) => ago(daysAgo * 24 * 60 * MINUTE).slice(0, 10);

export const names = [
  "Page views",
  "Clicks",
  "Terminal commands",
  "Theme changes",
  "Emails copied",
  "Phone numbers copied",
];
const types = ["page_view", "click", "terminal_command", "theme_change", "copy_email", "copy_phone"];
/** The API's answers for the App activity report, by the last part of their address. */
export const REPORT: Record<string, unknown> = {
  overview: {
    sessions: 1200,
    distinct_ips: 900,
    active_sessions: 3,
    devices: [
      { device: "desktop", count: 800 },
      { device: "mobile", count: 380 },
      { device: "tablet", count: 20 },
    ],
    event_types: types.map((type, index) => ({ type, count: 600 - index * 90 })),
    daily_events: Array.from({ length: 30 }, (_, index) => ({ day: day(index), count: 20 + ((index * 37) % 90) })),
  },
  funnel: {
    total_hits: 2100,
    steps: [{ path: "/#resume", hits: 900, share: 0.43 }],
    transitions: [{ from: "/#resume", to: "/#contact", weight: 60 }],
  },
  locations: {
    window_days: 28,
    total_visitors: 900,
    located_visitors: 610,
    locations: [{ city: "Charlotte", region: "North Carolina", country: "United States", visitors: 40, sessions: 61 }],
  },
  llm: {
    turns: 20,
    input_tokens: 5000,
    output_tokens: 1800,
    mean_latency_ms: 812.4,
    by_model: [{ model_id: "anthropic.test-model-v1:0", turns: 20, input_tokens: 5000, output_tokens: 1800 }],
  },
};
