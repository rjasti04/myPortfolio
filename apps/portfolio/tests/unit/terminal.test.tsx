import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { PASSAGES } from "@/content/search-index";
import type { Track } from "@/lib/track";
import { setMedia } from "./browser";

const HISTORY = "rj_terminal_history_v2";

let track: Mock<Track>;
let ask: typeof import("@/features/chat/ask");

/** The terminal keeps its log and history in the module, so each test loads its own copy of the page. */
async function openPage(hash = "#about") {
  vi.resetModules();
  window.history.replaceState(null, "", `/${hash}`);
  const [route, { Section }, { TerminalPanel }, { CommandPalette }, overlay, { sendEventsTo }, asking] =
    await Promise.all([
      import("@/app/route"),
      import("@/components/Section"),
      import("@/features/terminal/TerminalPanel"),
      import("@/features/terminal/CommandPalette"),
      import("@/app/KeyboardOverlay"),
      import("@/lib/track"),
      import("@/features/chat/ask"),
    ]);
  ask = asking;
  track = vi.fn<Track>();
  sendEventsTo(track);
  route.startRouter();
  render(
    <>
      <button type="button">Elsewhere</button>
      <main>
        <Section id="home">Home</Section>
        <Section id="about">
          <TerminalPanel />
        </Section>
        <Section id="resume">
          <details id="exp-backend-middleware">
            <summary>Backend</summary>
          </details>
        </Section>
        <Section id="contact">Contact</Section>
        <Section id="ai">AI</Section>
      </main>
      <CommandPalette />
      <overlay.default />
    </>,
  );
  return userEvent.setup();
}

const prompt = () => screen.getByLabelText<HTMLInputElement>("Terminal command input");
const log = () => screen.getByRole("log", { hidden: true });
const blocks = () => Array.from(log().querySelectorAll<HTMLElement>(".terminal-block"));
const panel = () => prompt().closest("aside") as HTMLElement;
const isShown = (id: string) => document.getElementById(id)?.classList.contains("active");

/** Types a line, and gives back what the terminal answers. */
async function type(user: ReturnType<typeof userEvent.setup>, line: string): Promise<string> {
  const before = blocks().length;
  await user.type(prompt(), `${line}{Enter}`);
  await waitFor(() => expect(blocks().length).toBeGreaterThan(before));
  const answer = blocks().at(-1) as HTMLElement;
  expect(answer.firstElementChild?.textContent).toBe(`$ ${line}`);
  return Array.from(answer.children)
    .slice(1)
    .map((part) => part.textContent)
    .join("\n");
}

beforeEach(() => {
  sessionStorage.clear();
});

