/**
 * Profile's AI model part in words, as the old page had them (ported from
 * `frontend/js/hunter/hunter-ai-keys.js`). The key itself is never among them: the server
 * sends only its last four characters.
 */
import type { AIKey, AIKeys, NewAIKey } from "@/api/types";
import { AI_KEY_ERRORS, label } from "./labels";

/** The choice that is the server's own key. */
export const SYSTEM = "system";

const count = (value: unknown): string => (Number(value) || 0).toLocaleString("en-US");

/** "1 call · 1,200 in / 340 out tokens" */
export function usageText(key: Pick<AIKey, "calls" | "input_tokens" | "output_tokens">): string {
  const calls = Number(key.calls) || 0;
  return `${count(calls)} ${calls === 1 ? "call" : "calls"} · ${count(key.input_tokens)} in / ${count(key.output_tokens)} out tokens`;
}

/** "us.anthropic… · us-east-1 · …WXYZ" */
export const keyLine = (key: Pick<AIKey, "model_id" | "region" | "key_hint">): string =>
  `${key.model_id} · ${key.region} · …${key.key_hint}`;

export const readsText = (key: Pick<AIKey, "reads_documents">): string =>
  key.reads_documents ? "Reads resumes" : "Can't read resume files";

/** A key's last error in words. */
export const keyErrorText = (code: string): string => label(AI_KEY_ERRORS, code);

/** Which choice is the active one: a key's id, or the System key. */
export const activeChoice = (list: Pick<AIKeys, "active_key_id">): string =>
  list.active_key_id ? String(list.active_key_id) : SYSTEM;

/** What `PUT /ai-keys/active` takes for a choice. */
export const keyIdOf = (choice: string): string | null => (choice === SYSTEM ? null : choice);

export const INTRO =
  "Hunter's AI features run on the System key unless you choose one of your own Amazon Bedrock API keys.";
export const SYSTEM_USE = "Recorded in your daily AI usage";
export const LOAD_FAILED = "Could not load your AI keys. The System key keeps working.";
export const NOT_CONFIGURED = "Personal keys are not set up on this server yet.";
export const ADD_TITLE = "Add your own Bedrock API key";

export const maxKeysText = (max: number): string =>
  `You have saved ${count(max)} keys, the most allowed. Delete one to add another.`;

/** Without a sealing key on the server, one sentence; at the most keys allowed, another. Else the form. */
export function addFormState(list: Pick<AIKeys, "configured" | "keys" | "max_keys">): "off" | "full" | "open" {
  if (list.configured === false) return "off";
  if (list.keys.length >= (Number(list.max_keys) || 10)) return "full";
  return "open";
}

/** Where a new key is made: us-east-1 when it is offered, else the first region. */
export const defaultRegion = (regions: string[]): string =>
  regions.includes("us-east-1") ? "us-east-1" : (regions[0] ?? "");

export const ADD_RULES = {
  label: { isRequired: true, maxLength: 60 },
  model_id: { isRequired: true, maxLength: 128 },
  api_key: { isRequired: true, maxLength: 4096 },
} as const;

export const ADD_HINTS = {
  label: 'Up to 60 characters, e.g. "Personal account".',
  model_id: "Paste a Bedrock model or inference profile ID.",
  api_key:
    "Sent to AWS Bedrock in the region you chose, stored encrypted and never shown again. " +
    "The site operator can technically decrypt it.",
} as const;

/** The first empty field of a new key, with what to do, or null. */
export function missingField(key: NewAIKey): { field: "label" | "model_id" | "api_key"; text: string } | null {
  if (!key.label) return { field: "label", text: "Enter a name for this key." };
  if (!key.model_id) return { field: "model_id", text: "Enter the model ID." };
  if (!key.api_key) return { field: "api_key", text: "Paste the Bedrock API key." };
  return null;
}

/** "Saved Work. It can read resume files. Hunter now uses it." */
export function savedText(key: Pick<AIKey, "label" | "reads_documents" | "active">): string {
  const ready = key.reads_documents ? "It can read resume files." : "It can't read resume files.";
  return `Saved ${key.label}. ${ready}${key.active ? " Hunter now uses it." : ""}`;
}

/** What Test found, and whether that is good news. */
export function testedText(key: Pick<AIKey, "label" | "reads_documents" | "last_error">): {
  text: string;
  isOk: boolean;
} {
  if (key.last_error) return { text: `${key.label} failed its test: ${keyErrorText(key.last_error)}.`, isOk: false };
  return {
    text: key.reads_documents
      ? `${key.label} works, and it can read resume files.`
      : `${key.label} works, but it can't read resume files.`,
    isOk: true,
  };
}

/** Said once a choice is made. */
export const chosenText = (key: Pick<AIKey, "label"> | null | undefined): string =>
  key ? `Hunter now uses your key ${key.label}.` : "Hunter now uses the System key.";

export const deleteQuestion = (key: Pick<AIKey, "label">) => ({
  title: "Delete this AI key?",
  body: `Delete "${key.label}"? Hunter forgets it for good. If it is the active key, Hunter goes back to the System key.`,
  confirm: "Delete key",
  isDestructive: true,
});

export const deletedText = (key: Pick<AIKey, "label">): string => `Deleted ${key.label}.`;
