import { describe, expect, it } from "vitest";
import {
  activeChoice,
  addFormState,
  chosenText,
  defaultRegion,
  deleteQuestion,
  keyErrorText,
  keyIdOf,
  keyLine,
  maxKeysText,
  missingField,
  readsText,
  savedText,
  SYSTEM,
  testedText,
  usageText,
} from "@/domain/ai-keys";
import { AI_KEY_ERRORS } from "@/domain/labels";
import { aiKey, aiKeys } from "../stand-in";

/** Ported from the old page's cases (`frontend/tests/hunter-ai-keys.test.js`), as words. */
describe("a saved key in words", () => {
  it("says its use, one call and many", () => {
    expect(usageText(aiKey())).toBe("3 calls · 1,200 in / 340 out tokens");
    expect(usageText(aiKey({ calls: 1 }))).toBe("1 call · 1,200 in / 340 out tokens");
    expect(usageText(aiKey({ calls: 0, input_tokens: 0, output_tokens: 0 }))).toBe("0 calls · 0 in / 0 out tokens");
  });

  it("names its model, region and last four characters, and whether it reads files", () => {
    expect(keyLine(aiKey())).toBe("us.anthropic.claude-sonnet-4-5-20250929-v1:0 · us-east-1 · …WXYZ");
    expect(readsText(aiKey())).toBe("Reads resumes");
    expect(readsText(aiKey({ reads_documents: false }))).toBe("Can't read resume files");
  });

  it("says its last error in words, never the code", () => {
    expect(keyErrorText("ai_key_refused")).toBe(AI_KEY_ERRORS.ai_key_refused);
    expect(keyErrorText("ai_key_new_thing")).toBe("Ai key new thing");
  });
});

describe("choosing a key", () => {
  it("is the System key without an active key, and sends null for it", () => {
    expect(activeChoice(aiKeys())).toBe(SYSTEM);
    expect(activeChoice(aiKeys({ active_key_id: aiKey().id }))).toBe(aiKey().id);
    expect(keyIdOf(SYSTEM)).toBeNull();
    expect(keyIdOf(aiKey().id)).toBe(aiKey().id);
    expect(chosenText(aiKey())).toBe("Hunter now uses your key Personal.");
    expect(chosenText(null)).toBe("Hunter now uses the System key.");
  });
});

describe("adding a key", () => {
  it("replaces the form with a sentence without a sealing key, and hides it at the most keys allowed", () => {
    expect(addFormState(aiKeys({ configured: false }))).toBe("off");
    expect(addFormState(aiKeys({ max_keys: 1, keys: [aiKey()] }))).toBe("full");
    expect(addFormState(aiKeys())).toBe("open");
    expect(maxKeysText(10)).toBe("You have saved 10 keys, the most allowed. Delete one to add another.");
  });

  it("starts in us-east-1 where it is offered", () => {
    expect(defaultRegion(["eu-west-1", "us-east-1"])).toBe("us-east-1");
    expect(defaultRegion(["eu-west-1"])).toBe("eu-west-1");
    expect(defaultRegion([])).toBe("");
  });

  it("checks the empty fields in order before sending", () => {
    const key = { label: "", region: "us-east-1", model_id: "", api_key: "", activate: false };
    expect(missingField(key)).toEqual({ field: "label", text: "Enter a name for this key." });
    expect(missingField({ ...key, label: "Work" })).toEqual({ field: "model_id", text: "Enter the model ID." });
    expect(missingField({ ...key, label: "Work", model_id: "m" })).toEqual({
      field: "api_key",
      text: "Paste the Bedrock API key.",
    });
    expect(missingField({ ...key, label: "Work", model_id: "m", api_key: "k" })).toBeNull();
  });

  it("says what was saved", () => {
    expect(savedText(aiKey({ label: "Work", active: true }))).toBe(
      "Saved Work. It can read resume files. Hunter now uses it.",
    );
    expect(savedText(aiKey({ label: "Work", reads_documents: false }))).toBe("Saved Work. It can't read resume files.");
  });
});

describe("testing and deleting a key", () => {
  it("says what the test found", () => {
    expect(testedText(aiKey({ last_error: "ai_key_throttled" }))).toEqual({
      text: `Personal failed its test: ${AI_KEY_ERRORS.ai_key_throttled}.`,
      isOk: false,
    });
    expect(testedText(aiKey())).toEqual({ text: "Personal works, and it can read resume files.", isOk: true });
    expect(testedText(aiKey({ reads_documents: false })).text).toBe("Personal works, but it can't read resume files.");
  });

  it("asks before a delete", () => {
    expect(deleteQuestion(aiKey())).toEqual({
      title: "Delete this AI key?",
      body: 'Delete "Personal"? Hunter forgets it for good. If it is the active key, Hunter goes back to the System key.',
      confirm: "Delete key",
      isDestructive: true,
    });
  });
});
