import { useEffect } from "react";
import { HunterError } from "@/api/client";
import { useNotify } from "@/app/notices";
import { useSession } from "@/app/session";
import type { Tone } from "@/domain/labels";
import { SAID } from "@/domain/vault";
import { Message } from "@/ui/States";

/** What a part of Vault says beside itself: an error is read out at once, the rest politely. */
export type Said = { tone: "error" | "warn" | "ok"; text: string } | null;

export function Saying({ said }: { said: Said }) {
  return said ? <Message tone={said.tone}>{said.text}</Message> : null;
}

/** A refusal of the account goes to the gate, which says it. */
export const isDenied = (error: unknown) => error instanceof HunterError && error.isDenied;

/** The labels' tones, as the tags draw them. Each tag says its state in words as well. */
export const tagTone = (tone: Tone) =>
  tone === "ok" ? "good" : tone === "warn" ? "you" : tone === "danger" ? "bad" : "plain";

/** The accounts' heading, where the focus goes when what had it is gone. */
export const ACCOUNTS_ID = "vault-accounts";
export const ACCOUNTS_HEADING = `${ACCOUNTS_ID}-title`;

/** Copies a password, and says whether it could. */
export function useCopy(): (text: string) => Promise<void> {
  const notify = useNotify();
  return async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify({ text: SAID.copied });
    } catch {
      notify({ text: SAID.noCopy });
    }
  };
}

/**
 * Drops a secret when the session ends. The page goes with the session too, but a password is
 * not left to wait for that. `drop` must keep its identity.
 */
export function useDropOnSessionEnd(drop: () => void): void {
  const { signal } = useSession();
  useEffect(() => {
    if (signal.aborted) return drop();
    signal.addEventListener("abort", drop);
    return () => signal.removeEventListener("abort", drop);
  }, [signal, drop]);
}