describe("the terminal", () => {
  it("is empty in the prerendered page, and greets the visitor once its code runs", async () => {
    vi.resetModules();
    const { TerminalPanel } = await import("@/features/terminal/TerminalPanel");
    const page = renderToString(<TerminalPanel />);
    expect(page).not.toContain("terminal-boot");
    expect(page).not.toContain('terminal-chip"');
    await openPage();
    expect(log()).toHaveTextContent("rjasti@portfolio - an interactive shell.");
    expect(within(screen.getByRole("group", { name: "Starter commands" })).getAllByRole("button")).toHaveLength(5);
  });

  it.each([
    [null, "calc(1 * var(--motion-base))", "calc(2 * var(--motion-base))"],
    ["phone", undefined, undefined],
    ["reducedMotion", undefined, undefined],
  ] as const)("comes in part by part, but not with %s", async (medium, ...delays) => {
    if (medium) setMedia(medium, true);
    await openPage();
    const parts = [log(), screen.getByRole("group", { name: "Starter commands", hidden: true })];
    parts.forEach((part, index) => {
      if (delays[index]) expect(part.getAttribute("style")).toContain(delays[index]);
      else expect(part).not.toHaveAttribute("style");
    });
  });

  it("lists every command there is but the hidden one, lined up", async () => {
    const user = await openPage();
    const help = await type(user, "help");
    expect(help).toContain("whoami     Display details about me");
    expect(help).toContain("shortcuts  Show keyboard shortcuts");
    expect(help).not.toContain("sudo");
    expect(blocks()[0]?.querySelectorAll("li")).toHaveLength(19);
    expect(await type(user, "help CD")).toBe("Navigate sections (e.g. cd apps)\nusage: cd <section>");
    expect(await type(user, "help sudo")).toBe("help: no entry for 'sudo'");
  });

  it.each([
    ["ls", "home/    about/    resume/    contact/    ai/"],
    ["stats", /8\+ {5}Years of experience.*99\.9% {2}Uptime/],
    ["skills", /AI & Agentic Engineering: Amazon Bedrock, .*AWSAmazon Bedrock/s],
    ["whoami", /Name: Rajeev Jasti.*Contact: inboxtorj@gmail\.com/],
    ["echo <b>not bold</b>", "<b>not bold</b>"],
    ["calc 2 * (3 + 4) - -1", "15"],
    ["calc 1 / 0", "calc: invalid expression"],
    ["calc 1 2", "calc: invalid expression"],
    ["calc (1", "calc: invalid expression"],
    ["calc alert(1)", /^calc: invalid characters/],
    ["calc", "calc: missing expression. Try 'calc 5 * 10'"],
    [`calc ${"1".repeat(121)}`, "calc: expression is too long"],
    ["cd", "cd: missing operand. Try 'cd apps', 'cd resume', 'cd contact'"],
    ["cd nowhere", "bash: cd: nowhere: No such directory"],
    ["ask", "ask: missing question. Try 'ask what is your Kafka experience?'"],
    ["wget", "wget: missing URL"],
    ["wget example.com", "wget: unable to resolve host address 'example.com'"],
    ["SUDO rm", "rjasti is not in the sudoers file. This incident will be reported."],
    ["fortune", /—|refineries/],
    ["date", /\d{4} \d\d:\d\d:\d\d GMT/],
    ["nonsense here", "bash: nonsense: command not found. Type 'help' for available commands."],
  ])("answers %j", async (line, answer) => {
    const user = await openPage();
    const said = await type(user, line);
    if (typeof answer === "string") expect(said).toBe(answer);
    else expect(said).toMatch(answer);
    expect(log().querySelector("b")).toBeNull();
  });

  it("draws the cow's box around forty characters as they were typed", async () => {
    const user = await openPage();
    const [top, said] = (await type(user, "cowsay a&b")).split("\n");
    expect(said).toBe("< a&b >");
    expect(top).toBe(` ${"─".repeat(5)}`);
    expect((await type(user, `cowsay ${"x".repeat(80)}`)).split("\n")[1]).toBe(`< ${"x".repeat(40)} >`);
  });

  it("goes to a section, and says so in the log it left behind", async () => {
    const user = await openPage();
    expect(await type(user, "cd Contact")).toBe("Navigating to /contact...");
    expect(isShown("contact")).toBe(true);
    expect(document.getElementById("contact")).toHaveFocus();
  });

  it("puts a question to the assistant, when there is one", async () => {
    const user = await openPage();
    expect(await type(user, "ask why Kafka?")).toBe("ask: the assistant is not available on this page.");
    expect(isShown("ai")).toBe(true);

    const take = vi.fn();
    ask.takeQuestions(take);
    fireEvent.click(screen.getByRole("button", { name: "help", hidden: true }));
    await type(user, `ask ${"why? ".repeat(150)}`.trim());
    expect(take).toHaveBeenCalledTimes(1);
    expect(take.mock.calls[0]?.[0]).toHaveLength(500);
  });

  it("downloads the résumé under its own name", async () => {
    const user = await openPage();
    let link: HTMLAnchorElement | undefined;
    const keep = (event: Event) => {
      if (!(event.target instanceof HTMLAnchorElement)) return;
      link = event.target;
      event.preventDefault();
    };
    window.addEventListener("click", keep);
    expect(await type(user, "wget resume")).toBe(
      "Resolving resume... connected.\nDownloading 'Rajeev_Jasti_Resume.pdf'...",
    );
    window.removeEventListener("click", keep);
    expect(link?.getAttribute("href")).toBe("/rjasti_resume.pdf");
    expect(link?.download).toBe("Rajeev_Jasti_Resume.pdf");
    expect(link?.isConnected).toBe(false);
  });

  it("keeps matrix mode for the rest of the visit", async () => {
    const user = await openPage();
    expect(await type(user, "matrix")).toBe("Wake up, Neo... The Matrix has you.");
    expect(panel()).toHaveClass("matrix-mode");
    expect(sessionStorage.getItem("rj_terminal_matrix")).toBe("1");
    expect(await type(user, "matrix")).toBe("Matrix mode disabled. Returning to reality.");
    expect(panel()).not.toHaveClass("matrix-mode");
  });

  it("switches the theme, and opens the shortcuts", async () => {
    const user = await openPage();
    expect(await type(user, "theme")).toMatch(/^Theme switched to (dark|light) mode\.$/);
    expect(await type(user, "shortcuts")).toBe("Opening keyboard shortcuts...");
    expect(document.getElementById("keyboard-overlay")).toHaveClass("active");
  });

  it("starts over with `clear`, which is all that is left", async () => {
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "whoami" }));
    await waitFor(() => expect(blocks()).toHaveLength(1));
    fireEvent.input(prompt(), { target: { value: "clear" } });
    await act(async () => fireEvent.keyDown(prompt(), { key: "Enter" }));
    expect(log()).toHaveTextContent(/^\$ clear$/);
  });

  it("records which command ran, and none of the words after it", async () => {
    const user = await openPage();
    await type(user, "echo my secret");
    await type(user, "hunter2 secret");
    expect(track.mock.calls).toEqual([
      ["terminal_command", { command: "echo", argc: 2, ok: true }],
      ["terminal_command", { command: "__unknown__", argc: 1, ok: false }],
    ]);
  });

  it("keeps the last two hundred entries", async () => {
    await openPage();
    for (let index = 0; index < 201; index++) {
      fireEvent.input(prompt(), { target: { value: `echo ${index}` } });
      await act(async () => fireEvent.keyDown(prompt(), { key: "Enter" }));
    }
    expect(log().children).toHaveLength(200);
    expect(log().firstElementChild).toHaveTextContent("$ echo 1");
    expect(log().querySelector(".terminal-boot")).toBeNull();
  });
});

