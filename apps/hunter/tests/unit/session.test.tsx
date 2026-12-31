import { within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { applications, job, tokenFor, user } from "../stand-in";
import { act, fromAnotherTab, heading, later, logIn, open, screen, settle, status, waitFor } from "./page";

const someJobs = { "GET /hunter/applications": applications([job({ title: "Secret Role", status: "needs_input" })]) };
const isGone = () => expect(document.body).not.toHaveTextContent("Secret Role");

describe("who gets in", () => {
  it("asks nothing of Hunter before the account is known", async () => {
    const me = later<unknown>();
    const { sent } = await open("/", { "GET /auth/me": () => me.answer });
    expect(await screen.findByText("Checking your access…")).toBeVisible();
    await settle();
    expect(sent.map(({ route }) => route)).toEqual(["GET /auth/me"]);
    me.give(user());
    expect(await heading("Nothing needs you right now")).toBeVisible();
  });

  it("offers somebody who is not logged in the log-in and the way back, and asks the server nothing", async () => {
    const { sent } = await open("/", {}, { isLoggedIn: false });
    expect(await heading("Log in to Hunter")).toBeVisible();
    expect(screen.getByLabelText("Email or username")).toBeVisible();
    expect(screen.getByRole("link", { name: "Back to rjasti.com" })).toHaveAttribute("href", "/");
    expect(sent).toEqual([]);
  });

  it.each([
    ["a user", { role: "user" as const }],
    ["a superuser without it", { role: "superuser" as const, permissions: ["quant"] }],
  ])("refuses %s, without asking anything of Hunter", async (_, patch) => {
    const { sent } = await open("/", { "GET /auth/me": user(patch) });
    expect(await heading("This account cannot use Hunter")).toBeVisible();
    expect(screen.getByText(/You are logged in as sam/)).toBeVisible();
    expect(sent.some(({ route }) => route.includes("/hunter"))).toBe(false);
  });

  it("lets a superuser in who holds it", async () => {
    await open("/", { "GET /auth/me": user({ role: "superuser", permissions: ["hunter"] }) });
    expect(await heading("Nothing needs you right now")).toBeVisible();
  });

  it("does not call a lost connection a refusal", async () => {
    let isDown = true;
    const { user: person } = await open("/", {
      "GET /auth/me": () => {
        if (isDown) throw new TypeError("Failed to fetch");
        return user();
      },
    });
    expect(await heading("Hunter could not connect")).toBeVisible();
    expect(localStorage.getItem("rj_access_token")).not.toBeNull();
    isDown = false;
    await person.click(screen.getByRole("button", { name: "Try again" }));
    expect(await heading("Nothing needs you right now")).toBeVisible();
  });
});

describe("a session that ends", () => {
  it("clears the page when another tab signs out", async () => {
    await open("/", someJobs);
    expect(await screen.findByText(/Secret Role/)).toBeVisible();
    localStorage.clear();
    fromAnotherTab(null);
    expect(await heading("Log in to Hunter")).toBeVisible();
    isGone();
  });

  it("clears the page when somebody else signs in, and shows them their own", async () => {
    const { routes } = await open("/", someJobs);
    expect(await screen.findByText(/Secret Role/)).toBeVisible();
    routes["GET /hunter/applications"] = applications([job({ title: "Other Role", status: "needs_input" })]);
    logIn("22222222-2222-4222-8222-222222222222");
    fromAnotherTab("rj_access_token");
    await waitFor(isGone);
    expect(await screen.findByText(/Other Role/)).toBeVisible();
  });

  it("does not mind a renewed token of the same account", async () => {
    const { to } = await open("/", someJobs);
    await screen.findByText(/Secret Role/);
    localStorage.setItem("rj_access_token", `${tokenFor(user().id)}2`);
    fromAnotherTab("rj_access_token");
    fromAnotherTab("theme");
    await settle();
    expect(to("GET /auth/me")).toHaveLength(1);
  });

  it("drops an answer that comes after it ended", async () => {
    const list = later<unknown>();
    await open("/jobs", { "GET /hunter/applications": () => list.answer });
    expect(await heading("Jobs")).toBeVisible();
    localStorage.clear();
    fromAnotherTab("rj_access_token");
    expect(await heading("Log in to Hunter")).toBeVisible();
    list.give(someJobs["GET /hunter/applications"]);
    await settle();
    isGone();
  });

  it("drops an answer of the last account when the next one is in", async () => {
    const list = later<unknown>();
    const { routes } = await open("/jobs", { "GET /hunter/applications": () => list.answer });
    expect(await heading("Jobs")).toBeVisible();
    routes["GET /hunter/applications"] = applications([job({ title: "Other Role" })]);
    logIn("22222222-2222-4222-8222-222222222222");
    fromAnotherTab("rj_access_token");
    expect(await screen.findByText("Other Role")).toBeVisible();
    list.give(someJobs["GET /hunter/applications"]);
    await settle();
    isGone();
    expect(screen.getByText("Other Role")).toBeVisible();
  });

  it("drops what was chosen in a menu that went with the page", async () => {
    const sent = job({ id: "sent", title: "Sent", status: "submitted", allowed_moves: ["interviewing"] });
    const { user: person, to } = await open("/jobs", { "GET /hunter/applications": applications([sent]) });
    await person.click(await screen.findByRole("button", { name: "Move Sent" }));
    const choice = await screen.findByRole("menuitem", { name: "Interviewing" });
    act(() => choice.click());
    logIn("next");
    fromAnotherTab("rj_access_token");
    await settle();
    expect(to("POST /hunter/applications/sent/move")).toEqual([]);
  });

  it("closes an open question with the page", async () => {
    const { user: person } = await open("/jobs", {
      "GET /hunter/applications": applications([job({ title: "Secret Role", status: "submitted" })]),
    });
    await person.click(await screen.findByRole("button", { name: "Move Secret Role" }));
    await person.click(await screen.findByRole("menuitem", { name: "Rejected" }));
    expect(await screen.findByRole("alertdialog")).toBeVisible();
    localStorage.clear();
    fromAnotherTab("rj_access_token");
    expect(await heading("Log in to Hunter")).toBeVisible();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    isGone();
  });

  it("clears the page at once on Log out, then ends the session", async () => {
    // jsdom has nowhere to go, and says so. e2e/session.spec.ts sees where this leads.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ending = later<unknown>();
    const { user: person, to } = await open("/", { ...someJobs, "POST /auth/logout": () => ending.answer });
    await screen.findByText(/Secret Role/);
    await person.click(screen.getAllByRole("button", { name: "Account: sam" })[0] as HTMLElement);
    await person.click(await screen.findByRole("menuitem", { name: "Log out" }));
    await waitFor(isGone);
    ending.give({ message: "ok" });
    await waitFor(() => expect(localStorage.getItem("rj_access_token")).toBeNull());
    expect(to("POST /auth/logout")).toHaveLength(1);
  });
});

describe("a refusal by Hunter", () => {
  it("asks who this is once more and ends in no access, without going round", async () => {
    let isLost = false;
    const { to, user: person } = await open("/", {
      "GET /hunter/applications": () => (isLost ? status(403) : someJobs["GET /hunter/applications"]),
      "GET /hunter/suggestions": () => (isLost ? status(403) : { items: [] }),
    });
    await screen.findByText(/Secret Role/);
    isLost = true;
    await person.click(screen.getAllByRole("button", { name: "Refresh" })[0] as HTMLElement);
    expect(await heading("This account cannot use Hunter")).toBeVisible();
    isGone();
    await settle();
    expect(to("GET /auth/me")).toHaveLength(2);
  });

  it("does not take a request for the password for one", async () => {
    await open("/", { "GET /hunter/applications": status(403, "step_up_required") });
    expect(await screen.findByText("Your jobs could not be loaded.")).toBeVisible();
    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
  });

  it("ends in the log-in when the session is over, and keeps the page when it only could not be renewed", async () => {
    let renewal = () => status(503);
    const { to, user: person } = await open("/", {
      "GET /hunter/applications": status(401),
      "POST /auth/refresh": () => renewal(),
    });
    expect(await screen.findByText("Your session could not be renewed just now. Try again.")).toBeVisible();
    expect(to("GET /auth/me")).toHaveLength(1);

    renewal = () => status(401);
    const failure = screen.getByText("Your jobs could not be loaded.").closest("[role=alert]") as HTMLElement;
    await person.click(within(failure).getByRole("button", { name: "Try again" }));
    expect(await heading("Log in to Hunter")).toBeVisible();
    await act(settle);
  });
});
