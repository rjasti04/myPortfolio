// The replaced page's tests (frontend/tests/crypto-*.test.js, until 2026-12-30), then what these add.
import { readAll, FORMATS, statsOf, type FormatId } from "@/engines/crypto/formats.ts";
import { digest, digestAll, HASHES, hmac, matchDigest, normalizeDigest } from "@/engines/crypto/digests.ts";
import {
  BATCHES,
  CHAR_SETS,
  entropyBits,
  generate,
  LENGTH,
  password,
  timeOfUuidV7,
  uuidV4,
  uuidV7,
} from "@/engines/crypto/generate.ts";
import { checkSignature, decodeJwt, describeClaims, type Token } from "@/engines/crypto/jwt.ts";
import { recognise } from "@/engines/crypto/recognise.ts";
import { readShare, SHARE_DEFAULTS, shareSearch } from "@/engines/crypto/share.ts";
import { readTime, relativeTime } from "@/engines/crypto/time.ts";
import { createHmac } from "node:crypto";

const format = (id: FormatId) => FORMATS.find((entry) => entry.id === id)!;

describe("encodings", () => {
  const TEXTS = [
    "Hello World!",
    "Rajeev Jasti's Portfolio",
    "🚀 Modern Web Cryptography & Encoders 🔐",
    "!@#$%^&*()_+-=[]{}|;':\",./<>?",
    "Multiline\nText\r\nWith\tTabs",
    "Renée Ångström 日本語",
    "",
  ];

  test.each(FORMATS.map(({ id }) => id))("%s reads back what it wrote", (id) => {
    for (const text of TEXTS) expect(format(id).decode(format(id).encode(text))).toBe(text);
  });

  test("each writes what it should", () => {
    expect(format("base64").encode("Hello, Ada ✓?>")).toBe(Buffer.from("Hello, Ada ✓?>").toString("base64"));
    expect(format("base64url").encode("Hello, Ada ✓?>")).toBe(Buffer.from("Hello, Ada ✓?>").toString("base64url"));
    expect(format("hex").encode("Crypto 2026")).toBe("43727970746f2032303236");
    expect(format("hex").encode("Crypto", { isSpaced: true, isUppercase: true })).toBe("43 72 79 70 74 6F");
    expect(format("url").encode("test value&symbols=100%")).toBe("test%20value%26symbols%3D100%25");
    expect(format("html").encode("<script>alert(\"XSS & 'security'\");</script>")).toBe(
      "&lt;script&gt;alert(&quot;XSS &amp; &#39;security&#39;&quot;);&lt;/script&gt;",
    );
    expect(format("binary").encode("Web")).toBe("01010111 01100101 01100010");
  });

  test("a text too long to pass as arguments still encodes", () => {
    const long = "é".repeat(200_000);
    expect(format("base64").decode(format("base64").encode(long))).toBe(long);
  });

  test("reading is forgiving about how bytes are written", () => {
    for (const hex of ["48 69", "48:69", "0x48, 0x69", "\\x48\\x69", "4869"])
      expect(format("hex").decode(hex)).toBe("Hi");
    expect(format("base64").decode("SGVs\nbG8")).toBe("Hello");
    expect(format("base64").decode("data:text/plain;base64,SGVsbG8=")).toBe("Hello");
    expect(format("url").decode("hello+world%21")).toBe("hello world!");
    expect(format("html").decode("&#65;&#x42;&#X43; &apos;&amp;lt;")).toBe("ABC '&lt;");
  });

  test("a character reference past the end of Unicode is left as it is", () => {
    expect(format("html").decode("&#x110000; &bogus;")).toBe("&#x110000; &bogus;");
  });

  test("half an emoji, left by a cut-off paste, does not break the URL row", () => {
    expect(format("url").encode("a\ud83d")).toBe("a%EF%BF%BD");
  });

  test("what cannot be read says why", () => {
    const why = (text: string) => Object.fromEntries(readAll(text).map(({ id, reason }) => [id, reason]));
    expect(why("abc")).toMatchObject({
      hex: "Hex comes in pairs, and this has an odd number of digits.",
      url: "No % codes in it.",
      html: "No character references in it.",
      binary: "“a” is not a 0 or a 1.",
    });
    expect(why("Hello there").hex).toBe("“H” is not a hex digit.");
    expect(why("SGVs!").base64).toBe("“!” is not a Base64 character.");
    expect(why("SGVsb").base64).toBe("One character too many, or some are missing.");
    expect(why("%zz").url).toMatch(/not followed by two hex digits/);
    expect(why("/w==").base64).toBe("It decodes to 1 byte that is not text.");
  });

  test("characters are counted as people do, bytes as UTF-8 does", () => {
    expect(statsOf("né🚀\n")).toEqual({ characters: 4, bytes: 8, lines: 2 });
    expect(statsOf("")).toEqual({ characters: 0, bytes: 0, lines: 0 });
  });
});

