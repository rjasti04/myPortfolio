/**
 * Searches, as the old page worded and decided them (ported from `frontend/js/hunter/hunter-searches.js`):
 * a search's criteria in words, the form's fields and limits, the boards it lists, the
 * changed-fields patch and each search's polling status. No React: the page draws what these
 * say. The limits are the server's (`SearchIn`, `SearchCriteria` and `SearchBoard` in
 * `server/schemas/hunter.py`), as the old page's inputs carried them.
 */
import type {
  DiscoveryStatus,
  KnownBoard,
  NewSearch,
  Search,
  SearchBoard,
  SearchChange,
  SearchCriteria,
  SearchDiscovery,
  SearchScope,
} from "@/api/types";
import { dayOf, shortMomentOf } from "@/lib/dates";
import {
  BOARD_ORIGINS,
  DISCOVERY_ERRORS,
  label,
  type Tone,
  vendorLabel,
  WORKPLACE_TYPES,
  workplaceLabel,
} from "./labels";
import type { Rule } from "./profile";

export const NOTE =
  "Searches describe the jobs you want. Hunter checks the boards of the companies it watches, or only the boards a search lists, and scores every job you add.";

/** `SearchCriteria.scope`, in words. */
export const SCOPES: Record<SearchScope, string> = {
  listed: "Only the boards listed below",
  known: "Companies Hunter watches (recommended)",
  all: "Companies Hunter watches and the board directory",
};

/** The scope a stored search runs with: the server reads a missing one as `listed` when the search lists boards, else `known`. */
export function scopeOf(criteria: Partial<SearchCriteria> | null | undefined): SearchScope {
  const scope = criteria?.scope;
  if (scope && Object.hasOwn(SCOPES, scope)) return scope;
  return criteria?.boards?.length ? "listed" : "known";
}

/** "120,000 USD" as the reader's locale writes it ("$120,000"). */
export function formatSalary(amount: number, currency: string | null | undefined): string {
  if (currency) {
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
    } catch {
      // An unknown currency code: the plain number follows.
    }
  }
  return `${Number(amount).toLocaleString()}${currency ? ` ${currency}` : ""}`;
}

const joinOr = (items: string[]): string => items.join(" or ");

/** A search's criteria in words, one clause per criterion. */
export function describeCriteria(criteria: Partial<SearchCriteria> = {}): string {
  const parts: string[] = [];
  if (criteria.roles?.length) parts.push(`Roles: ${criteria.roles.join(", ")}`);
  if (criteria.keywords?.length) parts.push(`Keywords: ${criteria.keywords.join(", ")}`);
  if (criteria.locations?.length) parts.push(`In ${joinOr(criteria.locations)}`);
  if (criteria.workplace_types?.length)
    parts.push(joinOr(criteria.workplace_types.map((type) => workplaceLabel(type))));
  if (criteria.min_salary) parts.push(`From ${formatSalary(criteria.min_salary, criteria.salary_currency)}`);
  if (criteria.require_salary) parts.push("Pay range shown");
  if (criteria.require_sponsor) parts.push("H-1B sponsors only");
  if (criteria.use_search_api) parts.push("Also on job sites");
  if (criteria.exclude_keywords?.length) parts.push(`Excluding ${criteria.exclude_keywords.join(", ")}`);
  return parts.join(" · ") || "Any job";
}

/** Only Lever's list API has a regional host. */
export const isRegional = (ats: string): boolean => ats === "lever";

/**
 * The criteria a form edits, in one fixed shape, so that two can be compared. Keys the form
 * does not edit (employment types, seniority) pass through.
 */
