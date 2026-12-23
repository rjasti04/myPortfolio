import { within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  aiKeys,
  applications,
  automationStatus,
  followUp,
  job,
  metrics,
  profile,
  question,
  suggestion,
  user,
} from "../stand-in";
import { heading, open, screen, status, waitFor } from "./page";

const rail = () => screen.getAllByRole("navigation", { name: "Hunter" })[0] as HTMLElement;

describe("the way around", () => {
  it("has every page of the live Hunter, and says where one is", async () => {
    const { user: person } = await open("/");
    await heading("Nothing needs you right now");
    expect(
      within(rail())
        .getAllByRole("link")
        .map(({ textContent }) => textContent),
    ).toEqual(["Today", "Jobs", "Searches", "Insights", "Resumes", "Profile", "Answers", "Email", "Vault"]);
    expect(within(rail()).getByRole("link", { name: "Today" })).toHaveAttribute("aria-current", "page");

    await person.click(within(rail()).getByRole("link", { name: "Jobs" }));
    const title = await heading("Jobs");
    // A screen reader goes on from the new page's title.
    expect(title).toHaveFocus();
    expect(document.title).toBe("Jobs · Hunter");
    expect(within(rail()).getByRole("link", { name: "Jobs" })).toHaveAttribute("aria-current", "page");
  });

  it("counts everything that waits: jobs, mail and follow-ups", async () => {
    await open("/jobs", {
      "GET /hunter/applications": applications([job()], { needs_input: 3, queued: 1, submitted: 5 }),
      "GET /hunter/suggestions": { items: [suggestion(), suggestion({ id: "2", status: "approved" })] },
      "GET /hunter/follow-ups": { items: [followUp()] },
    });
    await heading("Jobs");
    expect(await within(rail()).findByRole("link", { name: "Today, 6 waiting for you" })).toBeVisible();
  });

  it.each([
    ["/searches", "Searches", "/hunter.html#searches"],
    ["/email", "Email", "/hunter.html#mail"],
    ["/vault", "Vault", "/hunter.html#vault"],
  ])("says at %s that the page is still to come, and leads to the current one", async (path, name, href) => {
    await open(path);
    expect(await heading(name)).toBeVisible();
    expect(screen.getByRole("link", { name: `Open ${name} in the current Hunter` })).toHaveAttribute("href", href);
  });
});

describe("the pages that are built", () => {
  const catalog = {
    version: "2026-10",
    count: 1,
    regions: ["US"],
    questions: [question({ key: "work_auth_us", core: true, answer_type: "boolean", options: ["Yes", "No"] })],
  };

  it.each([
    ["/resumes", "Resumes", "Experiments"],
    ["/insights", "Insights", "Funnel"],
    ["/profile", "Profile", "About you"],
    ["/answers", "Answers", "Key questions"],
  ])("has %s in the new Hunter, with no way to the current one", async (path, name, part) => {
    await open(path, {
      "GET /hunter/documents": { items: [] },
      "GET /hunter/experiments": { items: [] },
      "GET /hunter/searches": { items: [] },
      "GET /hunter/metrics?days=30": metrics(),
      "GET /hunter/insights/retargeting": status(404),
      "GET /hunter/profile": profile(),
      "GET /hunter/automation/status": automationStatus({ worker_enabled: false }),
      "GET /hunter/ai-keys": aiKeys(),
      "GET /hunter/catalog?regions=US": catalog,
      "GET /hunter/answers": { items: [] },
    });
    expect(await heading(name)).toBeVisible();
    // A page may draw its parts while it loads, and again once it has its data.
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: new RegExp(`^${part}`) })).toBeVisible());
    expect(screen.queryByText(/is not in the new Hunter yet/)).toBeNull();
    expect(screen.queryByRole("link", { name: /in the current Hunter/ })).toBeNull();
  });
});

describe("the account menu", () => {
  const items = async (patch: Parameters<typeof user>[0]) => {
    const { user: person } = await open("/", { "GET /auth/me": user(patch) });
    await heading("Nothing needs you right now");
    await person.click(screen.getAllByRole("button", { name: "Account: sam" })[0] as HTMLElement);
    return (await screen.findAllByRole("menuitem")).map((item) => [
      item.textContent?.trim(),
      item.getAttribute("href"),
    ]);
  };

  it("leads an admin to the other parts of the site", async () => {
    expect(await items({})).toEqual([
      ["Admin", "/admin"],
      ["Quant", "/quant/"],
      ["Main site", "/"],
      ["Log out", null],
    ]);
  });

  it("offers a superuser only what they hold", async () => {
    expect(await items({ role: "superuser", permissions: ["hunter"] })).toEqual([
      ["Main site", "/"],
      ["Log out", null],
    ]);
  });
});

describe("Refresh", () => {
  it("asks for what is on screen again, and says when it is here", async () => {
    const { user: person, routes, to } = await open("/", { "GET /hunter/applications": applications([]) });
    await heading("Nothing needs you right now");
    routes["GET /hunter/applications"] = applications([job({ status: "queued" })]);
    await person.click(screen.getAllByRole("button", { name: "Refresh" })[0] as HTMLElement);
    expect(await heading("One thing needs you")).toBeVisible();
    expect(await screen.findByText("Everything is up to date.")).toBeVisible();
    expect(to("GET /hunter/applications")).toHaveLength(2);
  });

  it("keeps what is there when it fails, and says so", async () => {
    const { user: person, routes } = await open("/jobs", {
      "GET /hunter/applications": applications([job({ title: "Data Engineer" })]),
    });
    await screen.findByRole("link", { name: "Data Engineer" });
    routes["GET /hunter/applications"] = status(500);
    await person.click(screen.getAllByRole("button", { name: "Refresh" })[0] as HTMLElement);
    expect(await screen.findByText(/This may be out of date\. Something went wrong/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Data Engineer" })).toBeVisible();

    routes["GET /hunter/applications"] = applications([job({ title: "Data Engineer" })]);
    await person.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText(/out of date/)).toBeNull());
  });
});