describe("digests", () => {
  const HELLO = {
    "SHA-256": "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
    "SHA-512":
      "309ecc489c12d6eb4cc40f50c902f2b4d0ed77ee511a7c7a9bcd3ca86d4cd86f989dd35bc5ff499670da34255b45b0cfd830e81f605dcf7dc5542e93ae9cd76f",
    "SHA-1": "2aae6c35c94fcfb415dbe95f408b9ce91ee846ed",
  };

  test("the published digests come out, for a text and for nothing", async () => {
    const all = await digestAll("hello world");
    expect(Object.fromEntries(all.map(({ hash, hex }) => [hash, hex]))).toEqual(HELLO);
    expect((await digest("", "SHA-256")).hex).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect((await digest("", "SHA-1")).hex).toBe("da39a3ee5e6b4b0d3255bfef95601890afd80709");
  });

  test("HMAC gives RFC 4231's and RFC 2202's answers (test case 2)", async () => {
    const mac = async (hash: (typeof HASHES)[number]) => (await hmac("what do ya want for nothing?", "Jefe", hash)).hex;
    expect(await mac("SHA-256")).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    expect(await mac("SHA-512")).toBe(
      "164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea250554" +
        "9758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737",
    );
    expect(await mac("SHA-1")).toBe("effcdf6ae5eb2fa2d27416d5f184df9c259a7c79");
  });

  test("HMAC with an empty key is still HMAC", async () => {
    expect((await hmac("text", "", "SHA-256")).hex).toBe(createHmac("sha256", "").update("text").digest("hex"));
  });

  test("a pasted digest is found however it was written", async () => {
    const digests = await digestAll("hello world");
    const base64 = Buffer.from(HELLO["SHA-256"], "hex").toString("base64");
    const spaced = HELLO["SHA-1"].toUpperCase().match(/../g)!.join(":");
    for (const pasted of [
      HELLO["SHA-256"],
      ` ${HELLO["SHA-256"].toUpperCase()} `,
      `sha256=${HELLO["SHA-256"]}`,
      base64,
      `sha256-${base64}`,
    ]) {
      expect(matchDigest(pasted, digests, null), pasted).toEqual({ state: "match", name: "SHA-256" });
    }
    expect(matchDigest(spaced, digests, null)).toEqual({ state: "match", name: "SHA-1" });
  });

  test("a webhook signature is matched against the HMAC", async () => {
    const digests = await digestAll("payload");
    const keyed = await hmac("payload", "secret", "SHA-256");
    expect(matchDigest(`sha256=${keyed.hex}`, digests, keyed)).toEqual({ state: "match", name: "HMAC with SHA-256" });
    expect(matchDigest(`sha256=${keyed.hex}`, digests, null)).toEqual({ state: "different", names: ["SHA-256"] });
  });

  test("a digest of something else is different, and a text is not a digest", async () => {
    const digests = await digestAll("hello world");
    expect(matchDigest("a".repeat(128), digests, null)).toEqual({ state: "different", names: ["SHA-512"] });
    expect(matchDigest("hello world", digests, null)).toEqual({ state: "unreadable" });
    expect(matchDigest(HELLO["SHA-256"].slice(1), digests, null)).toEqual({ state: "unreadable" });
    expect(matchDigest("  ", digests, null)).toEqual({ state: "empty" });
    expect(normalizeDigest("d41d8cd98f00b204e9800998ecf8427e")).toBeNull();
  });
});

