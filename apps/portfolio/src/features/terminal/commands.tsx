/**
 * The terminal's commands. They are data, so that `help`, completion, the
 * starter chips and the command palette all list what there is and nothing else.
 */
import { skillGroups, skillTags } from "@content/resume.json";
import type { CSSProperties, ReactNode } from "react";
import { navigate } from "@/app/route";
import { openShortcuts } from "@/app/shortcuts";
import { CONTACT_EMAIL, RESUME_FILENAME, RESUME_PDF } from "@/content/profile";
import type { SectionId } from "@/content/sections";
import { STATS } from "@/content/stats";
import { askAssistant } from "@/features/chat/ask";
import { toggleTheme } from "@/lib/theme/mode";
import { calculate } from "./calc";
import { pastLines } from "./history";
import { clearLog, toggleMatrix } from "./log";

export interface Command {
  name: string;
  summary: string;
  usage: string;
  /** Left out of every list. It still runs. */
  isHidden?: boolean;
  isChip?: boolean;
  /** It leads somewhere itself, so the palette does not take the visitor to the terminal first. */
  leads?: boolean;
  /** What a word begun with `partial` could become. */
  complete?: (partial: string) => string[];
  run: (args: string[]) => ReactNode | Promise<ReactNode>;
}

export const Line = ({ children, style }: { children: ReactNode; style?: CSSProperties }) => (
  <p className="terminal-output-text" style={style}>
    {children}
  </p>
);
export const Failure = ({ children }: { children: ReactNode }) => (
  <p className="terminal-line terminal-error">{children}</p>
);
const Preformatted = ({ children, className = "" }: { children: string; className?: string }) => (
  <pre className={`terminal-output-text ${className}`.trim()} style={{ whiteSpace: "pre" }}>
    {children}
  </pre>
);

const Labelled = ({ rows }: { rows: string[][] }) => (
  <ul className="terminal-list">
    {rows.map(([label, value]) => (
      <li key={label}>
        <strong>{label}</strong> {value}
      </li>
    ))}
  </ul>
);

/** Rows in two columns, which a monospaced font lines up. */
function Columns({ rows }: { rows: [string, string][] }) {
  const width = Math.max(...rows.map(([key]) => key.length));
  return (
    <ul className="terminal-list terminal-list--cols">
      {rows.map(([key, value]) => (
        <li key={key + value}>
          <strong>{key.padEnd(width)}</strong>
          {`  ${value}`}
        </li>
      ))}
    </ul>
  );
}

/** In the order they are on the page. */
const sections = () => Array.from(document.querySelectorAll("main > section"), ({ id }) => id as SectionId);

/** Settles once the section is on screen. */
const goTo = (section: SectionId) => new Promise<void>((resolve) => navigate(section, resolve));

function download(url: string, filename: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
}

/** The text is measured and cut as it was typed. */
function cow(words: string): string {
  const said = (words || "moo").slice(0, 40);
  const rule = "─".repeat(said.length + 2);
  return ` ${rule}
< ${said} >
 ${rule}
        \\   ^__^
         \\  (oo)\\_______
            (__)\\       )\\/\\
                ||----w |
                ||     ||`;
}

const FORTUNES = [
  "The best way to predict the future is to implement it. — David Heinemeier Hansson",
  "First, solve the problem. Then, write the code. — John Johnson",
  "Data is the new oil, but pipelines are the new refineries.",
  "Any sufficiently advanced technology is indistinguishable from magic. — Arthur C. Clarke",
  "Talk is cheap. Show me the code. — Linus Torvalds",
  "The only way to go fast is to go well. — Robert C. Martin",
  "Premature optimization is the root of all evil. — Donald Knuth",
  "In God we trust. All others must bring data. — W. Edwards Deming",
  "Simplicity is the ultimate sophistication. — Leonardo da Vinci",
  "It works on my machine. — Every developer, ever.",
];

