import { useEffect, useState } from "react";
import { momentOf, readTime } from "@/engines/crypto/time.ts";
import { useIsHydrated } from "@/shell/hydrated.ts";
import styles from "./bench.module.css";
import { Card, Row, Verdict } from "./parts.tsx";
import type { SetTyped, Typed } from "./typed.ts";

/** The time, once a second, on the second, while the page can be seen. */
function useClock(): number | null {
  const isHydrated = useIsHydrated();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "visible") return;
      setNow(Date.now());
      timer = window.setTimeout(tick, 1000 - (Date.now() % 1000));
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return isHydrated ? now : null;
}

const READ_AS = { seconds: "Read as Unix seconds", milliseconds: "Read as Unix milliseconds", date: "Read as a date" };

export function Time({ typed, setTyped }: { typed: Typed; setTyped: SetTyped }) {
  const now = useClock();
  const clock = now === null ? null : momentOf(now, now);
  const isEmpty = !typed.time.trim();
  const reading = now !== null && !isEmpty ? readTime(typed.time, now) : null;
  const shown = reading?.valid ? reading : null;

  return (
    <div className={styles.bench}>
      <div className={styles.column}>
        <Card
          id="moment"
          title="A time or a date"
          aside={
            <button
              type="button"
              className={styles.button}
              onClick={() => setTyped({ time: String(Math.floor(Date.now() / 1000)) })}
            >
              Now
            </button>
          }
        >
          <input
            className={styles.input}
            data-main-input=""
            data-size="large"
            value={typed.time}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            aria-labelledby="moment"
            placeholder="1700000000"
            onChange={(event) => setTyped({ time: event.target.value })}
          />
          {reading && !reading.valid ? (
            <Verdict state="bad">{reading.error}</Verdict>
          ) : (
            <Verdict state="plain" passing={shown ? `, ${shown.relative}` : undefined}>
              {shown ? READ_AS[shown.readAs] : "Unix seconds, milliseconds, or a date such as 2026-09-10T12:00:00Z."}
            </Verdict>
          )}
        </Card>
        <Card id="clock" title="Right now" className={styles.rows}>
          <dl>
            <Row label="Seconds" value={clock && String(clock.seconds)} />
            <Row label="Milliseconds" value={clock && String(clock.ms)} />
            <Row label="UTC" value={clock?.utc ?? null} />
            <Row label="Here" value={clock?.local ?? null} isProse />
          </dl>
        </Card>
      </div>
      <div className={styles.wide}>
        <Card id="converted" title="The same moment" className={styles.rows}>
          {shown ? (
            <dl>
              <Row label="ISO 8601" value={shown.iso} />
              <Row label="Here" value={shown.local} isProse />
              <Row label="UTC" value={shown.utc} />
              <Row label="Seconds" value={String(shown.seconds)} />
              <Row label="Milliseconds" value={String(shown.ms)} />
              <Row label="From now" value={shown.relative} isProse />
            </dl>
          ) : (
            <p className={styles.empty}>
              {isEmpty ? "Type a time to see it written every way." : "Nothing to show yet."}
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
