import { useEffect, useMemo, useState } from "react";
import { checkSignature, decodeJwt, type SignatureCheck, type Token } from "@/engines/crypto/jwt.ts";
import { CopyButton, notify } from "@/shell/notes.tsx";
import styles from "./bench.module.css";
import { Card, Choice, Verdict } from "./parts.tsx";
import type { SetTyped, Typed } from "./typed.ts";

/** The example of RFC 7515, appendix A.1, with the key it was signed with. */
const EXAMPLE = {
  token:
    "eyJ0eXAiOiJKV1QiLA0KICJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
  tokenKey: "AyM1SysPpbyDfgZld3umj1qzKObwVMkoqQ-EstJQLr_T-1qS0gZH75aKtMN3Yj0iPS4hcgUuTwjAzZr1Z9CAow",
  tokenKeyForm: "base64",
} as const;

function saysOf(check: SignatureCheck): { state: "good" | "bad" | "plain"; text: string } {
  switch (check.state) {
    case "match":
      return { state: "good", text: "This key made the signature, and the token has not been changed since." };
    case "different":
      return { state: "bad", text: "This key did not make the signature, or the token was changed after it." };
    case "unreadable key":
      return { state: "bad", text: `The key is not Base64. ${check.reason}` };
    case "unsigned":
      return { state: "bad", text: "The token says it has no signature. Anyone could have written it." };
    case "unsupported":
      return {
        state: "plain",
        text: `${check.alg || "This token"} is not signed with a shared key, so it cannot be checked here. HS256, HS384 and HS512 can.`,
      };
    case "waiting":
      return {
        state: "plain",
        text: "Not checked. Until it is, treat what the token says as a claim and not as proof.",
      };
  }
}

function useSignature(token: Token | null, key: string, form: "text" | "base64"): SignatureCheck {
  const [check, setCheck] = useState<SignatureCheck>({ state: "waiting" });
  useEffect(() => {
    if (!token) return;
    let isCurrent = true;
    void checkSignature(token, key, form).then((next) => isCurrent && setCheck(next));
    return () => void (isCurrent = false);
  }, [token, key, form]);
  return check;
}

function validity({ isExpired, isTooEarly, claims }: Token): { state: "good" | "bad" | "plain"; text: string } {
  const when = (key: string) => claims.find((claim) => claim.key === key)?.relative ?? "";
  if (isExpired) return { state: "bad", text: `Expired ${when("exp")}` };
  if (isTooEarly) return { state: "bad", text: `Not valid yet: starts ${when("nbf")}` };
  if (isExpired === null) return { state: "plain", text: "It does not say when it expires." };
  return { state: "good", text: `Not expired: ends ${when("exp")}` };
}

export function Jwt({ typed, setTyped }: { typed: Typed; setTyped: SetTyped }) {
  const { token: input, tokenKey, tokenKeyForm } = typed;
  const reading = useMemo(() => decodeJwt(input), [input]);
  const token = reading.valid ? reading : null;
  const check = saysOf(useSignature(token, tokenKey, tokenKeyForm));
  const time = token && validity(token);

  return (
    <div className={styles.bench}>
      <div className={styles.column}>
        <Card
          id="token"
          title="Token"
          aside={
            input ? (
              <button
                type="button"
                className={styles.button}
                onClick={() => {
                  setTyped({ token: "", tokenKey: "" });
                  notify("Cleared", () => setTyped({ token: input, tokenKey }));
                }}
              >
                Clear
              </button>
            ) : (
              <button type="button" className={styles.button} onClick={() => setTyped(EXAMPLE)}>
                Example
              </button>
            )
          }
        >
          <textarea
            className={styles.text}
            data-main-input=""
            data-size="small"
            rows={6}
            value={input}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            aria-labelledby="token"
            placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9…"
            onChange={(event) => setTyped({ token: event.target.value })}
          />
          {!reading.valid ? (
            <Verdict state={input ? "bad" : "plain"}>{reading.error}</Verdict>
          ) : (
            time && <Verdict state={time.state}>{time.text}</Verdict>
          )}
        </Card>

        <Card
          id="signature"
          title="Check its signature"
          aside={
            <Choice
              label="How the key is written"
              options={[
                { value: "text", label: "Text" },
                { value: "base64", label: "Base64" },
              ]}
              value={tokenKeyForm}
              onChange={(value) => setTyped({ tokenKeyForm: value })}
            />
          }
        >
          <input
            className={styles.input}
            value={tokenKey}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            aria-label="Shared key of the token"
            placeholder="Shared key"
            onChange={(event) => setTyped({ tokenKey: event.target.value })}
          />
          {token && <Verdict state={check.state}>{check.text}</Verdict>}
          <p className={styles.hint}>
            The key is never stored and never sent. A signature that matches proves who made the token only if nobody
            else has the key.
          </p>
        </Card>
      </div>

      <div className={styles.wide}>
        <Card
          id="claims"
          title="What it says"
          className={styles.rows}
          aside={token && <span>{token.alg || "No algorithm"}</span>}
        >
          {token ? (
            token.claims.length ? (
              <table className={styles.claims} aria-labelledby="claims">
                <thead>
                  <tr>
                    <th scope="col">Claim</th>
                    <th scope="col">Value</th>
                    <th scope="col">When</th>
                  </tr>
                </thead>
                <tbody>
                  {token.claims.map(({ key, label, value, relative }) => (
                    <tr key={key}>
                      <th scope="row">
                        <code>{key}</code>
                        {label && <span>{label}</span>}
                      </th>
                      <td>{value}</td>
                      <td>{relative ?? "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className={styles.empty}>The payload is empty.</p>
            )
          ) : (
            <p className={styles.empty}>
              {input
                ? "Nothing to show until the token can be read."
                : "Paste a token to see its claims, or open the example."}
            </p>
          )}
        </Card>
        {token && (
          <div className={styles.pair}>
            <Json title="Header" id="header" value={token.header} />
            <Json title="Payload" id="payload" value={token.payload} />
          </div>
        )}
      </div>
    </div>
  );
}

function Json({ title, id, value }: { title: string; id: string; value: Record<string, unknown> }) {
  const text = JSON.stringify(value, null, 2);
  return (
    <Card id={id} title={title} aside={<CopyButton className={styles.iconButton} text={text} what={title} />}>
      <pre className={styles.json} tabIndex={0} aria-labelledby={id}>
        {text}
      </pre>
    </Card>
  );
}
