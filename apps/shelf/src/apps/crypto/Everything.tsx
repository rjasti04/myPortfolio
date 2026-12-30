import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { toBase64, toBase64Url } from "@/engines/crypto/bytes.ts";
import {
  digestAll,
  HASHES,
  hmac,
  matchDigest,
  type Digest,
  type DigestMatch,
  type Hash,
  type Source,
} from "@/engines/crypto/digests.ts";
import { FORMATS, readAll, statsOf, writeHex } from "@/engines/crypto/formats.ts";
import { KINDS } from "@/engines/crypto/generate.ts";
import { recognise, type Recognised } from "@/engines/crypto/recognise.ts";
import { Icon } from "@/shell/Icon.tsx";
import { CopyButton, notify } from "@/shell/notes.tsx";
import styles from "./bench.module.css";
import { Card, Check, Choice, focusOn, Row, SHOWN, Verdict } from "./parts.tsx";
import type { CryptoSettings } from "./state.ts";
import { SAMPLE, type OpenFile, type SetTyped, type Typed } from "./typed.ts";

const LARGEST_FILE = 5 * 1024 * 1024;

const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

const sizeOf = (bytes: number) =>
  bytes < 1024
    ? count(bytes, "byte")
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1024 / 1024).toFixed(2)} MB`;

/** The digests of what is on the page, and its HMAC when there is a key. The last ones stay until the next are ready. */
function useDigests(source: Source, key: string, hash: Hash) {
  const [digests, setDigests] = useState<Digest[]>([]);
  const [keyed, setKeyed] = useState<Digest | null>(null);

  useEffect(() => {
    let isCurrent = true;
    void digestAll(source).then((next) => isCurrent && setDigests(next));
    return () => void (isCurrent = false);
  }, [source]);

  useEffect(() => {
    let isCurrent = true;
    const working = key ? hmac(source, key, hash) : Promise.resolve(null);
    void working.then((next) => isCurrent && setKeyed(next));
    return () => void (isCurrent = false);
  }, [source, key, hash]);

  return { digests, keyed };
}

interface EverythingProps {
  settings: CryptoSettings;
  typed: Typed;
  setTyped: SetTyped;
  onChange: (next: Partial<CryptoSettings>) => void;
}

/** One text, and everything it can be at once. */
export function Everything({ settings, typed, setTyped, onChange }: EverythingProps) {
  const { text, file, mode, hmacKey, hmacHash } = typed;
  const { isUppercase, isSpaced } = settings;
  // Typing stays quick in a long text: the rows follow a moment later.
  const shownText = useDeferredValue(text);
  const source = file ? file.bytes : shownText;
  const { digests, keyed } = useDigests(source, hmacKey, hmacHash);
  const cased = (hex: string) => (isUppercase ? hex.toUpperCase() : hex);
  const isDecoding = mode === "decode" && !file;

  return (
    <div className={styles.everything}>
      <div className={styles.column}>
        <TextCard typed={typed} setTyped={setTyped} onChange={onChange} />
      </div>

      <div className={styles.wide}>
        {isDecoding ? (
          <Readings
            text={shownText}
            onUse={(read) => {
              setTyped({ text: read, mode: "encode" });
              focusOn("mode-encode");
            }}
          />
        ) : (
          <Card
            id="encoded"
            title="Encoded"
            className={styles.rows}
            aside={<Check label="Spaces in hex" isOn={isSpaced} onChange={(isOn) => onChange({ isSpaced: isOn })} />}
          >
            {file ? (
              <FileRows file={file} isUppercase={isUppercase} isSpaced={isSpaced} />
            ) : (
              <dl>
                {FORMATS.map(({ id, label, encode }) => {
                  const write = (from: string) => encode(from, { isSpaced, isUppercase });
                  const isLong = shownText.length > SHOWN;
                  return (
                    <Row
                      key={id}
                      label={label}
                      // The start is enough to show, and all of it is written out when it is copied.
                      value={write(isLong ? shownText.slice(0, SHOWN) : shownText)}
                      full={isLong ? () => write(shownText) : undefined}
                      isMarked={settings.marked === id}
                      onUse={() => {
                        setTyped({ text: write(shownText), mode: "decode" });
                        onChange({ format: id });
                        focusOn("mode-decode");
                      }}
                    />
                  );
                })}
              </dl>
            )}
          </Card>
        )}

        <Card
          id="digests"
          title="Digests"
          className={styles.rows}
          aside={<Check label="Uppercase" isOn={isUppercase} onChange={(isOn) => onChange({ isUppercase: isOn })} />}
        >
          <dl>
            {HASHES.map((hash) => {
              const hex = digests.find((digest) => digest.hash === hash)?.hex;
              return (
                <Row
                  key={hash}
                  label={hash}
                  value={hex ? cased(hex) : null}
                  badge={hash === "SHA-1" ? "Not for security" : undefined}
                />
              );
            })}
          </dl>
        </Card>

        <Card id="new-value" title="Need a new value?">
          <div className={styles.buttons}>
            {KINDS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                className={styles.button}
                onClick={() => {
                  onChange({ tab: "generators", kind: id });
                  focusOn("tab-generators");
                }}
              >
                <Icon name="plus" size={16} />
                {label}
              </button>
            ))}
          </div>
        </Card>
      </div>

      <div className={styles.column}>
        <KeyCard typed={typed} setTyped={setTyped} keyed={keyed} cased={cased} />
        <DigestCard typed={typed} setTyped={setTyped} match={matchDigest(typed.digest, digests, keyed)} />
      </div>
    </div>
  );
}

const SUGGESTIONS: Record<Recognised, { says: string; action: string }> = {
  jwt: { says: "This looks like a JSON Web Token.", action: "Read it" },
  time: { says: "This looks like a Unix time.", action: "Read it as a date" },
  digest: { says: "This looks like a digest.", action: "Check it against a text" },
  hex: { says: "This looks like hex.", action: "Decode it" },
  base64: { says: "This looks like Base64.", action: "Decode it" },
  url: { says: "This looks percent-encoded.", action: "Decode it" },
};

function TextCard({ typed, setTyped, onChange }: Omit<EverythingProps, "settings">) {
  const { text, file, mode } = typed;
  const picker = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState("");
  // Both read all of the text, so they follow the typing.
  const shownText = useDeferredValue(text);
  const stats = useMemo(() => statsOf(shownText), [shownText]);
  const seen = useMemo(() => (mode === "encode" ? recognise(shownText) : null), [shownText, mode]);

  const open = async (chosen: File | undefined) => {
    if (!chosen) return;
    if (chosen.size > LARGEST_FILE) {
      setError(`${chosen.name} is ${sizeOf(chosen.size)}. The limit is 5 MB.`);
      return;
    }
    try {
      const bytes = new Uint8Array(await chosen.arrayBuffer());
      setTyped({ file: { name: chosen.name, type: chosen.type, bytes }, mode: "encode" });
      setError("");
    } catch {
      setError(`${chosen.name} could not be read.`);
    }
  };

  const clear = () => {
    setTyped({ text: "", file: null });
    setError("");
    notify("Cleared", () => setTyped({ text, file }));
  };

  const follow = (what: Recognised) => {
    if (what === "jwt") {
      setTyped({ token: text });
      onChange({ tab: "jwt" });
      focusOn("tab-jwt");
    } else if (what === "time") {
      setTyped({ time: text.trim() });
      onChange({ tab: "time" });
      focusOn("tab-time");
    } else if (what === "digest") {
      setTyped({ digest: text.trim(), text: "" });
      input.current?.focus();
    } else {
      setTyped({ mode: "decode" });
      focusOn("mode-decode");
    }
  };

  return (
    <Card
      id="your-text"
      title={file ? "Your file" : "Your text"}
      aside={
        !file && (
          <Choice
            label="What to do with the text"
            id="mode"
            options={[
              { value: "encode", label: "Encode" },
              { value: "decode", label: "Decode" },
            ]}
            value={mode}
            onChange={(value) => setTyped({ mode: value })}
          />
        )
      }
    >
      <div
        className={styles.drop}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          void open(event.dataTransfer.files[0]);
        }}
      >
        {file ? (
          <p className={styles.file}>
            <Icon name="file" size={28} />
            <span>
              <strong>{file.name}</strong>
              {sizeOf(file.bytes.length)}
              {file.type && `, ${file.type}`}
            </span>
          </p>
        ) : (
          <textarea
            ref={input}
            className={styles.text}
            data-main-input=""
            rows={5}
            value={text}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            aria-labelledby="your-text"
            placeholder={mode === "decode" ? "Paste something encoded" : "Type or paste, or drop a file"}
            // The sample is there to be replaced.
            onFocus={(event) => text === SAMPLE && event.target.select()}
            onChange={(event) => setTyped({ text: event.target.value })}
          />
        )}
      </div>
      {error && (
        <p className={styles.error} role="alert">
          <Icon name="alert" />
          {error}
        </p>
      )}
      {seen && !file && (
        <p className={styles.suggestion}>
          {SUGGESTIONS[seen].says}
          <button type="button" className={styles.button} onClick={() => follow(seen)}>
            {SUGGESTIONS[seen].action}
          </button>
        </p>
      )}
      <div className={styles.foot}>
        <span>
          {file
            ? "Digests are of the file itself."
            : `${count(stats.characters, "character")}, ${count(stats.bytes, "byte")}`}
        </span>
        <input
          ref={picker}
          type="file"
          hidden
          onChange={(event) => {
            void open(event.target.files?.[0]);
            // So that the same file can be opened again.
            event.target.value = "";
          }}
        />
        <button type="button" className={styles.button} onClick={() => picker.current?.click()}>
          <Icon name="file" size={16} />
          Open file
        </button>
        {text || file ? (
          <button type="button" className={styles.button} onClick={clear}>
            Clear
          </button>
        ) : (
          <button type="button" className={styles.button} onClick={() => setTyped({ text: SAMPLE, mode: "encode" })}>
            Sample
          </button>
        )}
      </div>
    </Card>
  );
}

function FileRows({ file, isUppercase, isSpaced }: { file: OpenFile; isUppercase: boolean; isSpaced: boolean }) {
  const { bytes, type } = file;
  const rows: [string, (from: Uint8Array) => string][] = [
    ["Data address", (from) => `data:${type || "application/octet-stream"};base64,${toBase64(from)}`],
    ["Base64", toBase64],
    ["Base64URL", toBase64Url],
    ["Hex", (from) => writeHex(from, { isUppercase, isSpaced })],
  ];
  // The start of the file, in whole groups of three bytes, so that its Base64 is the start of the file's.
  const start = bytes.subarray(0, 1200);
  return (
    <dl>
      {rows.map(([label, write]) => (
        <Row
          key={label}
          label={label}
          value={write(start)}
          full={bytes.length > start.length ? () => write(bytes) : undefined}
        />
      ))}
    </dl>
  );
}

function Readings({ text, onUse }: { text: string; onUse: (text: string) => void }) {
  const readings = useMemo(() => (text ? readAll(text) : []), [text]);
  const works = readings.filter((reading) => reading.text !== null);
  const fails = readings.filter((reading) => reading.text === null);
  return (
    <Card id="decoded" title="Decoded" className={styles.rows} aside={<span>Read every way at once</span>}>
      {!text && <p className={styles.empty}>Paste something encoded to read it.</p>}
      {text && !works.length && (
        <p className={styles.empty}>It cannot be read as any of these. Below is what each one trips over.</p>
      )}
      <dl>
        {works.map(({ id, label, text }) => (
          <Row key={id} label={label} value={text} onUse={() => onUse(text!)} />
        ))}
        {fails.map(({ id, label, reason }) => (
          <div key={id} className={styles.fail}>
            <dt>{label}</dt>
            <dd>{reason}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

interface KeyCardProps {
  typed: Typed;
  setTyped: SetTyped;
  keyed: Digest | null;
  cased: (hex: string) => string;
}

function KeyCard({ typed, setTyped, keyed, cased }: KeyCardProps) {
  return (
    <Card id="sign" title="Sign it with a key">
      <div className={styles.inputs}>
        <input
          className={styles.input}
          value={typed.hmacKey}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          aria-label="Shared key"
          placeholder="Shared key"
          onChange={(event) => setTyped({ hmacKey: event.target.value })}
        />
        <select
          className={styles.select}
          aria-label="HMAC algorithm"
          value={typed.hmacHash}
          onChange={(event) => setTyped({ hmacHash: event.target.value as Hash })}
        >
          {HASHES.map((hash) => (
            <option key={hash}>{hash}</option>
          ))}
        </select>
      </div>
      {typed.hmacKey && keyed && (
        <div className={styles.output}>
          <code>{cased(keyed.hex)}</code>
          <div className={styles.buttons}>
            <CopyButton className={styles.button} text={cased(keyed.hex)} what="HMAC">
              Copy
            </CopyButton>
            <CopyButton className={styles.button} text={keyed.base64} what="HMAC as Base64">
              Copy as Base64
            </CopyButton>
          </div>
        </div>
      )}
      <p className={styles.hint}>This is an HMAC, as webhooks use. The key is never stored and never sent.</p>
    </Card>
  );
}

function saysOf(match: DigestMatch): { state: "good" | "bad" | "plain"; text: string } {
  switch (match.state) {
    case "match":
      return { state: "good", text: `Matches ${match.name}` };
    case "different":
      return { state: "bad", text: `Does not match ${match.names.join(" or ")}` };
    case "unreadable":
      return { state: "plain", text: "That is not a SHA-1, SHA-256 or SHA-512 digest, in hex or Base64." };
    case "waiting":
      return { state: "plain", text: "Working out the digests." };
    case "empty":
      return { state: "plain", text: "Paste one to see which of these it matches." };
  }
}

function DigestCard({ typed, setTyped, match }: { typed: Typed; setTyped: SetTyped; match: DigestMatch }) {
  const { state, text } = saysOf(match);
  return (
    <Card id="check" title="Check a digest">
      <input
        className={styles.input}
        value={typed.digest}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        aria-label="Digest to check"
        placeholder="sha256=…"
        onChange={(event) => setTyped({ digest: event.target.value })}
      />
      <Verdict state={state}>{text}</Verdict>
    </Card>
  );
}
