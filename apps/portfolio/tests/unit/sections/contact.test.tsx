import { apiReady } from "@shared/api-client/base.ts";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Toasts from "@/app/Toasts";
import { removeToast, useToasts } from "@/app/toasts";
import { CONTACT_EMAIL, CONTACT_PHONE } from "@/content/profile";
import { CONTACT_PROMPTS } from "@/content/prompts";
import { sendEventsTo, type Track } from "@/lib/track";
import ContactSection from "@/sections/contact/ContactSection";
import { setMedia } from "../browser";

const API = "http://localhost:8000/contact";
const FORMSUBMIT = `https://formsubmit.co/ajax/${CONTACT_EMAIL}`;

const track = vi.fn<Track>();
const request = vi.fn<typeof fetch>();
const context = { clearRect() {}, save() {}, translate() {}, rotate() {}, fillRect() {}, restore() {} };

function NoToastsLeft() {
  for (const { id } of useToasts()) queueMicrotask(() => removeToast(id));
  return null;
}

beforeEach(async () => {
  vi.stubGlobal("fetch", request);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  vi.spyOn(console, "error").mockImplementation(() => {});
  request.mockResolvedValue(new Response("{}"));
  // The first look at the local API is not one of the requests counted below.
  await apiReady();
  request.mockClear();
  sendEventsTo(track);
});