describe("generators", () => {
  const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const sets = ["upper", "lower", "digits", "symbols"] as const;

  test("UUIDs have their version and variant, and v7 its time", () => {
    for (let i = 0; i < 50; i += 1) expect(uuidV4()).toMatch(V4);
    const now = Date.now();
    expect(uuidV7(now)).toMatch(V7);
    expect(timeOfUuidV7(uuidV7(now))).toBe(now);
    expect(timeOfUuidV7(uuidV4())).toBeNull();
    // RFC 9562's own example.
    expect(timeOfUuidV7("017F22E2-79B0-7CC3-98C4-DC0C0C07398F")).toBe(1645557742000);
  });

  test("UUID v7 sorts by when it was made, and a batch comes out in order", () => {
    const ids = Array.from({ length: 5 }, (_, i) => uuidV7(1_700_000_000_000 + i));
    expect([...ids].sort()).toEqual(ids);
    const batch = generate({ kind: "uuidv7", count: 25, length: 32, sets });
    expect([...batch].sort()).toEqual(batch);
  });

  test("tokens have the length and the characters asked for", () => {
    for (const length of [LENGTH.min, 7, 32, LENGTH.max]) {
      expect(generate({ kind: "hex", count: 1, length, sets })[0]).toMatch(new RegExp(`^[0-9a-f]{${length}}$`));
      expect(generate({ kind: "base64url", count: 1, length, sets })[0]).toMatch(new RegExp(`^[\\w-]{${length}}$`));
      expect(password(length, sets)).toHaveLength(length);
    }
  });

  test("a password has a character from each set kept, and none from the others", () => {
    for (let i = 0; i < 100; i += 1) {
      const all = password(LENGTH.min, sets);
      for (const set of sets)
        expect(
          [...all].some((char) => CHAR_SETS[set].characters.includes(char)),
          all,
        ).toBe(true);
      expect(password(12, ["digits"])).toMatch(/^\d{12}$/);
      expect(password(12, [])).toMatch(/^[a-z\d]{12}$/);
    }
  });

  test("a batch has as many as asked, all different", () => {
    for (const count of BATCHES) {
      expect(new Set(generate({ kind: "password", count, length: 32, sets })).size).toBe(count);
    }
  });

  test("the bits of chance are counted", () => {
    expect(entropyBits({ kind: "hex", length: 32, sets })).toBe(128);
    expect(entropyBits({ kind: "base64url", length: 32, sets })).toBe(192);
    expect(entropyBits({ kind: "password", length: 10, sets: ["digits"] })).toBe(33);
  });
});

const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = (header: object, payload: object, signature = "not-a-real-signature") =>
  `${encoded(header)}.${encoded(payload)}.${signature}`;
const signedToken = (alg: string, hash: string, key: string | Buffer, payload: object = { sub: "ada" }) => {
  const body = `${encoded({ alg, typ: "JWT" })}.${encoded(payload)}`;
  return `${body}.${createHmac(hash, key).update(body).digest("base64url")}`;
};
const read = (text: string, now?: number): Token => {
  const result = decodeJwt(text, now);
  if (!result.valid) throw new Error(result.error);
  return result;
};

/** RFC 7515, appendix A.1: the token and its key. RFC 7519 uses the same one. */
const RFC_TOKEN =
  "eyJ0eXAiOiJKV1QiLA0KICJhbGciOiJIUzI1NiJ9." +
  "eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ." +
  "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const RFC_KEY = "AyM1SysPpbyDfgZld3umj1qzKObwVMkoqQ-EstJQLr_T-1qS0gZH75aKtMN3Yj0iPS4hcgUuTwjAzZr1Z9CAow";

