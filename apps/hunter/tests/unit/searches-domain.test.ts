import { describe, expect, it } from "vitest";
import type { Search } from "@/api/types";
import { DISCOVERY_ERRORS } from "@/domain/labels";
import { problemOf } from "@/domain/profile";
import {
  boardFacts,
  boardName,
  BOARD_TOKEN,
  canPollNow,
  deleteQuestion,
  describeCriteria,
  draftOf,
  lastMatched,
  MAX_BOARDS,
  muteLabel,
  newSearchBody,
  NO_BOARDS,
  offersSearchApi,
  opensAdvanced,
  pollingOf,
  pollNowText,
  readBoards,
  readDraft,
  replaceBoard,
  SCOPES,
  scopeOf,
  SEARCH_RULES,
  type SearchDraft,
  searchChange,
  sponsorDataMissing,
  stateOf,
  statusesOf,
  TOKEN_BAD,
  TOKEN_MISSING,
  withBoard,
} from "@/domain/searches";
import { discoveryStatus, KNOWN_BOARDS, knownBoard, search, searchDiscovery, watchingSearch } from "../stand-in";

/* Ported from the old page's cases (`frontend/tests/hunter-searches.test.js`), as words and requests. */

/** What the form reads, after `edit` changes the search's own form. */
function read(edit: (draft: SearchDraft) => void, stored: Search | null = search()) {
  const draft = draftOf(stored);
  edit(draft);
  const result = readDraft(draft, stored?.criteria ?? null);
  if (result.problem) throw new Error(result.problem.text);
  return result.search;
}

describe("a search in words", () => {
  it("describes a row: workplace labels, salary, paused state and the last match as a date", () => {
    const text = describeCriteria(search().criteria);
    expect(text).toMatch(/On-site or Remote/);
    expect(text).not.toMatch(/onsite/);
    expect(text).toMatch(/Keywords: Spark, Kafka/);
    expect(text).toMatch(/Excluding Perl/);
    expect(text).toMatch(/From \$120,000/);
    expect(text).toMatch(/^Roles: Data engineer · Keywords/);
    expect(stateOf(search())).toEqual({ text: "Active", tone: "ok" });
    expect(lastMatched(search())).toMatch(/^Last matched .*2026/);
    const paused = search({ paused_at: "2026-12-01T00:00:00Z", last_matched_at: null });
    expect(stateOf(paused)).toEqual({ text: "Paused", tone: "warn" });
    expect(lastMatched(paused)).toBe("Not matched yet");
  });

  it("says the filters a search uses, and Any job for none", () => {
    expect(describeCriteria({})).toBe("Any job");
    const text = describeCriteria({ require_salary: true, require_sponsor: true, use_search_api: true });
    expect(text).toBe("Pay range shown · H-1B sponsors only · Also on job sites");
    expect(describeCriteria({ locations: ["London", "Remote EU"] })).toBe("In London or Remote EU");
  });

  it("asks before deleting, and says the jobs stay", () => {
    expect(deleteQuestion("Data roles")).toEqual({
      title: "Delete “Data roles”?",
      body: "The saved search goes. Jobs already on your board stay.",
      confirm: "Delete search",
      isDestructive: true,
    });
  });
});

describe("where a search looks (R30)", () => {
  it("offers the three scopes in the old page's words", () => {
    expect(Object.values(SCOPES)).toEqual([
      "Only the boards listed below",
      "Companies Hunter watches (recommended)",
      "Companies Hunter watches and the board directory",
    ]);
  });

  it("reads a stored scope (absent: listed with boards, else known), and a new search looks at the watched companies", () => {
    expect(scopeOf({ boards: [{ ats: "ashby", token: "beta", region: "global" }] })).toBe("listed");
    expect(scopeOf({ scope: "all" })).toBe("all");
    expect(scopeOf({})).toBe("known");
    expect(scopeOf(null)).toBe("known");
    expect(draftOf(null).scope).toBe("known");
    expect(opensAdvanced(null)).toBe(false);
    expect(opensAdvanced(search())).toBe(true);
  });

  it("does not count the default scope as a change, and PATCHes an edit that only changes scope", () => {
    const stored = search({ criteria: { ...watchingSearch().criteria } });
    const { scope: _scope, ...withoutScope } = stored.criteria;
    const old = { ...stored, criteria: withoutScope as Search["criteria"] };
    expect(
      searchChange(
        old,
        read(() => {}, old),
      ),
    ).toBeNull();
    const change = searchChange(
      old,
      read((draft) => {
        draft.scope = "all";
      }, old),
    );
    expect(Object.keys(change ?? {})).toEqual(["criteria"]);
    expect(change?.criteria?.scope).toBe("all");
  });
});

