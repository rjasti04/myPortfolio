/**
 * What visual-parity.mjs takes pictures of: every section as it is with the backend
 * down, and the two that look different once they have something to show.
 */
export const NOW = Date.UTC(2026, 10, 18, 15, 30);

const MINUTE = 60_000;
const at = (ago) => new Date(NOW - ago).toISOString();
const event = (event_id, ago, event_type, page_path, event_data) => ({
  event_id,
  event_type,
  page_path,
  event_data,
  created_at: at(ago),
});
const VISIT = [
  event(9, 5_000, "copy_email", "/#contact", { success: true }),
  event(8, 9_000, "click", "/#contact", { tag: "BUTTON", text: "Copy" }),
  event(7, 2 * MINUTE, "terminal_command", "/#about", { command: "skills" }),
  event(6, 4 * MINUTE, "click", "/#apps", { tag: "A" }),
  event(5, 4.5 * MINUTE, "click", "/#apps", { tag: "A" }),
  event(4, 11 * MINUTE, "scroll_depth", "/#resume", { percent: 75 }),
  event(3, 20 * MINUTE, "theme_change", "/", { theme: "dark" }),
  event(2, 38 * MINUTE, "page_view", "/#resume", {}),
  event(1, 50 * MINUTE, "page_view", "/", {}),
];
const TYPES = ["page_view", "click", "terminal_command", "theme_change", "copy_email", "copy_phone"];

/** The API's answers, by the end of their address. */
const ANSWERS = {
  "/events/summary": { total_events: 9, distinct_paths: 5, first_event_at: at(50 * MINUTE) },
  "/events/funnel": {
    total_hits: 9,
    steps: [
      { path: "/", hits: 4, share: 0.44 },
      { path: "/#apps", hits: 3, share: 0.33 },
      { path: "/#contact", hits: 2, share: 0.22 },
    ],
    transitions: [{ from: "/", to: "/#apps", weight: 2 }],
  },
  "/events": VISIT,
  "/analytics/app/overview": {
    sessions: 1200,
    distinct_ips: 900,
    active_sessions: 3,
    devices: [
      { device: "desktop", count: 800 },
      { device: "mobile", count: 380 },
      { device: "tablet", count: 20 },
    ],
    event_types: TYPES.map((type, index) => ({ type, count: 600 - index * 90 })),
    daily_events: Array.from({ length: 28 }, (_, index) => ({
      day: at(index * 24 * 60 * MINUTE).slice(0, 10),
      count: 20 + ((index * 37) % 90),
    })),
  },
  "/analytics/app/funnel": {
    total_hits: 2100,
    steps: [
      { path: "/#resume", hits: 900, share: 0.43 },
      { path: "/#apps", hits: 700, share: 0.33 },
    ],
    transitions: [{ from: "/#resume", to: "/#contact", weight: 60 }],
  },
  "/analytics/app/locations": {
    window_days: 28,
    total_visitors: 900,
    located_visitors: 610,
    locations: [
      { city: "Charlotte", region: "North Carolina", country: "United States", visitors: 40, sessions: 61 },
      { city: "Berlin", region: null, country: "Germany", visitors: 12, sessions: 15 },
    ],
  },
  "/analytics/app/llm": {
    turns: 20,
    input_tokens: 5000,
    output_tokens: 1800,
    mean_latency_ms: 812.4,
    by_model: [{ model_id: "example.model-v1:0", turns: 20, input_tokens: 5000, output_tokens: 1800 }],
  },
};
const REPLY = `**Yes.** Three examples:

1. A warehouse on *Redshift*
2. An API on \`FastAPI\`

| Tool | Years |
| --- | --- |
| SQL | 8 |

\`\`\`python
def total(rows):
    return sum(row["hits"] for row in rows)  # one pass
\`\`\`

> Ask about [the résumé](/#resume).`;
const CHATS = [
  {
    id: "a",
    title: "Data work",
    updatedAt: NOW - MINUTE,
    messages: [
      { text: "Did they build data platforms?", sender: "user" },
      { text: REPLY, sender: "bot" },
    ],
  },
  {
    id: "b",
    title: "Contact details",
    updatedAt: NOW - 60 * MINUTE,
    messages: [
      { text: "How do I get in touch?", sender: "user" },
      { text: "By email.", sender: "bot" },
    ],
  },
];

const session = { rj_session_id: "00000000-0000-4000-8000-000000000009", rj_session_token: "t" };

/** `ready` is on the page once the view shows its data. */
export const VIEWS = [
  ...["home", "about", "resume", "hobbies", "apps", "activity", "ai", "contact"].map((name) => ({
    name,
    section: name,
  })),
  { name: "report", section: "activity", answers: ANSWERS, session, ready: ".admin-trend-col" },
  {
    name: "visit",
    section: "activity",
    answers: ANSWERS,
    session,
    press: "#act-tab-session",
    ready: "#act-stream .act-ev-text",
  },
  {
    name: "chat",
    section: "ai",
    local: { rj_chat_sessions: JSON.stringify(CHATS), rj_chat_active_session: "a" },
    ready: "#ai pre code",
  },
];
