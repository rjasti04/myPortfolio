import { useId, useMemo, useState, type ReactNode } from "react";
import { FLAGS, PRESETS } from "@/engines/regex/presets.ts";
import {
  MAX_MATCHES,
  MAX_TEXT_LENGTH,
  normalizeFlags,
  tokenizeRegex,
  type RegexMatch,
  type RegexToken,
} from "@/engines/regex/regex.ts";
import { Icon } from "@/shell/Icon.tsx";
import { CopyButton } from "@/shell/notes.tsx";
import styles from "./pattern.module.css";
import type { CronState } from "./state.ts";
import { useSearch } from "./useSearch.ts";

/** How many matches are written out. All of them are marked in the text. */
const LISTED = 100;
/** A longer pattern is not taken apart: that happens on the page, and nobody reads as many parts. */
const LONGEST_EXPLAINED = 2000;

/** The parts of the pattern as they read: letters in a row are one word. */
function readableTokens(pattern: string): RegexToken[] {
  const parts: RegexToken[] = [];
  for (const token of tokenizeRegex(pattern)) {
    const last = parts.at(-1);
    if (token.type !== "tok-literal") {
      parts.push(token);
    } else if (last?.type === "tok-literal") {
      last.text += token.text;
      last.description = `The text “${last.text}”`;
    } else {
      parts.push({ ...token, description: `The text “${token.text}”` });
    }
  }
  return parts;
}

/** The text with its matches marked, laid under the field the text is typed in. */
function marked(text: string, matches: readonly RegexMatch[]): ReactNode[] {
  const parts: ReactNode[] = [];
  let at = 0;
  matches.forEach((match, i) => {
    if (match.endIndex === match.index) return;
    parts.push(text.slice(at, match.index));
    parts.push(<mark key={i}>{match.match}</mark>);
    at = match.endIndex;
  });
  parts.push(text.slice(at));
  return parts;
}

interface PatternProps {
  pattern: string;
  flags: string;
  text: string;
  onChange: (next: Partial<CronState>) => void;
}