describe("the terminal's keys", () => {
  it("walks through what was typed before, on this visit and the last", async () => {
    localStorage.setItem(HISTORY, JSON.stringify(["ls", 7, ""]));
    const user = await openPage();
    await type(user, "date");
    await type(user, "date");
    expect(JSON.parse(localStorage.getItem(HISTORY) ?? "")).toEqual(["ls", "date"]);
    await user.type(prompt(), "{ArrowUp}");
    expect(prompt()).toHaveValue("date");
    await user.type(prompt(), "{ArrowUp}{ArrowUp}");
    expect(prompt()).toHaveValue("ls");
    await user.type(prompt(), "{ArrowDown}");
    expect(prompt()).toHaveValue("date");
    await user.type(prompt(), "{ArrowDown}");
    expect(prompt()).toHaveValue("");
    expect(await type(user, "history")).toBe("  1  ls\n  2  date\n  3  history");
  });

  it.each([
    ["what the first version kept", { rj_terminal_history: '["old"]' }, ["old"]],
    ["nothing where it is unreadable", { [HISTORY]: "{oops" }, []],
    [
      "the last hundred, each cut to size",
      { [HISTORY]: JSON.stringify(Array(150).fill("x".repeat(600))) },
      Array(100).fill("x".repeat(500)),
    ],
  ])("takes over %s", async (_, stored, lines) => {
    for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
    vi.resetModules();
    const { pastLines } = await import("@/features/terminal/history");
    expect(pastLines()).toEqual(lines);
  });

  it.each([
    ["who", "whoami ", 0],
    ["h", "h", 2],
    ["cl", "clear ", 0],
    ["su", "su", 0],
    ["cd con", "cd contact ", 0],
    ["cd a", "cd a", 2],
    ["cd CON", "cd contact ", 0],
    ["help sho", "help shortcuts ", 0],
    ["wget ", "wget resume ", 0],
    ["echo ab", "echo ab", 0],
  ])("completes %j to %j", async (typed, completed, listed) => {
    const user = await openPage();
    await user.type(prompt(), typed);
    await user.tab();
    expect(prompt()).toHaveValue(completed);
    expect(prompt()).toHaveFocus();
    expect(blocks()[0]?.lastElementChild?.textContent?.split("  ").length ?? 0).toBe(listed);
  });

  it("lets the keyboard out", async () => {
    const user = await openPage();
    await user.click(prompt());
    await user.tab({ shift: true });
    expect(prompt()).not.toHaveFocus();
    await user.click(prompt());
    await user.tab();
    expect(prompt()).not.toHaveFocus();
    await user.click(prompt());
    await user.keyboard("half{Escape}");
    expect(prompt()).not.toHaveFocus();
    expect(prompt()).toHaveValue("half");
  });

  it("clears the log, and drops a line that is not wanted after all", async () => {
    const user = await openPage();
    await type(user, "date");
    await user.type(prompt(), "{Control>}l{/Control}");
    expect(log()).toBeEmptyDOMElement();
    await user.type(prompt(), "rm -rf{Control>}c{/Control}");
    expect(log()).toHaveTextContent("$ rm -rf^C");
    expect(prompt()).toHaveValue("");
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("leaves Control C to the browser where text of the line is selected", async () => {
    const user = await openPage();
    await user.type(prompt(), "half a line");
    prompt().setSelectionRange(0, 4);
    expect(fireEvent.keyDown(prompt(), { key: "c", ctrlKey: true })).toBe(true);
    expect(prompt()).toHaveValue("half a line");
  });

  it("takes the keyboard on a click anywhere in it, unless output is selected", async () => {
    await openPage();
    fireEvent.click(log());
    expect(prompt()).toHaveFocus();
    act(() => prompt().blur());
    vi.spyOn(window, "getSelection").mockReturnValue({ isCollapsed: false } as Selection);
    fireEvent.click(log());
    expect(prompt()).not.toHaveFocus();
    expect(fireEvent.keyDown(prompt(), { key: "c", ctrlKey: true })).toBe(true);
    vi.restoreAllMocks();
  });

  it("types examples until it is used", async () => {
    vi.useFakeTimers();
    await openPage();
    const { placeholder } = prompt();
    act(() => vi.advanceTimersByTime(600));
    expect(prompt().placeholder).toBe("h▎");
    act(() => vi.advanceTimersByTime(3 * 110));
    expect(prompt().placeholder).toBe("help▎");
    act(() => vi.advanceTimersByTime(1200));
    expect(prompt().placeholder).toBe("help");
    act(() => vi.advanceTimersByTime(500 + 3 * 55 + 650));
    expect(prompt().placeholder).toBe("w▎");
    act(() => prompt().focus());
    expect(prompt().placeholder).toBe("Type 'help' to see commands...");
    act(() => vi.advanceTimersByTime(5000));
    expect(prompt().placeholder).toBe("Type 'help' to see commands...");
    expect(placeholder).toBe("Type help to list commands");
  });

  it("types none for a visitor who prefers less motion", async () => {
    vi.useFakeTimers();
    setMedia("reducedMotion", true);
    await openPage();
    act(() => vi.advanceTimersByTime(5000));
    expect(prompt().placeholder).toBe("Type help to list commands");
  });

  it("is folded away on a small screen until it is asked for", async () => {
    setMedia("tablet", true);
    const user = await openPage();
    const toggle = screen.getByRole("button", { name: "Show or hide the command prompt" });
    expect(panel()).toHaveClass("is-collapsed");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(panel()).not.toHaveClass("is-collapsed");
    expect(prompt()).toHaveFocus();
    await user.click(toggle);
    expect(panel()).toHaveClass("is-collapsed");
    setMedia("tablet", false);
    expect(panel()).not.toHaveClass("is-collapsed");
  });
});

describe("the command palette", () => {
  const field = () => screen.getByRole<HTMLInputElement>("combobox");
  const options = () => screen.queryAllByRole("option").map((option) => option.firstElementChild?.textContent);
  const active = () => document.getElementById(field().getAttribute("aria-activedescendant") ?? "");
  const isOpen = () => document.body.classList.contains("cmd-palette-open");

  async function openPalette(hash = "#home") {
    const user = await openPage(hash);
    screen.getByRole("button", { name: "Elsewhere" }).focus();
    await user.keyboard("{Control>}k{/Control}");
    return user;
  }

  it("lists the commands, and holds the keyboard until it closes", async () => {
    const user = await openPalette();
    expect(field()).toHaveFocus();
    expect(options()).toHaveLength(19);
    expect(active()).toHaveTextContent("help [command]");
    expect(document.querySelector("main")).toHaveAttribute("inert");
    await user.tab();
    expect(field()).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(isOpen()).toBe(false);
    expect(document.querySelector(".cmd-palette")).toHaveAttribute("hidden");
    expect(document.querySelector("main")).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
  });

  it("closes on the same keys and on a click beside it, and forgets the search", async () => {
    const user = await openPalette();
    await user.keyboard("kafka{Control>}k{/Control}");
    expect(isOpen()).toBe(false);
    await user.keyboard("{Meta>}k{/Meta}");
    expect(field()).toHaveValue("");
    fireEvent.click(document.querySelector(".cmd-palette-backdrop") as Element);
    expect(isOpen()).toBe(false);
  });

  it("stays away while a dialog is open", async () => {
    const user = await openPage();
    await type(user, "shortcuts");
    await user.keyboard("{Control>}k{/Control}");
    expect(document.querySelector(".cmd-palette")).toBeNull();
  });

  it("puts the command that is named before those that only mention it", async () => {
    const user = await openPalette();
    await user.type(field(), "ai");
    expect(options()[0]).toBe("ai");
    expect(options()).toContain("ask <question>");
  });

  it("goes round the list with the arrow keys", async () => {
    const user = await openPalette();
    await user.keyboard("{ArrowUp}");
    expect(active()).toHaveTextContent("clear");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(active()).toHaveTextContent("whoami");
    expect(screen.getAllByRole("option", { selected: true })).toEqual([active()]);
    // Only one command is left, so the second place is gone.
    await user.type(field(), "fortune");
    expect(active()).toHaveTextContent("fortune");
  });

  it("takes the visitor to the terminal for what a command says", async () => {
    const user = await openPalette();
    await user.keyboard("echo from afar{Enter}");
    expect(isShown("about")).toBe(true);
    await waitFor(() => expect(blocks()).toHaveLength(1));
    expect(log()).toHaveTextContent("$ echo from afarfrom afar");
  });

  it("goes nowhere first for a command that leads somewhere itself", async () => {
    const user = await openPalette();
    await user.keyboard("shortcuts{Enter}");
    expect(isShown("home")).toBe(true);
    expect(document.getElementById("keyboard-overlay")).toHaveClass("active");
  });

  it("finds what the page says, shows where, and goes there", async () => {
    const user = await openPalette();
    await user.type(field(), "redshift");
    expect(options()).toHaveLength(6);
    expect(screen.getAllByText("in resume").length).toBeGreaterThan(0);
    expect(document.querySelector(".cmd-palette-summary")?.textContent).toMatch(/^\.\.\..*Redshift.*\.\.\.$/);

    const scrollIntoView = vi.fn();
    (document.getElementById("exp-backend-middleware") as HTMLElement).scrollIntoView = scrollIntoView;
    await user.clear(field());
    await user.type(field(), "middleware");
    await user.click(screen.getByText("Backend & Middleware"));
    expect(isShown("resume")).toBe(true);
    expect(document.getElementById("exp-backend-middleware")).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    expect(blocks()).toHaveLength(0);
  });

  it("says when nothing matches, and points at no option", async () => {
    const user = await openPalette();
    await user.type(field(), "zzzz");
    expect(screen.getByText("No matching command or content")).toBeInTheDocument();
    expect(field()).not.toHaveAttribute("aria-activedescendant");
    // The keys would move the cursor in the field.
    expect(fireEvent.keyDown(field(), { key: "ArrowUp" })).toBe(false);
    expect(fireEvent.keyDown(field(), { key: "ArrowDown" })).toBe(false);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(log()).toHaveTextContent("bash: zzzz: command not found."));
    expect(isShown("home")).toBe(true);
  });

  it("finds the same as on the live page", () => {
    const live = readFileSync(join(import.meta.dirname, "../../../../frontend/js/search-index.js"), "utf8");
    const passages = JSON.parse(live.slice(live.indexOf("= [") + 2, live.lastIndexOf(";"))) as Record<string, string>[];
    expect(PASSAGES).toEqual(passages.map(({ kind: _kind, ...passage }) => passage));
  });
});