export function normalCriteria(criteria: Partial<SearchCriteria> | null | undefined = {}): SearchCriteria {
  const given = criteria ?? {};
  return {
    ...given,
    roles: given.roles || [],
    keywords: given.keywords || [],
    exclude_keywords: given.exclude_keywords || [],
    locations: given.locations || [],
    workplace_types: Object.keys(WORKPLACE_TYPES).filter((type) => (given.workplace_types || []).includes(type)),
    employment_types: given.employment_types || [],
    seniority: given.seniority || [],
    min_salary: given.min_salary ?? null,
    salary_currency: given.salary_currency || null,
    boards: (given.boards || []).map((board) => ({
      ats: board.ats,
      token: board.token,
      region: board.region || "global",
    })),
    scope: scopeOf(given),
    hide_ghost: given.hide_ghost ?? true,
    require_salary: given.require_salary ?? false,
    require_sponsor: given.require_sponsor ?? false,
    use_search_api: given.use_search_api ?? false,
  };
}

/** The same criteria, once both are in the form's shape. The server's defaults are no change. */
export function sameCriteria(
  a: Partial<SearchCriteria> | null | undefined,
  b: Partial<SearchCriteria> | null | undefined,
): boolean {
  const left = normalCriteria(a) as unknown as Record<string, unknown>;
  const right = normalCriteria(b) as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => JSON.stringify(left[key] ?? null) === JSON.stringify(right[key] ?? null));
}

/** A comma- or line-separated list, trimmed, with no empty part. */
export const splitList = (text: string): string[] =>
  String(text || "")
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean);

// --- the form's fields and their limits -------------------------------------------------

/** The token rule `SearchBoard.token` keeps (`BOARD_TOKEN_PATTERN`). */
export const BOARD_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
/** `MAX_SEARCH_BOARDS`. */
export const MAX_BOARDS = 50;

/** What each field may hold, checked while it is typed, as the old page's inputs were. */
export const SEARCH_RULES = {
  name: { isRequired: true, maxLength: 80 },
  min_salary: { type: "number", min: 0, max: 10_000_000, step: 1000 },
  salary_currency: { maxLength: 3 },
  max_new_per_day: { type: "number", min: 1, max: 50, step: 1 },
  board_token: { maxLength: 100 },
  board_url: { type: "url", isRequired: true, maxLength: 2048 },
} satisfies Record<string, Rule>;

/** The comma lists, in the form's order. */
export const LIST_FIELDS = [
  { key: "roles", label: "Roles", hint: "Separate with commas.", placeholder: "Data engineer, Analytics engineer" },
  { key: "keywords", label: "Keywords", hint: "Separate with commas.", placeholder: "Spark, Kafka" },
  { key: "exclude_keywords", label: "Exclude keywords", hint: "Jobs that mention these score lower." },
  { key: "locations", label: "Locations", placeholder: "London, Remote EU" },
] as const satisfies readonly { key: string; label: string; hint?: string; placeholder?: string }[];

export const HINTS = {
  min_salary: "Jobs whose pay range tops out below this are left off your board.",
  salary_currency: "Three letters, such as USD.",
  max_new_per_day: "At most 50 new jobs saved per day from this search. Leave blank for no limit.",
  scope: "Companies Hunter watches are listed on this tab, below your searches. Mute one there to stop checking it.",
} as const;

export const LABELS = {
  name: "Name",
  min_salary: "Minimum salary",
  salary_currency: "Currency",
  max_new_per_day: "Jobs per day",
  workplace: "Workplace",
  filters: "Filters",
  scope: "Where to look",
  advanced: "Advanced: specific boards",
  status: "Status",
  paused: "Paused (not used to score jobs)",
  auto_queue: "Auto-queue matches found on job boards",
  newSearch: "New search",
  create: "Save search",
  save: "Save changes",
} as const;

export const CURRENCY_PLACEHOLDER = "USD";

/** The three filters, with what each leaves off the board. */
export const FILTERS = [
  {
    key: "hide_ghost",
    label: "Hide jobs that look like they are not really open",
    help: "Postings that stay up for months or are reposted again and again are left off your board.",
  },
  {
    key: "require_salary",
    label: "Only jobs that show a pay range",
    help: "Postings with no salary are left off your board, even when you set no minimum.",
  },
  {
    key: "require_sponsor",
    label: "Only employers with an H-1B sponsorship record",
    help:
      "Jobs at employers with no H-1B approval or certified LCA in the public USCIS and DOL data are left off your board. " +
      "The data can be incomplete, and a link you add yourself is always kept.",
  },
] as const;

