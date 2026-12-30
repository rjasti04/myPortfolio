/** What the page does and where it stops. The limits are the ones it has always stated, but for the two that were lifted. */
export function About() {
  return (
    <>
      <p>
        Every transform on this page runs in this tab. The document declares <code>connect-src 'none'</code>, so it
        cannot make a network request even if something in it tried to — no upload, no fetch, no analytics. That is the
        point of it: people paste API keys, session tokens and customer records into encoders, and sending any of that
        to someone else’s server is a poor trade.
      </p>

      <h3>Digests</h3>
      <p>
        SHA-256, SHA-512 and SHA-1 come from <code>crypto.subtle.digest</code> — the browser’s own implementation, not a
        bundled copy of one. A text is read as UTF-8. A file is read as it is, so its digest is the one published beside
        a download.
      </p>
      <p>
        SHA-1 is here because real systems still emit it, and it is collision-broken: do not use it to decide whether
        two things are the same. <strong>HMAC</strong> answers a different question from the three above — not “what is
        the fingerprint of this” but “was this written by someone holding the key” — and is what a webhook signature
        actually asks.
      </p>

      <h3>JSON Web Tokens</h3>
      <p>
        The token is split on <code>.</code>, its first two parts are decoded, and the three time claims (
        <code>exp</code>, <code>iat</code>, <code>nbf</code>) are shown as dates. With the shared key, an HS256, HS384
        or HS512 signature is checked by the browser’s own <code>crypto.subtle.verify</code>. A token that says it has
        no signature is never shown as matching.
      </p>

      <h3>Generators</h3>
      <p>
        UUID v4 and v7, tokens and passwords all draw from <code>crypto.getRandomValues</code>. UUID v7 is RFC 9562’s
        time-ordered form, so a batch sorts into creation order — the property that makes it a better primary key than
        v4.
      </p>

      <h3>Limits</h3>
      <ul>
        <li>5 MB per file. Larger input is refused rather than silently truncated.</li>
        <li>
          No encryption or decryption. This is a workbench for transforms that are reversible by anyone, plus digests
          that are not reversible at all — a page that also held your keys would be a different and much riskier tool.
        </li>
        <li>
          Signatures made with a key pair, such as RS256 and ES256, are not checked. A key you type is gone when you
          leave the page.
        </li>
        <li>
          Only the tab and a few display settings travel in a share link. Nothing you type does — not the plaintext, not
          an HMAC key, not a token.
        </li>
      </ul>
    </>
  );
}