describe("the form (R38)", () => {
  it("PATCHes only the changed fields, and nothing when nothing changed", () => {
    expect(
      searchChange(
        search(),
        read(() => {}),
      ),
    ).toBeNull();
    const change = searchChange(
      search(),
      read((draft) => {
        draft.name = "Data platform roles";
        draft.paused = true;
      }),
    );
    expect(change).toEqual({ name: "Data platform roles", paused: true });
  });

  it("sends the whole criteria object when one criterion changes, with the keys the form does not edit", () => {
    const change = searchChange(
      search(),
      read((draft) => {
        draft.keywords = "Spark, Kafka, Flink";
      }),
    );
    expect(change).toEqual({
      // Workplaces in the form's order, as the old page sent them.
      criteria: { ...search().criteria, keywords: ["Spark", "Kafka", "Flink"], workplace_types: ["remote", "onsite"] },
    });
  });

  it("sends max_new_per_day on create and patch, and clears it when blanked", () => {
    const created = read((draft) => {
      draft.name = "Capped";
      draft.max_new_per_day = "5";
    }, null);
    expect(newSearchBody(created).max_new_per_day).toBe(5);
    expect("max_new_per_day" in newSearchBody(read((draft) => void (draft.name = "Open"), null))).toBe(false);
    const capped = search({ max_new_per_day: 5 });
    expect(draftOf(capped).max_new_per_day).toBe("5");
    expect(
      searchChange(
        capped,
        read((draft) => {
          draft.max_new_per_day = "";
        }, capped),
      ),
    ).toEqual({ max_new_per_day: null });
    expect(
      searchChange(
        capped,
        read((draft) => {
          draft.max_new_per_day = "8";
        }, capped),
      ),
    ).toEqual({ max_new_per_day: 8 });
  });

  it("creates a search with no null key, the currency in capitals and the scope", () => {
    const body = newSearchBody(
      read((draft) => {
        draft.name = "  Watched only  ";
        draft.roles = "Data engineer, , Analytics engineer\nML engineer";
        draft.min_salary = "90000";
        draft.salary_currency = "eur";
        draft.require_salary = true;
      }, null),
    );
    expect(body.name).toBe("Watched only");
    expect(body.criteria).toMatchObject({
      roles: ["Data engineer", "Analytics engineer", "ML engineer"],
      min_salary: 90000,
      salary_currency: "EUR",
      scope: "known",
      hide_ghost: true,
      require_salary: true,
      require_sponsor: false,
      use_search_api: false,
    });
    expect(Object.values(body.criteria)).not.toContain(null);
    const bare = newSearchBody(read((draft) => void (draft.name = "Bare"), null));
    expect("min_salary" in bare.criteria || "salary_currency" in bare.criteria).toBe(false);
  });

  it("needs a name", () => {
    const draft = draftOf(null);
    draft.name = "   ";
    expect(readDraft(draft)).toEqual({ problem: { field: "name", text: "Give the search a name." } });
    expect(problemOf("", SEARCH_RULES.name)).toBe("This field is required.");
    expect(problemOf("x".repeat(81), SEARCH_RULES.name)).toBe("Use at most 80 characters.");
  });

  it("holds the salary to 0 to 10,000,000 in steps of 1,000, and the jobs per day to 1 to 50", () => {
    expect(problemOf("-1000", SEARCH_RULES.min_salary)).toBe("Must be at least 0.");
    expect(problemOf("10001000", SEARCH_RULES.min_salary)).toBe("Must be at most 10000000.");
    expect(problemOf("125500", SEARCH_RULES.min_salary)).toBe("Use steps of 1000.");
    expect(problemOf("10000000", SEARCH_RULES.min_salary)).toBe("");
    expect(problemOf("", SEARCH_RULES.min_salary)).toBe("");
    expect(problemOf("0", SEARCH_RULES.max_new_per_day)).toBe("Must be at least 1.");
    expect(problemOf("51", SEARCH_RULES.max_new_per_day)).toBe("Must be at most 50.");
    expect(problemOf("2.5", SEARCH_RULES.max_new_per_day)).toBe("Use a whole number.");
    expect(problemOf("50", SEARCH_RULES.max_new_per_day)).toBe("");
    expect(problemOf("USDX", SEARCH_RULES.salary_currency)).toBe("Use at most 3 characters.");
  });

  it("keeps the job search switch on a search that uses it while the server has it off, and an edit keeps it", () => {
    expect(offersSearchApi({ enabled: true, calls_today: 0, cap: 20 }, search().criteria)).toBe(true);
    expect(offersSearchApi({ enabled: false, calls_today: 0, cap: 0 }, search().criteria)).toBe(false);
    expect(offersSearchApi(null, search().criteria)).toBe(false);
    const using = search({ criteria: { ...search().criteria, use_search_api: true } });
    expect(offersSearchApi({ enabled: false, calls_today: 0, cap: 0 }, using.criteria)).toBe(true);
    const change = searchChange(
      using,
      read((draft) => {
        draft.roles = "Data engineer, Analytics engineer";
      }, using),
    );
    expect(change?.criteria?.use_search_api).toBe(true);
  });

  it("notes the H-1B filter only when the server says no sponsor data is loaded", () => {
    expect(sponsorDataMissing({ data_loaded: false })).toBe(true);
    expect(sponsorDataMissing({ data_loaded: true })).toBe(false);
    expect(sponsorDataMissing(null)).toBe(false);
  });
});