/** With no sponsor data loaded the server ignores the H-1B filter. */
export const SPONSOR_EMPTY = "No sponsor data is loaded on this server yet, so this filter does nothing for now.";
export const sponsorDataMissing = (status: { data_loaded: boolean } | null | undefined): boolean =>
  status?.data_loaded === false;

/** The paid job search's switch. */
export const SEARCH_API = {
  legend: "Job search",
  label: "Also look for this search on job sites once a day",
  help: "Hunter asks a paid job search for your roles in your first location. A LinkedIn job it finds is looked for on the employer's own site.",
  off: "The job search is switched off on this server, so this does nothing for now.",
} as const;

/**
 * Whether the form has the job search's switch: while the server has it on, or the search
 * already uses it. Null `searchApi`, as from a status that failed, is off.
 */
export const offersSearchApi = (
  searchApi: DiscoveryStatus["search_api"] | undefined,
  criteria: Partial<SearchCriteria> | null | undefined,
): boolean => Boolean(searchApi?.enabled || criteria?.use_search_api);

/** The boards editor's words. */
export const BOARDS = {
  legend: "Job boards",
  hint: "Public boards on Greenhouse, Lever or Ashby. The token is the company's name in the board's address, such as acme in boards.greenhouse.io/acme.",
  add: "Add a job board",
  limit: `At most ${MAX_BOARDS} boards.`,
  type: "Board type",
  token: "Token",
  tokenHint: "Letters, digits, - and _.",
  region: "Region",
  remove: "Remove",
} as const;

export const boardLegend = (index: number): string => `Board ${index + 1}`;
export const removeBoardLabel = (index: number): string => `Remove board ${index + 1}`;

export const NAME_MISSING = "Give the search a name.";
export const TOKEN_MISSING = "Enter the board's token, or remove the row.";
export const TOKEN_BAD =
  "A token uses only letters, digits, - and _, starts with a letter or digit, and is at most 100 characters: copy it from the board's address.";

/** What is wrong with one board's token, or null. */
export function tokenProblem(token: string): string | null {
  const value = token.trim();
  if (!value) return TOKEN_MISSING;
  if (!BOARD_TOKEN.test(value)) return TOKEN_BAD;
  return null;
}

/** One row of the boards editor, as typed. */
export interface BoardRow {
  ats: string;
  token: string;
  region: string;
}

/** A new row: Greenhouse, global. */
export const boardRow = (board: Partial<SearchBoard> = {}): BoardRow => ({
  ats: board.ats || "greenhouse",
  token: board.token || "",
  region: board.region || "global",
});

/** The boards to send, or the first row that is wrong and why ("Board 2: …"). */
export function readBoards(rows: BoardRow[]): { boards: SearchBoard[] } | { index: number; problem: string } {
  const boards: SearchBoard[] = [];
  for (const [index, row] of rows.entries()) {
    const problem = tokenProblem(row.token);
    if (problem) return { index, problem: `${boardLegend(index)}: ${problem}` };
    boards.push({ ats: row.ats, token: row.token.trim(), region: isRegional(row.ats) ? row.region : "global" });
  }
  return { boards };
}

// --- the form, from a search and back ----------------------------------------------------

/** What the form holds, as typed. Numbers stay text until the form is read. */
export interface SearchDraft {
  name: string;
  roles: string;
  keywords: string;
  exclude_keywords: string;
  locations: string;
  min_salary: string;
  salary_currency: string;
  max_new_per_day: string;
  workplace_types: string[];
  scope: SearchScope;
  boards: BoardRow[];
  hide_ghost: boolean;
  require_salary: boolean;
  require_sponsor: boolean;
  /** Kept as stored when the form has no switch for it. */
  use_search_api: boolean;
  /** Only an edit has these two. */
  paused: boolean;
  auto_queue: boolean;
}

