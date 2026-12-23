/** What the chat says about the assistant itself. */
import { useSyncExternalStore } from "react";
import { watchNetwork } from "@/lib/network";
import { createStore } from "@/lib/store";

/** The last question never got an answer. */
const isUnreachable = createStore(false);
export const setReachable = (isReachable: boolean): void => isUnreachable.set(!isReachable);

export type Status = "Online" | "Offline" | "Unavailable";

/** Back online is a reason to believe in the assistant again. */
const watchStatus = (onChange: () => void) =>
  watchNetwork(() => {
    if (navigator.onLine) setReachable(true);
    onChange();
  });

export function useStatus(): Status {
  const isOffline = useSyncExternalStore(
    watchStatus,
    () => !navigator.onLine,
    () => false,
  );
  const isLost = isUnreachable.useValue();
  if (isOffline) return "Offline";
  return isLost ? "Unavailable" : "Online";
}

/** The model that answered last, which the server chooses. */
const model = createStore("AI assistant");
export const useModelName = model.useValue;

/** "us.anthropic.claude-3-5-sonnet-20241022-v2:0" is "Claude 3.5 Sonnet". */
export function setModel(modelId: unknown): void {
  if (typeof modelId !== "string") return;
  const name = modelId
    .replace(/^(us|eu|apac)\./, "")
    .replace(/^[a-z0-9-]+\./, "")
    .replace(/-v\d+:\d+$/, "")
    .replace(/-\d{8}$/, "")
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
    // Two numbers in a row are one version.
    .replace(/\b(\d+) (?=\d+\b)/g, "$1.");
  if (name) model.set(name);
}