describe("the boards a search lists (R77)", () => {
  it("checks a token against the server's pattern before sending, with a clear message", () => {
    expect(BOARD_TOKEN.source).toBe("^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$");
    expect(MAX_BOARDS).toBe(50);
    const rows = [
      { ats: "greenhouse", token: "acme", region: "global" },
      { ats: "lever", token: "-bad", region: "eu" },
    ];
    expect(readBoards(rows)).toEqual({ index: 1, problem: `Board 2: ${TOKEN_BAD}` });
    expect(readBoards([{ ats: "ashby", token: "  ", region: "global" }])).toEqual({
      index: 0,
      problem: `Board 1: ${TOKEN_MISSING}`,
    });
    expect(readBoards([{ ats: "ashby", token: "a".repeat(101), region: "global" }])).toMatchObject({ index: 0 });
  });

  it("sends a region only for Lever, the token trimmed", () => {
    expect(
      readBoards([
        { ats: "lever", token: " acme ", region: "eu" },
        { ats: "greenhouse", token: "beta", region: "eu" },
      ]),
    ).toEqual({
      boards: [
        { ats: "lever", token: "acme", region: "eu" },
        { ats: "greenhouse", token: "beta", region: "global" },
      ],
    });
  });

  it("stops the form at the first bad board", () => {
    const draft = draftOf(search());
    draft.boards.push({ ats: "ashby", token: "", region: "global" });
    expect(readDraft(draft)).toEqual({ problem: { field: "board", index: 2, text: `Board 3: ${TOKEN_MISSING}` } });
  });
});