/** The form for a new search, or filled in from `search`. */
export function draftOf(search: Search | null = null): SearchDraft {
  const criteria = normalCriteria(search?.criteria);
  return {
    name: search?.name ?? "",
    roles: criteria.roles.join(", "),
    keywords: criteria.keywords.join(", "),
    exclude_keywords: criteria.exclude_keywords.join(", "),
    locations: criteria.locations.join(", "),
    min_salary: criteria.min_salary === null ? "" : String(criteria.min_salary),
    salary_currency: criteria.salary_currency ?? "",
    max_new_per_day: (search?.max_new_per_day ?? null) === null ? "" : String(search?.max_new_per_day),
    workplace_types: criteria.workplace_types,
    scope: criteria.scope,
    boards: criteria.boards.map(boardRow),
    hide_ghost: criteria.hide_ghost,
    require_salary: criteria.require_salary,
    require_sponsor: criteria.require_sponsor,
    use_search_api: criteria.use_search_api,
    paused: Boolean(search?.paused_at),
    auto_queue: Boolean(search?.auto_queue),
  };
}

/** "Advanced: specific boards" starts open only for a search that lists some. */
export const opensAdvanced = (search: Search | null): boolean => (search?.criteria?.boards?.length ?? 0) > 0;

export interface ReadSearch {
  name: string;
  criteria: SearchCriteria;
  max_new_per_day: number | null;
  paused: boolean;
  auto_queue: boolean;
}

export type DraftProblem = { field: "name"; text: string } | { field: "board"; index: number; text: string };

/**
 * The search a form says, or the first thing wrong with it. The field rules (`SEARCH_RULES`)
 * are checked first, beside each field. Keys the form does not edit come from `stored`.
 */
export function readDraft(
  draft: SearchDraft,
  stored: Partial<SearchCriteria> | null = null,
): { problem: DraftProblem } | { problem: null; search: ReadSearch } {
  const name = draft.name.trim();
  if (!name) return { problem: { field: "name", text: NAME_MISSING } };
  const read = readBoards(draft.boards);
  if ("problem" in read) return { problem: { field: "board", index: read.index, text: read.problem } };
  const currency = draft.salary_currency.trim();
  const perDay = draft.max_new_per_day.trim();
  return {
    problem: null,
    search: {
      name,
      criteria: {
        ...normalCriteria(stored),
        roles: splitList(draft.roles),
        keywords: splitList(draft.keywords),
        exclude_keywords: splitList(draft.exclude_keywords),
        locations: splitList(draft.locations),
        workplace_types: Object.keys(WORKPLACE_TYPES).filter((type) => draft.workplace_types.includes(type)),
        min_salary: draft.min_salary === "" ? null : Number(draft.min_salary),
        salary_currency: currency ? currency.toUpperCase() : null,
        boards: read.boards,
        scope: draft.scope,
        hide_ghost: draft.hide_ghost,
        require_salary: draft.require_salary,
        require_sponsor: draft.require_sponsor,
        use_search_api: draft.use_search_api,
      },
      max_new_per_day: perDay === "" ? null : Number(perDay),
      paused: draft.paused,
      auto_queue: draft.auto_queue,
    },
  };
}

/** `POST /searches`: no key whose value is null, and no limit unless one was set. */
export function newSearchBody({ name, criteria, max_new_per_day }: ReadSearch): NewSearch {
  const body: NewSearch = {
    name,
    criteria: Object.fromEntries(Object.entries(criteria).filter(([, value]) => value !== null)),
  };
  if (max_new_per_day !== null) body.max_new_per_day = max_new_per_day;
  return body;
}