const COMMANDS: readonly Command[] = [
  {
    name: "help",
    summary: "List available commands",
    usage: "help [command]",
    isChip: true,
    complete: (partial) => commandNames().filter((name) => name.startsWith(partial)),
    run([name]) {
      if (!name) return <Columns rows={LISTED_COMMANDS.map((command) => [command.name, command.summary])} />;
      const command = findCommand(name);
      if (!command || command.isHidden) return <Failure>help: no entry for '{name}'</Failure>;
      return (
        <>
          <Line>{command.summary}</Line>
          <Preformatted>{`usage: ${command.usage}`}</Preformatted>
        </>
      );
    },
  },
  {
    name: "whoami",
    summary: "Display details about me",
    usage: "whoami",
    isChip: true,
    run: () => (
      <Labelled
        rows={[
          ["Name:", "Rajeev Jasti"],
          ["Role:", "Principal Data Engineer"],
          ["Experience:", "8+ Years (Feb 2018 — Present at Nicholas and Company)"],
          ["Location:", "Salt Lake City, UT (Remote)"],
          ["Contact:", CONTACT_EMAIL],
          [
            "Focus:",
            "Enterprise data platforms (OLTP/OLAP), distributed systems, async backend APIs, and Generative AI solutions.",
          ],
        ]}
      />
    ),
  },
  {
    name: "skills",
    summary: "Technologies & frameworks I work with",
    usage: "skills",
    isChip: true,
    run: () => (
      <>
        <Labelled rows={skillGroups} />
        <div className="terminal-tags">
          {skillTags.map((tag) => (
            <span key={tag}>{tag}</span>
          ))}
        </div>
      </>
    ),
  },
  {
    name: "stats",
    summary: "Show headline numbers from this page",
    usage: "stats",
    run: () => <Columns rows={STATS.map(({ value, suffix, label }) => [value + suffix, label])} />,
  },
  {
    name: "ls",
    summary: "List available sections",
    usage: "ls",
    run: () => (
      <Preformatted className="output-ok">
        {sections()
          .map((id) => `${id}/`)
          .join("    ")}
      </Preformatted>
    ),
  },
  {
    name: "cd",
    summary: "Navigate sections (e.g. cd apps)",
    usage: "cd <section>",
    leads: true,
    complete: (partial) => sections().filter((id) => id.startsWith(partial.toLowerCase())),
    async run([name]) {
      if (!name) return <Line>cd: missing operand. Try 'cd apps', 'cd resume', 'cd contact'</Line>;
      const target = name.toLowerCase();
      if (["..", "~", "/"].includes(target)) {
        await goTo("about");
        return <Line>Navigating to root...</Line>;
      }
      const section = sections().find((id) => id === target);
      if (!section) return <Failure>bash: cd: {target}: No such directory</Failure>;
      await goTo(section);
      return <Line>Navigating to /{section}...</Line>;
    },
  },
  {
    name: "ask",
    summary: "Ask the AI assistant a question",
    usage: "ask <question>",
    isChip: true,
    leads: true,
    async run(words) {
      if (!words.length) return <Line>ask: missing question. Try 'ask what is your Kafka experience?'</Line>;
      const question = words.join(" ").slice(0, 500);
      await goTo("ai");
      if (!askAssistant(question)) return <Failure>ask: the assistant is not available on this page.</Failure>;
      return <Line>Routing to the assistant: "{question}"</Line>;
    },
  },
  {
    name: "ai",
    summary: "Open the AI assistant",
    usage: "ai",
    leads: true,
    async run() {
      await goTo("ai");
      return <Line>Initializing neural interface... Redirecting to AI portal.</Line>;
    },
  },
  {
    name: "wget",
    summary: "Download files (e.g. wget resume)",
    usage: "wget <file>",
    complete: (partial) => ["resume"].filter((file) => file.startsWith(partial.toLowerCase())),
    run([name]) {
      if (!name) return <Line>wget: missing URL</Line>;
      const target = name.toLowerCase();
      if (target !== "resume" && !target.includes("pdf")) {
        return <Failure>wget: unable to resolve host address '{target}'</Failure>;
      }
      download(RESUME_PDF, RESUME_FILENAME);
      return (
        <>
          <Line>Resolving resume... connected.</Line>
          <Line>Downloading '{RESUME_FILENAME}'...</Line>
        </>
      );
    },
  },
  {
    name: "calc",
    summary: "Evaluate a math expression",
    usage: "calc <expression>",
    run(words) {
      if (!words.length) return <Line>calc: missing expression. Try 'calc 5 * 10'</Line>;
      const expression = words.join(" ");
      if (expression.length > 120) return <Failure>calc: expression is too long</Failure>;
      if (!/^[\d+\-*/().\s]+$/.test(expression)) {
        return <Failure>calc: invalid characters in expression. Only numbers and basic operators are allowed.</Failure>;
      }
      const result = calculate(expression);
      return Number.isFinite(result) ? <Line>{String(result)}</Line> : <Failure>calc: invalid expression</Failure>;
    },
  },
  {
    name: "echo",
    summary: "Print given arguments",
    usage: "echo <text>",
    run: (words) => <Line>{words.join(" ")}</Line>,
  },
  {
    name: "cowsay",
    summary: "Make the cow say something",
    usage: "cowsay <text>",
    run: (words) => <Preformatted>{cow(words.join(" "))}</Preformatted>,
  },
  {
    name: "fortune",
    summary: "Random wisdom",
    usage: "fortune",
    isChip: true,
    run: () => <Line style={{ fontStyle: "italic" }}>{FORTUNES[Math.floor(Math.random() * FORTUNES.length)]}</Line>,
  },
  {
    name: "history",
    summary: "Show command history",
    usage: "history",
    run: () => (
      <Preformatted>
        {pastLines()
          .map((line, index) => `  ${index + 1}  ${line}`)
          .join("\n")}
      </Preformatted>
    ),
  },
  {
    name: "matrix",
    summary: "Toggle Hacker Mode",
    usage: "matrix",
    run: () => (
      <Line>
        {toggleMatrix() ? "Wake up, Neo... The Matrix has you." : "Matrix mode disabled. Returning to reality."}
      </Line>
    ),
  },
  {
    name: "shortcuts",
    summary: "Show keyboard shortcuts",
    usage: "shortcuts",
    // Going to the terminal would close what this opens.
    leads: true,
    run() {
      openShortcuts();
      return <Line>Opening keyboard shortcuts...</Line>;
    },
  },
  {
    name: "theme",
    summary: "Toggle dark/light theme",
    usage: "theme",
    run: () => <Line>Theme switched to {toggleTheme()} mode.</Line>,
  },
  {
    name: "date",
    summary: "Print current date and time",
    usage: "date",
    run: () => <Line>{new Date().toString()}</Line>,
  },
  {
    name: "clear",
    summary: "Clear the terminal",
    usage: "clear",
    run() {
      clearLog();
      return null;
    },
  },
  {
    name: "sudo",
    summary: "Elevate privileges",
    usage: "sudo <command>",
    isHidden: true,
    run: () => <Failure>rjasti is not in the sudoers file. This incident will be reported.</Failure>,
  },
];

export const LISTED_COMMANDS = COMMANDS.filter((command) => !command.isHidden);
export const commandNames = (): string[] => LISTED_COMMANDS.map(({ name }) => name);
export const findCommand = (name: string): Command | undefined =>
  COMMANDS.find((command) => command.name === name.toLowerCase());
