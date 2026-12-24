import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { useSession } from "@/app/session";
import { type Outcome, useStepUp } from "@/app/stepup";
import { saveFile } from "@/domain/export";
import { EXPORT_FILE } from "@/domain/vault";
import { request, respond } from "./client";
import { vaultQuery } from "./queries";
import type { NewPortalAccount, PortalAccount, PortalAccountCreated, Revealed } from "./types";

/**
 * The portal accounts, ported from `frontend/js/hunter/hunter-vault.js`. Saving a typed password, a
 * reveal, the export and Forget need a step-up when the server asks; generating needs none,
 * but goes the same way.
 *
 * No password reaches the query or mutation cache. A typed one waits in its hook until the
 * request is built and is emptied once sent. A generated one is taken out of the answer
 * before the mutation keeps it, and handed to the caller alone. A reveal and the export run
 * outside any mutation, and the export's file goes straight to the download.
 */

const refreshVault = (client: QueryClient): Promise<unknown> =>
  client.invalidateQueries({ queryKey: vaultQuery.queryKey });

/** What an add or a rotate ends with: the account, and a generated password to show once. */
export type Saved = Outcome<PortalAccount> & { generated: string | null };

/** Runs a request whose answer may carry a generated password, and keeps it out of the mutation. */
function useSecretSave<Details>(send: (details: Details, password: string | null) => Promise<PortalAccountCreated>) {
  const client = useQueryClient();
  const withStepUp = useStepUp();
  const typed = useRef<string | null>(null);
  const generated = useRef<string | null>(null);
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: async (details: Details): Promise<Outcome<PortalAccount>> => {
      const password = typed.current;
      typed.current = null;
      const outcome = await withStepUp(() => send(details, password));
      if (!outcome.isDone) return outcome;
      const { account, generated_password } = outcome.value;
      generated.current = generated_password ?? null;
      return { isDone: true, value: account };
    },
    onSuccess: () => refreshVault(client),
  });
  const { mutateAsync } = mutation;
  const save = useCallback(
    async (details: Details, password: string | null): Promise<Saved> => {
      typed.current = password;
      generated.current = null;
      try {
        const outcome = await mutateAsync(details);
        return { ...outcome, generated: generated.current };
      } finally {
        typed.current = null;
        generated.current = null;
      }
    },
    [mutateAsync],
  );
  return { save, isPending: mutation.isPending };
}

/**
 * Adds an account. `password` is the typed one, sent only with an import (`sendsPassword()`),
 * or null. The page empties its field before calling `add`.
 */
export function useAddPortalAccount() {
  const { save, isPending } = useSecretSave((account: NewPortalAccount, password: string | null) => {
    const body: NewPortalAccount & { password?: string } = { ...account };
    if (password) body.password = password;
    return request<PortalAccountCreated>("/vault/accounts", { method: "POST", json: body }).finally(() => {
      delete body.password;
    });
  });
  return { add: save, isPending };
}

/** Rotates an account's password: to a typed one (`import`), or one the server makes. */
export function useRotatePassword() {
  const { save, isPending } = useSecretSave(
    ({ id, mode }: { id: string; mode: "import" | "generate" }, password: string | null) => {
      const body: { mode: string; password?: string } = { mode };
      if (mode === "import" && password) body.password = password;
      return request<PortalAccountCreated>(`/vault/accounts/${encodeURIComponent(id)}/rotate`, {
        method: "POST",
        json: body,
      }).finally(() => {
        delete body.password;
      });
    },
  );
  return { rotate: save, isPending };
}

/** Forgets an account and its password. The account on the employer's site is not touched. */
export function useForgetPortalAccount() {
  const client = useQueryClient();
  const withStepUp = useStepUp();
  return useMutation({
    mutationFn: (id: string) =>
      withStepUp(() => request(`/vault/accounts/${encodeURIComponent(id)}`, { method: "DELETE" })),
    onSuccess: (outcome, id) => {
      if (!outcome.isDone) return;
      client.setQueryData(vaultQuery.queryKey, (data) =>
        data ? { ...data, items: data.items.filter((account) => account.id !== id) } : data,
      );
      return refreshVault(client);
    },
  });
}

/**
 * A reveal and the export. Neither is a mutation, so neither answer is kept anywhere but by
 * the caller. Both resolve not done when the session ended meanwhile: then no password is
 * shown and no file is downloaded.
 */
export function useVaultSecrets() {
  const withStepUp = useStepUp();
  const { signal } = useSession();

  /** The password, for the page to show for `REMASK_MS` and then drop. */
  const reveal = useCallback(
    async (id: string): Promise<Outcome<string>> => {
      const outcome = await withStepUp(() =>
        request<Revealed>(`/vault/accounts/${encodeURIComponent(id)}/reveal`, { method: "POST" }),
      );
      if (!outcome.isDone || signal.aborted) return { isDone: false };
      return { isDone: true, value: outcome.value.password };
    },
    [withStepUp, signal],
  );

  /** Downloads `hunter-portal-accounts.csv`. Ask first (`EXPORT_QUESTION`). */
  const exportAccounts = useCallback(async (): Promise<Outcome<null>> => {
    const outcome = await withStepUp(async () => {
      const response = await respond("/vault/export", { method: "POST" });
      // As text, as the old page read it: a Blob from another realm is not read into a new one.
      return response.text();
    });
    if (!outcome.isDone || signal.aborted) return { isDone: false };
    saveFile(new Blob([outcome.value], { type: "text/csv" }), EXPORT_FILE);
    return { isDone: true, value: null };
  }, [withStepUp, signal]);

  return { reveal, exportAccounts };
}