describe("the polling status (R79, R87)", () => {
  it("shows each search's polling status as chips in words, and the last error with what to do", () => {
    const status = pollingOf(search(), searchDiscovery({ last_error: "board_http_error" }));
    if (status.hasNoBoards) throw new Error("has boards");
    const text = status.chips.map(({ text }) => text).join(" | ");
    expect(text).toMatch(
      /^2 boards \| Last checked .+ \| Next check .+ \| 2 of 10 today \| 3 found in the last 24 hours/,
    );
    expect(status.chips.at(-1)).toEqual({ text: "A board refused the request", tone: "danger", isError: true });
    expect(status.help).toMatch(/Check the board's type and token in Edit/);
    expect(text).not.toMatch(/board_http_error/);
  });

  it("labels every discovery error code", () => {
    for (const code of ["board_disabled", "board_http_error", "board_unreachable"]) {
      expect(DISCOVERY_ERRORS[code]?.label && DISCOVERY_ERRORS[code]?.help, code).toBeTruthy();
    }
    const unknown = pollingOf(search(), searchDiscovery({ last_error: "new_code" }));
    expect(!unknown.hasNoBoards && unknown.help).toBeNull();
  });

  it('shows "N today" when uncapped and "N of M today" when capped', () => {
    const status = pollingOf(search(), searchDiscovery({ found_today: 5, daily_cap: null }));
    const texts = status.hasNoBoards ? [] : status.chips.map(({ text }) => text);
    expect(texts).toContain("5 today");
    expect(texts.join(" ")).not.toMatch(/5 of/);
    const ownCap = pollingOf(search({ max_new_per_day: 7 }), searchDiscovery({ found_today: 0, daily_cap: null }));
    expect(ownCap.hasNoBoards ? [] : ownCap.chips).toContainEqual({ text: "0 of 7 today", tone: "muted" });
  });

  it('says a "listed" search with no boards only scores added jobs, and has nothing to poll', () => {
    const listed = search({ criteria: { ...search().criteria, boards: [] } });
    const none = searchDiscovery({ boards: 0, last_polled_at: null, next_poll_at: null, found_last_24h: 0 });
    expect(pollingOf(listed, none)).toEqual({ hasNoBoards: true, text: NO_BOARDS });
    expect(NO_BOARDS).toBe("No job boards: Hunter only scores the jobs you add.");
    expect(canPollNow(listed, none)).toBe(false);
  });

  it('never calls a "known" search with no listed boards board-less, and shows no check times for it', () => {
    const none = searchDiscovery({ boards: 0, last_polled_at: null, next_poll_at: null, found_last_24h: 0 });
    const status = pollingOf(watchingSearch(), none);
    if (status.hasNoBoards) throw new Error("never board-less");
    const text = status.chips.map(({ text }) => text).join(" ");
    expect(text).toMatch(/^Companies Hunter watches/);
    expect(text).not.toMatch(/Not checked yet/);
    expect(text).not.toMatch(/\d boards?\b/);
    const all = pollingOf(watchingSearch({ criteria: { ...watchingSearch().criteria, scope: "all" } }), none);
    expect(all.hasNoBoards ? null : all.chips[0]?.text).toBe("Watched companies and the board directory");
    const plus = pollingOf(watchingSearch(), searchDiscovery({ boards: 1 }));
    expect(plus.hasNoBoards ? null : plus.chips[1]?.text).toBe("Plus 1 listed board");
  });

  it("keeps the boards when the status could not be read, and says so", () => {
    const status = pollingOf(search(), null);
    expect(status.hasNoBoards ? [] : status.chips).toEqual([
      { text: "2 boards", tone: "info" },
      { text: "Polling status unavailable", tone: "muted" },
    ]);
    expect(statusesOf(null)).toBeNull();
    expect(statusesOf(discoveryStatus())?.get(search().id)?.found_today).toBe(2);
  });

  it("shows no next check for a paused search, and offers Poll now only to one that is not paused", () => {
    const paused = search({ paused_at: "2026-12-22T00:00:00Z" });
    const status = pollingOf(paused, searchDiscovery());
    expect(status.hasNoBoards ? "" : status.chips.map(({ text }) => text).join(" ")).not.toMatch(/Next check/);
    expect(canPollNow(paused, searchDiscovery())).toBe(false);
    expect(canPollNow(search(), searchDiscovery())).toBe(true);
    expect(canPollNow(search(), null)).toBe(true);
  });

  it("says when Hunter checks next after Poll now", () => {
    expect(pollNowText("Data roles", "2026-12-23T12:00:00Z")).toMatch(/^Hunter checks “Data roles” next at .+\.$/);
    expect(pollNowText("Data roles", null)).toBe("Hunter checks “Data roles” soon.");
  });
});

describe("the companies Hunter watches (R30)", () => {
  it("names a board by its company, else its token, with its vendor and origin in words", () => {
    const [first, second] = KNOWN_BOARDS as [(typeof KNOWN_BOARDS)[0], (typeof KNOWN_BOARDS)[0]];
    expect(boardName(first)).toBe("Acme Analytics");
    expect(boardFacts(first)).toEqual(["Greenhouse", "Added by you"]);
    expect(boardName(second)).toBe("globex");
    expect(boardFacts(second)).toEqual(["Workday", "From a job you saw"]);
    expect(muteLabel(second)).toBe("Mute globex");
  });

  it("puts a company added by link on top, in place of a row for the same board", () => {
    const added = knownBoard({ id: "new", company_name: "Initech" });
    expect(withBoard(KNOWN_BOARDS, added).map(({ id }) => id)).toEqual(["new", ...KNOWN_BOARDS.map(({ id }) => id)]);
    const again = knownBoard({ id: KNOWN_BOARDS[1]?.id, company_name: "Globex" });
    expect(withBoard(KNOWN_BOARDS, again).map(({ company_name }) => company_name)).toEqual([
      "Globex",
      "Acme Analytics",
    ]);
    const muted = replaceBoard(KNOWN_BOARDS, { ...knownBoard(), muted: true });
    expect(muted.map(({ muted }) => muted)).toEqual([true, true]);
  });
});