export function Pattern({ pattern, flags, text, onChange }: PatternProps) {
  const errorId = useId();
  const [replacement, setReplacement] = useState("");
  const found = useSearch(useMemo(() => ({ pattern, flags, text, replacement }), [pattern, flags, text, replacement]));
  const isExplained = pattern.length <= LONGEST_EXPLAINED;
  const tokens = useMemo(() => (isExplained ? readableTokens(pattern) : []), [pattern, isExplained]);
  const result = found?.result.valid ? found.result : null;
  const matches = useMemo(() => result?.matches ?? [], [result]);
  const searched = found?.question.text ?? text;
  const marks = useMemo(() => marked(searched, matches), [searched, matches]);
  const replaced = found?.replaced ?? null;
  const error = found?.result.valid === false ? found.result.error : null;
  const isBroken = error !== null && !found?.trouble;

  const count =
    matches.length === 1 ? "1 match" : `${matches.length === MAX_MATCHES ? "1,000 or more" : matches.length} matches`;
  const headline = !pattern
    ? "Write a pattern"
    : !found
      ? ""
      : found.trouble
        ? found.trouble
        : isBroken
          ? "Not a pattern yet"
          : matches.length
            ? count
            : "No matches";

  return (
    <div className={styles.pattern}>
      <h2 className={styles.headline} aria-live="polite">
        {headline}
      </h2>

      <div className={styles.entry}>
        <div className={styles.row}>
          <div className={styles.literal}>
            <span aria-hidden="true">/</span>
            <input
              data-main-input=""
              value={pattern}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              placeholder="[a-z0-9_]+@\w+\.\w+"
              aria-label="Regular expression, without the slashes"
              aria-invalid={isBroken}
              aria-describedby={error === null ? undefined : errorId}
              onChange={(event) => onChange({ pattern: event.target.value })}
            />
            <span aria-hidden="true">/{flags}</span>
          </div>
          <CopyButton className={styles.copy} text={pattern && `/${pattern}/${flags}`} what="Pattern with its flags">
            Copy
          </CopyButton>
        </div>
        {error !== null && (
          <p id={errorId} className={styles.error}>
            <Icon name="alert" />
            {error}
          </p>
        )}
        <div className={styles.chips} role="group" aria-label="Flags">
          {FLAGS.map(({ flag, meaning }) => (
            <button
              key={flag}
              type="button"
              className={styles.flag}
              aria-pressed={flags.includes(flag)}
              aria-label={`${flag}: ${meaning}`}
              title={meaning}
              onClick={() =>
                onChange({ flags: flags.includes(flag) ? flags.replace(flag, "") : normalizeFlags(flags + flag) })
              }
            >
              {flag}
            </button>
          ))}
        </div>
        <div className={styles.presets} role="group" aria-label="Patterns to start from">
          <span aria-hidden="true">Start from</span>
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className={styles.chip}
              aria-pressed={pattern === preset.pattern}
              onClick={() => onChange({ pattern: preset.pattern, flags: preset.flags, text: preset.text })}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.sample}>
        <div className={styles.sampleHead}>
          <h3 id={`${errorId}-text`}>Text to search</h3>
          {result && pattern && <span>{result.executionTimeMs} ms</span>}
        </div>
        <div className={styles.sheet}>
          <div className={styles.layers}>
            <div className={styles.marks} aria-hidden="true">
              {marks}
              {/* A last line that is empty has no height of its own. */}
              {"\u200b"}
            </div>
            <textarea
              value={text}
              spellCheck={false}
              aria-labelledby={`${errorId}-text`}
              placeholder="Paste the text to search here."
              onChange={(event) => onChange({ text: event.target.value })}
            />
          </div>
        </div>
        {result?.truncated && (
          <p className={styles.note}>
            Only the first {MAX_TEXT_LENGTH.toLocaleString("en-US")} characters are searched.
          </p>
        )}

        <h3>
          <label htmlFor={`${errorId}-replace`}>Replace each match with</label>
        </h3>
        <div className={styles.replace}>
          <input
            id={`${errorId}-replace`}
            value={replacement}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            placeholder="$1 or $<name> for a group, $& for the match"
            onChange={(event) => setReplacement(event.target.value)}
          />
          {replaced !== null && (
            <>
              <pre tabIndex={0} aria-label="The text with its matches replaced">
                {replaced}
              </pre>
              <CopyButton className={styles.textButton} text={replaced} what="Replaced text">
                Copy the result
              </CopyButton>
            </>
          )}
        </div>
      </div>

      <div className={styles.side}>
        <section aria-labelledby={`${errorId}-matches`}>
          <h3 id={`${errorId}-matches`}>Matches</h3>
          {matches.length ? (
            <ol className={styles.matches}>
              {matches.slice(0, LISTED).map((match, i) => (
                <li key={i}>
                  <code>{match.match || "(empty)"}</code>
                  <span className={styles.where}>
                    {match.index}–{match.endIndex}
                  </span>
                  {match.groups.length > 0 && (
                    <dl>
                      {match.groups.map((group) => (
                        <div key={group.index}>
                          <dt>{group.name ?? `$${group.index}`}</dt>
                          <dd>{group.defined ? group.value || "(empty)" : <i>not in this match</i>}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className={styles.note}>
              {!pattern
                ? "Write a pattern, or start from one above."
                : !found
                  ? ""
                  : found.trouble
                    ? found.trouble === "Too slow to finish" &&
                      "A repeat inside a repeat, as in (a+)+, makes the browser try every way to split the text. Make one of them exact."
                    : isBroken
                      ? "The pattern does not compile yet."
                      : text
                        ? "Nothing in the text fits. Loosen the pattern, or try the i flag."
                        : "Paste a text to search."}
            </p>
          )}
          {matches.length > LISTED && (
            <p className={styles.note}>The first {LISTED} are listed. All of them are marked in the text.</p>
          )}
        </section>

        <section aria-labelledby={`${errorId}-parts`}>
          <h3 id={`${errorId}-parts`}>What the pattern says</h3>
          {!isExplained && (
            <p className={styles.note}>
              A pattern longer than {LONGEST_EXPLAINED.toLocaleString("en-US")} characters is not taken apart.
            </p>
          )}
          <dl className={styles.tokens}>
            {tokens.map((token, i) => (
              <div key={i} data-type={token.type}>
                <dt>{token.text}</dt>
                <dd>{token.description}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </div>
  );
}
