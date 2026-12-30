import { createHash, createHmac } from "node:crypto";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CryptoPage } from "@/apps/crypto/CryptoPage.tsx";
import { address, kept, open } from "./open.tsx";

const text = () => screen.getByRole("textbox", { name: "Your text" });
const type = (value: string, field = text()) => fireEvent.change(field, { target: { value } });
const value = (name: string) => screen.getByRole("textbox", { name: `${name} value` });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const card = (name: string) => within(screen.getByRole("region", { name }));
const sha = (hash: string, of: string | Uint8Array) => createHash(hash).update(of).digest("hex");

describe("everything at once", () => {
  it("writes the text every way, with its digests", async () => {
    open(<CryptoPage />, "/crypto");
    type("é <ok>");
    expect(value("Base64")).toHaveTextContent("w6kgPG9rPg==");
    expect(value("Base64URL")).toHaveTextContent("w6kgPG9rPg");
    expect(value("Hex")).toHaveTextContent("c3a9203c6f6b3e");
    expect(value("URL")).toHaveTextContent("%C3%A9%20%3Cok%3E");
    expect(value("HTML")).toHaveTextContent("é &lt;ok&gt;");
    expect(value("Binary")).toHaveTextContent("11000011 10101001");
    await waitFor(() => expect(value("SHA-256")).toHaveTextContent(sha("sha256", "é <ok>")));
    expect(value("SHA-512")).toHaveTextContent(sha("sha512", "é <ok>"));
    expect(value("SHA-1")).toHaveTextContent(sha("sha1", "é <ok>"));
    expect(screen.getByText("Not for security")).toBeVisible();
    expect(screen.getByText("6 characters, 7 bytes")).toBeVisible();
  });

  it("copies all of a long value, though it shows its start", () => {
    const { copied } = open(<CryptoPage />, "/crypto");
    const long = "€".repeat(9000);
    type(long);
    expect(value("Hex").textContent!.length).toBeLessThan(long.length);
    fireEvent.click(button("Copy Hex"));
    expect(copied).toEqual([Buffer.from(long).toString("hex")]);
  });

  it("keeps how hex is written for the next visit", async () => {
    const { user } = open(<CryptoPage />, "/crypto");
    await user.click(screen.getByRole("checkbox", { name: "Spaces in hex" }));
    await user.click(screen.getByRole("checkbox", { name: "Uppercase" }));
    expect(value("Hex")).toHaveTextContent("68 65 6C 6C 6F");
    await waitFor(() => expect(value("SHA-1")).toHaveTextContent(sha("sha1", "hello world").toUpperCase()));
    expect(JSON.parse(localStorage.getItem("rj-crypto:preferences")!)).toEqual({
      lastTab: "encoders",
      isUppercase: true,
      isSpaced: true,
    });
  });

  it("reads a text every way it can, and says why the others fail", async () => {
    const { user } = open(<CryptoPage />, "/crypto");
    await user.click(button("Decode"));
    type("68 65 6c 6c 6f");
    expect(value("Hex")).toHaveTextContent("hello");
    expect(card("Decoded").getByText("No % codes in it.")).toBeVisible();
    await user.click(button("Use the Hex as the text"));
    expect(text()).toHaveValue("hello");
    expect(button("Encode")).toHaveAttribute("aria-pressed", "true");
    expect(button("Encode")).toHaveFocus();
  });

  it("offers what a pasted text looks like, and switches nothing by itself", async () => {
    const { user } = open(<CryptoPage />, "/crypto");
    type("1700000000");
    expect(address()).toBe("#encoders");
    await user.click(button("Read it as a date"));
    expect(address()).toBe("#time");
    expect(screen.getByRole("tab", { name: "Time" })).toHaveFocus();
    expect(value("ISO 8601")).toHaveTextContent("2023-11-14T22:13:20.000Z");
  });

  it("clears with a way back", async () => {
    const { user } = open(<CryptoPage />, "/crypto");
    type("something long to lose");
    await user.click(button("Clear"));
    expect(text()).toHaveValue("");
    // Something said in the meantime does not take the way back away.
    await user.click(button("Copy link"));
    expect(await screen.findByText("Link copied")).toBeInTheDocument();
    await user.click(button("Undo"));
    expect(text()).toHaveValue("something long to lose");
  });

  it("marks the row a link names", () => {
    open(<CryptoPage />, "/crypto?format=hex#hasher");
    expect(value("Hex").closest("[data-marked]")).not.toBeNull();
    expect(address()).toBe("?format=hex#encoders");
  });
});

describe("a file", () => {
  const bytes = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) % 256);
  const choose = (file: File) =>
    fireEvent.change(document.querySelector("input[type=file]")!, { target: { files: [file] } });

  it("is digested as it is, so that a download can be checked", async () => {
    const { copied } = open(<CryptoPage />, "/crypto");
    choose(new File([bytes], "photo.png", { type: "image/png" }));
    expect(await screen.findByText("photo.png")).toBeVisible();
    await waitFor(() => expect(value("SHA-256")).toHaveTextContent(sha("sha256", bytes)));
    fireEvent.change(screen.getByRole("textbox", { name: "Digest to check" }), {
      target: { value: `sha256:${sha("sha256", bytes)}` },
    });
    expect(card("Check a digest").getByRole("status")).toHaveTextContent("Matches SHA-256");
    fireEvent.click(button("Copy Data address"));
    expect(copied).toEqual([`data:image/png;base64,${Buffer.from(bytes).toString("base64")}`]);
  });

  it("over 5 MB is refused", () => {
    open(<CryptoPage />, "/crypto");
    const file = new File([], "film.mov");
    Object.defineProperty(file, "size", { value: 6 * 1024 * 1024 });
    choose(file);
    expect(screen.getByRole("alert")).toHaveTextContent("film.mov is 6.00 MB. The limit is 5 MB.");
  });
});