afterEach(async () => {
  await act(async () => void render(<NoToastsLeft />));
  for (const canvas of document.querySelectorAll("canvas")) canvas.remove();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const errorOf = (label: string) => document.getElementById(`${field(label).id}-error`) as HTMLElement;
const status = () => document.getElementById("contact-status") as HTMLElement;
const form = () => document.getElementById("contact-form") as HTMLFormElement;
const button = () => document.querySelector(".contact-submit-btn") as HTMLButtonElement;
const toast = () => document.querySelector(".toast-text")?.textContent;
const sentTo = () => request.mock.calls.map(([url]) => url);
const bodyOf = (call: number) => JSON.parse(String(request.mock.calls[call]?.[1]?.body)) as unknown;

function openSection() {
  render(
    <>
      <ContactSection />
      <Toasts />
    </>,
  );
  return userEvent.setup();
}

async function fillIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(field("Name"), " Ada Lovelace ");
  await user.type(field("Email"), "ada@example.com");
  await user.type(field("Message"), "Hello from a test.");
}

/** Fills the form in, sends it, and waits for the answer. */
async function send() {
  const user = openSection();
  await fillIn(user);
  await user.click(button());
  await waitFor(() => expect(status()).not.toBeEmptyDOMElement());
}

describe("checking the form", () => {
  it("names an empty field when the visitor leaves it, and keeps the counter's description", async () => {
    const user = openSection();
    await user.click(field("Message"));
    await user.tab();
    expect(field("Message")).toHaveAttribute("aria-invalid", "true");
    expect(field("Message")).toHaveAttribute("aria-describedby", "contact-message-count contact-message-error");
    expect(errorOf("Message")).toHaveAttribute("data-active", "true");
    expect(errorOf("Message")).not.toBeEmptyDOMElement();

    await user.type(field("Message"), "H");
    expect(field("Message")).not.toHaveAttribute("aria-invalid");
    expect(field("Message")).toHaveAttribute("aria-describedby", "contact-message-count");
    expect(errorOf("Message")).not.toHaveAttribute("data-active");
  });

  it("does not correct a visitor who is still typing", async () => {
    const user = openSection();
    await user.type(field("Email"), "ada");
    expect(field("Email")).not.toHaveAttribute("aria-invalid");
    await user.tab();
    expect(field("Email")).toHaveAttribute("aria-invalid", "true");
  });

  it("shows every error at once when it is sent too early, and goes to the first", async () => {
    const user = openSection();
    await user.type(field("Name"), "Ada");
    await user.click(button());
    expect(field("Name")).not.toHaveAttribute("aria-invalid");
    expect(field("Email")).toHaveAttribute("aria-invalid", "true");
    expect(field("Message")).toHaveAttribute("aria-invalid", "true");
    expect(field("Email")).toHaveFocus();
    expect(status()).toHaveTextContent("Fix the highlighted fields, then send again.");
    expect(status()).toHaveAttribute("data-state", "error");
    expect(request).not.toHaveBeenCalled();

    await user.type(field("Email"), "a");
    expect(status()).toBeEmptyDOMElement();
    expect(status()).not.toHaveAttribute("data-state");
  });

  it("leaves the checking to the browser until the page's code runs", () => {
    const page = renderToString(<ContactSection />);
    expect(page).not.toContain("novalidate");
    expect(page).not.toContain("form-error-message");
    openSection();
    expect(form().noValidate).toBe(true);
  });

  it("counts the message, and says when it is nearly full", async () => {
    openSection();
    const counter = document.getElementById("contact-message-count") as HTMLElement;
    expect(counter).toHaveTextContent("0 / 1200");
    fireEvent.input(field("Message"), { target: { value: "x".repeat(1079) } });
    expect(counter).toHaveTextContent("1079 / 1200");
    expect(counter).not.toHaveAttribute("data-state");
    fireEvent.input(field("Message"), { target: { value: "x".repeat(1080) } });
    expect(counter).toHaveAttribute("data-state", "limit");
  });
});

describe("sending", () => {
  it("goes to our own API only, says so, and leaves an empty form", async () => {
    let answer: (response: Response) => void = () => {};
    request.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const user = openSection();
    await fillIn(user);
    await user.click(button());
    expect(button()).toBeDisabled();
    expect(button()).toHaveTextContent("Sending…");
    expect(form()).toHaveAttribute("aria-busy", "true");

    await act(async () => answer(new Response("{}")));
    expect(sentTo()).toEqual([API]);
    expect(bodyOf(0)).toEqual({
      name: "Ada Lovelace",
      email: "ada@example.com",
      message: "Hello from a test.",
      _honey: "",
    });
    expect(status()).toHaveTextContent("Message sent. Thanks for reaching out.");
    expect(status()).toHaveAttribute("data-state", "success");
    expect(toast()).toBe("Message sent.");
    expect([field("Name").value, field("Email").value, field("Message").value]).toEqual(["", "", ""]);
    expect(document.getElementById("contact-message-count")).toHaveTextContent("0 / 1200");
    expect(document.querySelector("[aria-invalid]")).toBeNull();
    expect(button()).toBeEnabled();
    expect(button()).toHaveTextContent("Send message");
    expect(form()).not.toHaveAttribute("aria-busy");
    expect(track).toHaveBeenCalledWith("contact_submission", {
      success: true,
      native_fallback: false,
      transport: "first_party",
    });
  });

  it("passes on what a bot wrote in the hidden field", async () => {
    const user = openSection();
    await fillIn(user);
    fireEvent.input(document.querySelector(".form-honeypot") as HTMLInputElement, { target: { value: "spam" } });
    await user.click(button());
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(bodyOf(0)).toMatchObject({ _honey: "spam" });
  });

  it.each([
    ["cannot be reached", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["could not hand it to its mail server", () => Promise.resolve(new Response("{}", { status: 502 }))],
  ])("goes to FormSubmit when the API %s", async (_, first) => {
    request.mockImplementationOnce(first);
    await send();
    expect(sentTo()).toEqual([API, FORMSUBMIT]);
    expect(bodyOf(1)).toMatchObject({
      _subject: "New portfolio message from rjasti.com",
      _honey: "",
      name: "Ada Lovelace",
    });
    expect(status()).toHaveAttribute("data-state", "success");
    expect(track).toHaveBeenCalledWith("contact_submission", expect.objectContaining({ transport: "formsubmit" }));
  });

  it.each([
    [429, "rate_limited", "Too many messages. Wait a few minutes, then send again."],
    [422, "rejected", "Check your name, email and message."],
    [500, "network", "Your message didn't send. Try again."],
  ])("takes a %i for an answer, and keeps what was written", async (code, reason, text) => {
    request.mockResolvedValue(new Response("{}", { status: code }));
    await send();
    expect(sentTo()).toEqual([API]);
    expect(status()).toHaveAttribute("data-state", "error");
    expect(toast()).toBe(text);
    expect(field("Message")).toHaveValue("Hello from a test.");
    expect(button()).toBeEnabled();
    expect(document.querySelector("canvas")).toBeNull();
    expect(track).toHaveBeenCalledWith("contact_submission", { success: false, native_fallback: false, reason });
  });

  it("says when neither way worked", async () => {
    request.mockRejectedValue(new TypeError("Failed to fetch"));
    await send();
    expect(sentTo()).toEqual([API, FORMSUBMIT]);
    expect(status()).toHaveTextContent(`Your message didn't send. Try again, or email ${CONTACT_EMAIL}.`);
  });

  it("never sends again what may have arrived", async () => {
    const user = openSection();
    await fillIn(user);
    vi.useFakeTimers();
    request.mockImplementation(
      (_, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    fireEvent.submit(form());
    await act(() => vi.advanceTimersByTimeAsync(9999));
    expect(status()).toBeEmptyDOMElement();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(sentTo()).toEqual([API]);
    expect(status()).toHaveTextContent("Your message may still have arrived.");
    expect(track).toHaveBeenCalledWith("contact_submission", expect.objectContaining({ reason: "timeout" }));
  });

  it("does not try without a network", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await send();
    expect(request).not.toHaveBeenCalled();
    expect(status()).toHaveTextContent("You're offline. Reconnect and try again.");
    expect(field("Message")).toHaveValue("Hello from a test.");
  });

  it("celebrates for three seconds, unless the visitor prefers less motion", async () => {
    const user = openSection();
    await fillIn(user);
    vi.useFakeTimers();
    await act(async () => fireEvent.submit(form()));
    expect(document.querySelectorAll("body > canvas")).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(2900));
    expect(document.querySelector("canvas")).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(document.querySelector("canvas")).toBeNull();
  });

  it("does not celebrate for a visitor who prefers less motion", async () => {
    setMedia("reducedMotion", true);
    await send();
    expect(status()).toHaveAttribute("data-state", "success");
    expect(document.querySelector("canvas")).toBeNull();
  });
});

describe("the openers", () => {
  const [role, advice] = CONTACT_PROMPTS as [(typeof CONTACT_PROMPTS)[number], (typeof CONTACT_PROMPTS)[number]];
  const chip = ({ label }: { label: string }) => screen.getByRole("button", { name: label });

  it("starts the message, ready to be continued, and can be taken back", async () => {
    const user = openSection();
    expect(chip(role)).toHaveAttribute("aria-pressed", "false");
    await user.click(chip(role));
    expect(field("Message")).toHaveValue(role.prompt);
    expect(field("Message")).toHaveFocus();
    expect(field("Message").selectionStart).toBe(role.prompt.length);
    expect(chip(role)).toHaveAttribute("aria-pressed", "true");
    expect(document.getElementById("contact-message-count")).toHaveTextContent(`${role.prompt.length} / 1200`);
    expect(track).toHaveBeenCalledWith("contact_prompt", { topic: role.label });

    await user.click(chip(role));
    expect(field("Message")).toHaveValue("");
    expect(chip(role)).toHaveAttribute("aria-pressed", "false");
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("replaces another opener, but never the visitor's own words", async () => {
    const user = openSection();
    await user.click(chip(role));
    await user.click(chip(advice));
    expect(field("Message")).toHaveValue(advice.prompt);
    expect(chip(role)).toHaveAttribute("aria-pressed", "false");
    expect(chip(advice)).toHaveAttribute("aria-pressed", "true");

    await user.type(field("Message"), "it broke.");
    expect(chip(advice)).toHaveAttribute("aria-pressed", "false");
    await user.click(chip(role));
    expect(field("Message")).toHaveValue(`${advice.prompt}it broke.`);
    expect(field("Message")).toHaveFocus();
    expect(toast()).toBe("Your draft is still here.");
  });

  it("is free again after a message was sent", async () => {
    const user = openSection();
    await user.type(field("Name"), "Ada");
    await user.type(field("Email"), "ada@example.com");
    await user.click(chip(role));
    await user.click(button());
    await waitFor(() => expect(status()).toHaveAttribute("data-state", "success"));
    expect(chip(role)).toHaveAttribute("aria-pressed", "false");
  });
});

describe("the copy buttons", () => {
  const COPIES = [
    ["email address", CONTACT_EMAIL, "copy_email", "Email address copied.", "address"],
    ["phone number", CONTACT_PHONE, "copy_phone", "Phone number copied.", "number"],
  ] as const;

  function setClipboard(writeText: (text: string) => Promise<void>) {
    vi.stubGlobal("isSecureContext", true);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  }

  it.each(COPIES)("copies the %s and says so for two seconds", async (what, text, event, done) => {
    vi.useFakeTimers();
    openSection();
    const writeText = vi.fn(() => Promise.resolve());
    setClipboard(writeText);
    const copy = screen.getByRole("button", { name: `Copy ${what} to clipboard` });
    await act(async () => fireEvent.click(copy));
    expect(writeText).toHaveBeenCalledWith(text);
    expect(copy).toHaveTextContent("Copied");
    expect(copy).toHaveAttribute("data-copied", "true");
    expect(screen.getByText(`${text} copied to clipboard.`)).toHaveAttribute("role", "status");
    expect(toast()).toBe(done);
    expect(track).toHaveBeenCalledWith(event, { success: true });

    // A second press starts the two seconds again.
    await act(() => vi.advanceTimersByTimeAsync(1500));
    await act(async () => fireEvent.click(copy));
    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(copy).toHaveTextContent("Copied");
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(copy).toHaveTextContent(/^Copy$/);
    expect(copy).not.toHaveAttribute("data-copied");
  });

  it.each(COPIES)("says when the %s could not be copied", async (what, _text, event, _done, noun) => {
    openSection();
    setClipboard(() => Promise.reject(new Error("denied")));
    const copy = screen.getByRole("button", { name: `Copy ${what} to clipboard` });
    await act(async () => fireEvent.click(copy));
    const problem = `Couldn't copy. Select the ${noun} and copy it yourself.`;
    expect(toast()).toBe(problem);
    expect(copy).toHaveTextContent(/^Copy$/);
    expect(track).toHaveBeenCalledWith(event, { success: false, reason: "exception" });
  });
});