describe("JSON Web Tokens", () => {
  test("the RFC's example is read", () => {
    const { header, payload, alg } = read(RFC_TOKEN, Date.parse("2011-03-22T18:43:00Z"));
    expect(header).toEqual({ typ: "JWT", alg: "HS256" });
    expect(payload).toMatchObject({ iss: "joe", "http://example.com/is_root": true });
    expect(alg).toBe("HS256");
  });

  test("exp is seconds, and says how far off it is both ways", () => {
    const now = Date.parse("2026-09-22T12:00:00Z");
    const claim = (exp: number) => read(token({ alg: "HS256" }, { exp }), now);
    expect(claim(now / 1000 + 60).claims[0]).toMatchObject({
      value: "2026-09-22T12:01:00.000Z",
      relative: "in 1 minute",
    });
    expect(claim(now / 1000 - 3600).isExpired).toBe(true);
    expect(claim(now / 1000 + 3600).isExpired).toBe(false);
    expect(read(token({ alg: "HS256" }, { sub: "abc" }), now).isExpired).toBeNull();
    expect(read(token({ alg: "HS256" }, { nbf: now / 1000 + 60 }), now).isTooEarly).toBe(true);
  });

  test("claims are named when they are registered, and written out when they are not text", () => {
    const rows = describeClaims({ iss: "me", custom: "mine", scope: { read: true }, constructor: 1, exp: 1e20 });
    expect(rows.map(({ label, value }) => [label, value])).toEqual([
      ["Issuer", "me"],
      [null, "mine"],
      [null, '{"read":true}'],
      [null, "1"],
      ["Expires at", "100000000000000000000"],
    ]);
  });

  test("a broken token is a sentence, never an exception", () => {
    for (const bad of ["", "   ", "not-a-token", "a.b", "a.b.c.d", "!!!.!!!.x", `${encoded(null)}.${encoded({})}.x`]) {
      const result = decodeJwt(bad);
      expect(result, bad).toMatchObject({ valid: false, error: expect.stringMatching(/\w/) });
    }
    expect(decodeJwt("a.b")).toMatchObject({ error: "A JWT has three dot-separated parts; this has 2." });
    expect(decodeJwt(`${encoded({ alg: "none" })}.${encoded("text")}.x`)).toMatchObject({
      error: expect.stringContaining("not a JSON object"),
    });
  });

  test("names outside ASCII, and a copied Authorization header, are read", () => {
    expect(read(token({ alg: "HS256" }, { name: "Renée Ångström" })).payload.name).toBe("Renée Ångström");
    expect(read(`Authorization: Bearer ${RFC_TOKEN}`).payload.iss).toBe("joe");
  });

  test("the RFC's signature is checked with the RFC's key, and with no other", async () => {
    expect(await checkSignature(read(RFC_TOKEN), RFC_KEY, "base64")).toEqual({ state: "match" });
    expect(await checkSignature(read(RFC_TOKEN), RFC_KEY, "text")).toEqual({ state: "different" });
  });

  test.each([
    ["HS256", "sha256"],
    ["HS384", "sha384"],
    ["HS512", "sha512"],
  ])("%s is checked with a key typed as text", async (alg, hash) => {
    const good = read(signedToken(alg, hash, "a shared secret"));
    expect(await checkSignature(good, "a shared secret", "text")).toEqual({ state: "match" });
    expect(await checkSignature(good, "another secret", "text")).toEqual({ state: "different" });
  });

  test("a changed payload no longer matches", async () => {
    const [head, , signature] = signedToken("HS256", "sha256", "key").split(".");
    const forged = read(`${head}.${encoded({ sub: "eve" })}.${signature}`);
    expect(await checkSignature(forged, "key", "text")).toEqual({ state: "different" });
  });

  test("a signature written another way is not the one that was made", async () => {
    const good = signedToken("HS256", "sha256", "key");
    const last = good.at(-1)!;
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    // 32 bytes leave two bits of the last character unused.
    const sibling = alphabet[alphabet.indexOf(last) + 1]!;
    for (const changed of [`${good}=`, good.slice(0, -4) + "\n" + good.slice(-4), good.slice(0, -1) + sibling]) {
      expect(await checkSignature(read(changed), "key", "text"), changed).toEqual({ state: "different" });
    }
  });

  test("what cannot be checked says so, and an unsigned token is never a match", async () => {
    const check = (header: object, key = "key", form: "text" | "base64" = "text") =>
      checkSignature(read(token(header, {}, "")), key, form);
    expect(await check({ alg: "none" })).toEqual({ state: "unsigned" });
    expect(await check({ alg: "NONE" })).toEqual({ state: "unsigned" });
    expect(await check({ alg: "RS256" })).toEqual({ state: "unsupported", alg: "RS256" });
    expect(await check({ alg: "constructor" })).toEqual({ state: "unsupported", alg: "constructor" });
    expect(await check({ alg: 5 })).toEqual({ state: "unsupported", alg: "" });
    expect(await check({ alg: "HS256" }, "")).toEqual({ state: "waiting" });
    expect(await check({ alg: "HS256" })).toEqual({ state: "different" });
    expect(await check({ alg: "HS256" }, "not base64!", "base64")).toMatchObject({ state: "unreadable key" });
  });
});