describe("a key", () => {
  it("signs, is matched against a pasted signature, and is kept nowhere", async () => {
    const { user } = open(<CryptoPage />, "/crypto");
    type("payload");
    type("s3cret-key", screen.getByRole("textbox", { name: "Shared key" }));
    const signature = createHmac("sha256", "s3cret-key").update("payload");
    const hex = signature.digest("hex");
    expect(await screen.findByText(hex)).toBeVisible();
    type(`sha256=${hex}`, screen.getByRole("textbox", { name: "Digest to check" }));
    expect(card("Check a digest").getByRole("status")).toHaveTextContent("Matches HMAC");
    type(
      `sha256=${hex.replace(/^./, (digit) => (digit === "0" ? "1" : "0"))}`,
      screen.getByRole("textbox", { name: "Digest to check" }),
    );
    expect(card("Check a digest").getByRole("status")).toHaveTextContent("Does not match");

    await user.click(screen.getByRole("checkbox", { name: "Uppercase" }));
    await user.click(screen.getByRole("tab", { name: "Time" }));
    expect(kept()).not.toMatch(/s3cret|payload/);
  });
});

describe("a token", () => {
  const part = (json: unknown) => Buffer.from(JSON.stringify(json)).toString("base64url");
  const sign = (payload: unknown, key: string, alg = "HS256") => {
    const head = `${part({ alg, typ: "JWT" })}.${part(payload)}`;
    return `${head}.${createHmac("sha256", key).update(head).digest("base64url")}`;
  };
  const token = () => screen.getByRole("textbox", { name: "Token" });
  const key = () => screen.getByRole("textbox", { name: "Shared key of the token" });
  const verdict = () => card("Check its signature").getByRole("status");

  it("shows its claims, and checks its signature with a key that is kept nowhere", async () => {
    open(<CryptoPage />, "/crypto#jwt");
    await act(async () => type(sign({ sub: "ada", exp: 4_000_000_000 }, "top-s3cret"), token()));
    expect(screen.getByRole("row", { name: /^sub ?Subject ada/ })).toBeVisible();
    expect(screen.getByRole("row", { name: /^exp ?Expires at 2096-10-02T07:06:40.000Z/ })).toBeVisible();
    expect(verdict()).toHaveTextContent(/Not checked/);
    type("top-s3cret", key());
    await waitFor(() => expect(verdict()).toHaveTextContent(/This key made the signature/));
    type("other", key());
    await waitFor(() => expect(verdict()).toHaveTextContent(/did not make the signature/));
    expect(kept()).not.toMatch(/s3cret|eyJ/);
  });

  it("is never shown as signed when it says it is not", async () => {
    open(<CryptoPage />, "/crypto#jwt");
    type(sign({ admin: true }, "k", "none"), token());
    type("k", key());
    await waitFor(() => expect(verdict()).toHaveTextContent(/no signature/));
  });

  it("says what is wrong with one that cannot be read", () => {
    open(<CryptoPage />, "/crypto#jwt");
    type("not.a-token", token());
    expect(card("Token").getByRole("status")).not.toBeEmptyDOMElement();
    expect(screen.getByText("Nothing to show until the token can be read.")).toBeVisible();
  });

  it("opens the published example, which matches", async () => {
    const { user } = open(<CryptoPage />, "/crypto#jwt");
    await user.click(button("Example"));
    await waitFor(() => expect(verdict()).toHaveTextContent(/This key made the signature/));
  });
});

describe("new values", () => {
  const values = () =>
    card(/new value/ as unknown as string)
      .getAllByRole("listitem")
      .map((item) => item.textContent);

  it("are made to order, and new on each press", async () => {
    const { user, copied } = open(<CryptoPage />, "/crypto?gen=password&batch=5&len=20#generators");
    const first = values();
    expect(first).toHaveLength(5);
    expect(first.every((password) => password?.length === 20)).toBe(true);
    await user.click(button("Make new"));
    expect(values()).not.toEqual(first);
    await user.click(button("Copy all"));
    expect(copied[0]!.split("\n")).toEqual(values());

    for (const set of ["A–Z", "a–z", "!@#$"]) await user.click(screen.getByRole("checkbox", { name: set }));
    expect(values().every((password) => /^\d{20}$/.test(password ?? ""))).toBe(true);
  });

  it("come from the button on the first view, and are kept nowhere", async () => {
    const { user } = open(<CryptoPage />, "/crypto");
    await user.click(button("UUID v4"));
    expect(address()).toBe("#generators");
    const [made] = values();
    expect(made).toMatch(/^[0-9a-f-]{14}4[0-9a-f-]{21}$/);
    expect(kept()).not.toContain(made);
  });
});