/** `PATCH /searches/{id}`: only what changed, or null when nothing did. */
export function searchChange(search: Search, read: ReadSearch): SearchChange | null {
  const change: SearchChange = {};
  if (read.name !== search.name) change.name = read.name;
  if (!sameCriteria(read.criteria, search.criteria)) change.criteria = read.criteria;
  if (read.max_new_per_day !== (search.max_new_per_day ?? null)) change.max_new_per_day = read.max_new_per_day;
  if (read.auto_queue !== Boolean(search.auto_queue)) change.auto_queue = read.auto_queue;
  if (read.paused !== Boolean(search.paused_at)) change.paused = read.paused;
  return Object.keys(change).length ? change : null;
}

export const NOTHING_CHANGED = "Nothing changed.";

// --- a saved search in the list ------------------------------------------------------------

export const SEARCHES_TITLE = "Saved searches";
export const NO_SEARCHES = "No saved searches yet.";
export const ADD_SEARCH = "Add a search";

export const stateOf = (search: Pick<Search, "paused_at">): { text: string; tone: Tone } =>
  search.paused_at ? { text: "Paused", tone: "warn" } : { text: "Active", tone: "ok" };

export const AUTO_QUEUE = "Auto-queue";

/** "Last matched 3 Dec 2026", or "Not matched yet". */
export const lastMatched = (search: Pick<Search, "last_matched_at">): string =>
  search.last_matched_at ? `Last matched ${dayOf(search.last_matched_at) ?? "—"}` : "Not matched yet";

/** The boards a search lists: the status's count, or the search's own when there is no status. */
export const boardCount = (search: Pick<Search, "criteria">, status: SearchDiscovery | null | undefined): number =>
  status ? Number(status.boards || 0) : (search.criteria?.boards || []).length;

/** "Poll now" is there for a search that lists boards and is not paused. */
export const canPollNow = (search: Search, status: SearchDiscovery | null | undefined): boolean =>
  Boolean(boardCount(search, status)) && !search.paused_at;

export interface Chip {
  text: string;
  tone: Tone;
  /** The last error: drawn with a warning mark. */
  isError?: boolean;
}

export const NO_BOARDS = "No job boards: Hunter only scores the jobs you add.";
export const addBoardLabel = (name: string): string => `Add a job board to ${name}`;

/**
 * A search's polling status, in words. `status.boards` counts only the boards the search
 * lists; a `known` or `all` search also looks at the companies Hunter watches, so it is never
 * board-less. The check times are the listed boards', so they show only when there are some.
 * A null status is one that could not be read.
 */
export function pollingOf(
  search: Search,
  status: SearchDiscovery | null | undefined,
): { hasNoBoards: true; text: string } | { hasNoBoards: false; chips: Chip[]; help: string | null } {
  const scope = scopeOf(search.criteria);
  const count = boardCount(search, status);
  if (!count && scope === "listed") return { hasNoBoards: true, text: NO_BOARDS };
  const chips: Chip[] = [];
  const boards = (n: number) => `${n} ${n === 1 ? "board" : "boards"}`;
  if (scope === "listed") chips.push({ text: boards(count), tone: "info" });
  else {
    chips.push({
      text: scope === "all" ? "Watched companies and the board directory" : "Companies Hunter watches",
      tone: "info",
    });
    if (count) chips.push({ text: `Plus ${count} listed ${count === 1 ? "board" : "boards"}`, tone: "info" });
  }
  if (!status) {
    chips.push({ text: "Polling status unavailable", tone: "muted" });
    return { hasNoBoards: false, chips, help: null };
  }
  if (count) {
    chips.push({
      text: status.last_polled_at ? `Last checked ${shortMomentOf(status.last_polled_at) ?? "—"}` : "Not checked yet",
      tone: "muted",
    });
    if (status.next_poll_at && !search.paused_at) {
      chips.push({ text: `Next check ${shortMomentOf(status.next_poll_at) ?? "—"}`, tone: "muted" });
    }
  }
  const today = Number(status.found_today || 0);
  const cap = status.daily_cap ?? search.max_new_per_day;
  chips.push({
    text: cap !== null && cap !== undefined ? `${today} of ${cap} today` : `${today} today`,
    tone: today ? "ok" : "muted",
  });
  const found = Number(status.found_last_24h || 0);
  chips.push({ text: `${found} found in the last 24 hours`, tone: found ? "ok" : "muted" });
  let help: string | null = null;
  if (status.last_error) {
    chips.push({ text: label(DISCOVERY_ERRORS, status.last_error), tone: "danger", isError: true });
    help = Object.hasOwn(DISCOVERY_ERRORS, status.last_error)
      ? (DISCOVERY_ERRORS[status.last_error]?.help ?? null)
      : null;
  }
  return { hasNoBoards: false, chips, help };
}

