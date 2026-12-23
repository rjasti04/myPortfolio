import { expect, it, vi } from "vitest";
import {
  applications,
  detail,
  DOCUMENTS,
  followUp,
  manyJobs,
  setup,
  savedAnswer,
  sponsors,
  suggestion,
} from "../stand-in";
import { act, heading, open, screen } from "./page";

/**
 * Jobs, mail and searches are nobody else's business. They stay in memory: what is
 * written to storage would outlive the session.
 */
it("writes nothing to the browser but the theme and the session", async () => {
  const written: string[] = [];
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    written.push(key);
    setItem.call(this, key, value);
  });
  const { user } = await open("/", {
    "GET /hunter/applications": applications(manyJobs()),
    "GET /hunter/suggestions": { items: [suggestion()] },
    "GET /hunter/follow-ups": { items: [followUp()] },
    "GET /hunter/setup": setup(),
    "GET /hunter/documents": DOCUMENTS,
    "GET /hunter/applications/job-4": detail("needs_input", {}, { block_reason: "jd_text_required" }),
    "GET /hunter/sponsors/lookup?application_id=job-4": sponsors(),
    "GET /hunter/answers": { items: [savedAnswer()] },
  });
  written.length = 0;
  await heading("9 things need you");
  await user.click(screen.getByRole("button", { name: /Draft a follow-up/ }));
  await user.click(screen.getByRole("button", { name: "Close" }));
  await user.click(screen.getAllByRole("link", { name: "Jobs" })[0] as HTMLElement);
  await user.type(await screen.findByRole("searchbox", { name: "Search" }), "Fabrikam");
  await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "group:progress");
  await user.click(screen.getByRole("button", { name: "Board" }));
  await user.click(screen.getAllByRole("button", { name: "Use dark colours" })[0] as HTMLElement);
  await user.clear(screen.getByRole("searchbox", { name: "Search" }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "");
  await user.click(screen.getByRole("link", { name: "Staff Data Engineer" }));
  await user.type(await screen.findByRole("textbox", { name: "Job description" }), "We build Fabrikam");
  await user.click(screen.getByRole("button", { name: "Show answer: Gender" }));
  await screen.findByText("Rather not say");
  await act(async () => {});

  expect(written).toEqual(["theme"]);
  expect(document.documentElement.dataset.theme).toBe("dark");
  // Nor to the address, which ends up in the history.
  expect(window.location.search + window.location.hash).toBe("");
  expect(JSON.stringify(window.history.state)).not.toMatch(/Fabrikam|group/);
});