describe("time", () => {
  test("seconds, milliseconds and dates are told apart", () => {
    const iso = "2023-11-14T22:13:20.000Z";
    expect(readTime("1700000000")).toMatchObject({ readAs: "seconds", iso, ms: 1_700_000_000_000 });
    expect(readTime(" 1700000000000 ")).toMatchObject({ readAs: "milliseconds", iso, seconds: 1_700_000_000 });
    expect(readTime("2026-09-10T12:00:00Z")).toMatchObject({ readAs: "date", seconds: 1_789_041_600 });
    expect(readTime("-1")).toMatchObject({ readAs: "seconds", iso: "1969-12-31T23:59:59.000Z" });
    expect(readTime("0")).toMatchObject({ iso: "1970-01-01T00:00:00.000Z" });
  });

  test("what is not a time says so", () => {
    for (const bad of ["", "not a date", "99999999999999999999"]) expect(readTime(bad).valid, bad).toBe(false);
  });

  test("distances read as people say them", () => {
    const now = 1_700_000_000_000;
    const say = (seconds: number) => relativeTime(now + seconds * 1000, now);
    expect([2, -3, -60, -120, -3600, -86400, 60, 7200, 172800].map(say)).toEqual([
      "just now",
      "just now",
      "1 minute ago",
      "2 minutes ago",
      "1 hour ago",
      "1 day ago",
      "in 1 minute",
      "in 2 hours",
      "in 2 days",
    ]);
  });
});

test("a pasted text is recognised by what it is, and ordinary writing is not", () => {
  const now = Date.parse("2026-12-30T00:00:00Z");
  const seen = (text: string) => recognise(text, now);
  expect(seen(RFC_TOKEN)).toBe("jwt");
  expect(seen("1700000000")).toBe("time");
  expect(seen("1700000000000")).toBe("time");
  expect(seen("a".repeat(64))).toBe("digest");
  expect(seen("48 65 6c 6c 6f 20 41 64 61")).toBe("hex");
  expect(seen("SGVsbG8sIHdvcmxkIQ==")).toBe("base64");
  expect(seen("a%20b%26c%3Dd")).toBe("url");
  for (const plain of [
    "",
    "Hello",
    "password",
    "Hello, world. This is text.",
    "deployments",
    "0123456789",
    "100% of it",
  ]) {
    expect(seen(plain), plain).toBeNull();
  }
});

describe("share links", () => {
  test("the settings go there and back, and in the live page's own form", () => {
    const settings = { format: "hex", kind: "password", count: 10, length: 48 } as const;
    expect(shareSearch(settings)).toBe("?format=hex&gen=password&batch=10&len=48");
    expect(readShare(shareSearch(settings))).toEqual(settings);
    // A format that nobody chose is not pointed out to whoever opens the link.
    expect(shareSearch(SHARE_DEFAULTS)).toBe("?gen=uuidv7&batch=1&len=32");
    expect(readShare("")).toEqual({});
    expect(SHARE_DEFAULTS).toEqual({ format: "base64", kind: "uuidv7", count: 1, length: 32 });
  });

  test("a value the page does not offer is dropped", () => {
    expect(readShare("?format=rot13&gen=md5&batch=1000&len=129")).toEqual({});
    expect(readShare("?len=5&batch=&format=__proto__")).toEqual({});
    expect(readShare("?len=12.5")).toEqual({});
    expect(readShare("?len=128")).toEqual({ length: 128 });
  });
});