/** Each search's status by its id, or null when the status could not be read. */
export const statusesOf = (discovery: DiscoveryStatus | null | undefined): Map<string, SearchDiscovery> | null =>
  discovery ? new Map((discovery.items || []).map((item) => [String(item.search_id), item])) : null;

/** What "Poll now" says once the server has it. */
export const pollNowText = (name: string, nextPollAt: string | null | undefined): string => {
  const when = nextPollAt ? shortMomentOf(nextPollAt) : null;
  return when ? `Hunter checks “${name}” next at ${when}.` : `Hunter checks “${name}” soon.`;
};

/** The row's buttons, named by the search. */
export const ACTION_LABELS = {
  poll: (name: string) => `Poll ${name} now`,
  pause: (name: string, isPaused: boolean) => `${isPaused ? "Resume" : "Pause"} ${name}`,
  edit: (name: string) => `Edit ${name}`,
  delete: (name: string) => `Delete ${name}`,
};

export const deleteQuestion = (name: string) => ({
  title: `Delete “${name}”?`,
  body: "The saved search goes. Jobs already on your board stay.",
  confirm: "Delete search",
  isDestructive: true,
});

/** What each change says once it is done. */
export const DONE = {
  saved: (name: string) => `Saved “${name}”.`,
  updated: (name: string) => `Updated “${name}”.`,
  deleted: (name: string) => `Deleted “${name}”.`,
  paused: (name: string) => `Paused “${name}”.`,
  resumed: (name: string) => `Resumed “${name}”.`,
};

// --- the companies Hunter watches ------------------------------------------------------------

export const WATCHED = {
  title: "Companies Hunter watches",
  intro: "Searches that look at the companies Hunter watches check these boards. Mute one to stop checking it.",
  failed: "Could not load the companies Hunter watches. Reload the page to try again.",
  empty: "No companies yet. Add one by link, or list a board in a search.",
  addLabel: "Add a company by link",
  addHint:
    "Paste a Greenhouse, Lever, Ashby or Workday careers page or job link. Hunter saves the board; it opens nothing now.",
  addButton: "Add company",
  mute: "Mute",
} as const;

/** A watched board's name: the company's, else its token. */
export const boardName = (board: Pick<KnownBoard, "company_name" | "token">): string =>
  board.company_name || board.token;

/** Its vendor and how it came in, in words. */
export const boardFacts = (board: Pick<KnownBoard, "ats" | "origin">): [vendor: string, origin: string] => [
  vendorLabel(board.ats),
  label(BOARD_ORIGINS, board.origin),
];

export const muteLabel = (board: Pick<KnownBoard, "company_name" | "token">): string => `Mute ${boardName(board)}`;

export const MUTED = {
  on: (name: string) => `Muted “${name}”.`,
  off: (name: string) => `Hunter watches “${name}” again.`,
  added: (name: string) => `Hunter watches “${name}” now.`,
};

/** The list after `board` was added: on top, without an older row for the same board. */
export const withBoard = (boards: KnownBoard[], board: KnownBoard): KnownBoard[] => [
  board,
  ...boards.filter((item) => String(item.id) !== String(board.id)),
];

/** The list with `board` as the server answered it. */
export const replaceBoard = (boards: KnownBoard[], board: KnownBoard): KnownBoard[] =>
  boards.map((item) => (String(item.id) === String(board.id) ? board : item));
