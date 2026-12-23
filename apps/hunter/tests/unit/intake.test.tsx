import { within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { user } from "../stand-in";
import { act, address, fromAnotherTab, heading, logIn, open, screen, settle, status, waitFor } from "./page";

const added = { created: true, application_id: "new-1", posting_id: "p", status: "queued", block_reason: null };
const form = () => screen.getByRole("region", { name: "Add a job" });
const field = () => within(form()).getByLabelText("Link to a job posting");

describe("pasting a link", () => {
  it("adds the job, says which and what comes next, and offers to open it", async () => {
    const { user: person, to } = await open("/", { "POST /hunter/links": added });
    await heading("Nothing needs you right now");
    await person.type(field(), "  https://jobs.example/1{Enter}");
    expect(await screen.findByText("Added Job at jobs.example. Next: Tailor your resume for this job.")).toBeVisible();
    expect(to("POST /hunter/links").map(({ json }) => json)).toEqual([{ url: "https://jobs.example/1", via: "paste" }]);
    expect(field()).toHaveValue("");
    // The lists are behind now.
    await waitFor(() => expect(to("GET /hunter/applications")).toHaveLength(2));
    await person.click(screen.getByRole("link", { name: "Open Job at jobs.example" }));
    await waitFor(() => expect(address()).toBe("/hunter/jobs/new-1"));
  });

  it("wants a web address before it sends anything", async () => {
    const { user: person, to } = await open("/");
    await heading("Nothing needs you right now");
    await person.type(field(), "javascript:alert(1)");
    await person.click(within(form()).getByRole("button", { name: "Add job" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a full http or https link.");
    expect(field()).toHaveFocus();
    expect(field()).toHaveAccessibleDescription("Enter a full http or https link.");
    expect(to("POST /hunter/links")).toEqual([]);
  });

  it("says what the server has against it, and keeps the link", async () => {
    const detail = [{ loc: ["body", "url"], msg: "is too long", type: "x" }];
    const { user: person } = await open("/", { "POST /hunter/links": status(422, detail) });
    await heading("Nothing needs you right now");
    await person.type(field(), "https://jobs.example/1{Enter}");
    expect(await screen.findByText("Check url: is too long.")).toBeVisible();
    expect(field()).toHaveValue("https://jobs.example/1");
  });

  it("takes the first link in the clipboard, and leaves the field to the user without one", async () => {
    const { user: person } = await open("/");
    await heading("Nothing needs you right now");
    await navigator.clipboard.writeText("Have a look: https://jobs.example/2 (closes Friday)");
    await person.click(within(form()).getByRole("button", { name: "Paste" }));
    await waitFor(() => expect(field()).toHaveValue("https://jobs.example/2"));
    await person.clear(field());
    await navigator.clipboard.writeText("no link");
    await person.click(within(form()).getByRole("button", { name: "Paste" }));
    await waitFor(() => expect(field()).toHaveFocus());
    expect(field()).toHaveValue("");
  });

  it("can be done from every page", async () => {
    const { user: person } = await open("/resumes", { "POST /hunter/links": added });
    await heading("Resumes");
    const button = screen.getAllByRole("button", { name: "Add a job" })[0] as HTMLElement;
    await person.click(button);
    const dialog = screen.getByRole("dialog", { name: "Add a job" });
    await person.type(within(dialog).getByLabelText("Link to a job posting"), "https://jobs.example/1{Enter}");
    expect(await screen.findByText(/^Added Job at jobs\.example/)).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button).toHaveFocus();
  });

  it("offers the bookmarklet, which does nothing here", async () => {
    const { user: person } = await open("/");
    await heading("Nothing needs you right now");
    const link = within(form()).getByText("Send to Hunter");
    expect(link.getAttribute("href")).toMatch(/^javascript:/);
    await person.click(link);
    expect(await screen.findByText(/Drag “Send to Hunter”/)).toBeVisible();
  });
});

describe("a link in the address", () => {
  const shared = "/?url=https://jobs.example/1&title=Data%20Engineer&source=extension";

  it("is added once, and leaves the address", async () => {
    const { to } = await open(shared, { "POST /hunter/links": added });
    expect(await screen.findByText(/^Added Data Engineer/)).toBeVisible();
    expect(to("POST /hunter/links").map(({ json }) => json)).toEqual([
      { url: "https://jobs.example/1", via: "extension", title: "Data Engineer" },
    ]);
    expect(address()).toBe("/hunter/");
  });

  it("says so when there is none in it", async () => {
    const { to } = await open("/?title=Hello&text=no%20link");
    expect(await screen.findByText("The shared item had no https link to track.")).toBeVisible();
    expect(to("POST /hunter/links")).toEqual([]);
  });

  it("is not sent for an account that may not use Hunter", async () => {
    const { sent } = await open(shared, { "GET /auth/me": user({ role: "user" }) });
    await heading("This account cannot use Hunter");
    await settle();
    expect(sent.map(({ route }) => route)).toEqual(["GET /auth/me"]);
  });

  it("is not left for the next account after a refusal", async () => {
    let asks = 0;
    const { to } = await open(`${shared}&page=2`, {
      "GET /auth/me": () => (asks++ ? user({ id: "next" }) : user({ role: "user" })),
      "POST /hunter/links": added,
    });
    await heading("This account cannot use Hunter");
    expect(address()).toBe("/hunter/?page=2");
    logIn("next");
    fromAnotherTab("rj_access_token");
    await heading("Nothing needs you right now");
    await settle();
    expect(to("POST /hunter/links")).toEqual([]);
  });

  it("waits in the address for the log-in", async () => {
    const { to } = await open(shared, { "POST /hunter/links": added }, { isLoggedIn: false });
    await heading("Log in to use Hunter");
    expect(address()).toContain("jobs.example");
    logIn();
    fromAnotherTab("rj_access_token");
    expect(await screen.findByText(/^Added Data Engineer/)).toBeVisible();
    expect(to("POST /hunter/links")).toHaveLength(1);
  });
});

describe("a link from the bookmarklet", () => {
  const opener = { postMessage: vi.fn() };
  const send = (data: unknown, source: unknown = opener) =>
    act(() => {
      const event = new MessageEvent("message", { data, origin: "https://jobs.example" });
      Object.defineProperty(event, "source", { value: source });
      window.dispatchEvent(event);
    });
  const posting = { type: "hunter-link", url: "https://jobs.example/1", title: "Data Engineer" };

  const withOpener = () => vi.stubGlobal("opener", opener);
  afterEach(() => {
    vi.unstubAllGlobals();
    opener.postMessage.mockClear();
  });

  it("is added once however often it is sent, and answered each time", async () => {
    withOpener();
    const { to } = await open("/", { "POST /hunter/links": added });
    await heading("Nothing needs you right now");
    send(posting);
    send(posting);
    expect(await screen.findByText(/^Added Data Engineer/)).toBeVisible();
    expect(to("POST /hunter/links")).toHaveLength(1);
    expect(opener.postMessage).toHaveBeenCalledTimes(2);
    expect(opener.postMessage).toHaveBeenCalledWith({ type: "hunter-ack" }, "https://jobs.example");
  });

  it("waits when it comes before the account is known", async () => {
    withOpener();
    const { to } = await open("/", { "POST /hunter/links": added });
    send(posting);
    expect(to("POST /hunter/links")).toEqual([]);
    expect(await screen.findByText(/^Added Data Engineer/)).toBeVisible();
  });

  it("is forgotten when nobody is let in", async () => {
    withOpener();
    const { to } = await open("/", { "POST /hunter/links": added }, { isLoggedIn: false });
    await heading("Log in to use Hunter");
    // It comes and waits. The next account that is refused ends that.
    send(posting);
    localStorage.clear();
    fromAnotherTab(null);
    await settle();
    logIn();
    fromAnotherTab("rj_access_token");
    await heading("Nothing needs you right now");
    await settle();
    expect(to("POST /hunter/links")).toEqual([]);
  });

  it("is ignored from any other window, and not answered", async () => {
    withOpener();
    const stranger = { postMessage: vi.fn() };
    const { to } = await open("/");
    await heading("Nothing needs you right now");
    send(posting, stranger);
    await settle();
    expect(to("POST /hunter/links")).toEqual([]);
    expect(stranger.postMessage).not.toHaveBeenCalled();
  });
});
