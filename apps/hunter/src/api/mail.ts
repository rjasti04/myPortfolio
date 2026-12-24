import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { GMAIL, IMAP_PORT, MICROSOFT } from "@/domain/mail";
import { request } from "./client";
import { mailMessagesQuery, mailQuery, setupQuery } from "./queries";
import type { ForwardAddress, ImapDetails, MailSignIn, MailStatus } from "./types";

/**
 * Email, ported from `frontend/js/hunter/hunter-mail.js`. None of these asks for a step-up. A connect or
 * a disconnect changes the mailbox, its mail and Today's setup, which counts email.
 */
const refreshMail = (client: QueryClient): Promise<unknown> =>
  Promise.all([mailQuery, mailMessagesQuery, setupQuery].map(({ queryKey }) => client.invalidateQueries({ queryKey })));

/**
 * Starts a Gmail or Outlook sign-in, and answers the server's link. The page sends the
 * browser there only when `signInTarget()` finds it https on the provider's own sign-in
 * host. The answer carries the flow's
 * single-use state, so the cache does not keep it. The server sets a transaction cookie,
 * which the callback checks: hence `credentials: "include"`.
 */
export function useStartSignIn() {
  return useMutation({
    gcTime: 0,
    mutationFn: (provider: typeof GMAIL | typeof MICROSOFT) =>
      provider === MICROSOFT
        ? request<MailSignIn>("/mail/microsoft/start", { method: "POST", credentials: "include" })
        : request<MailSignIn>("/mail/google/start", { method: "POST", credentials: "include" }),
  });
}

/**
 * Connects an IMAP mailbox. The app password never goes into the mutation's variables,
 * which the session's cache can read: it waits in this hook until the request is built, and
 * is emptied from it once it has been sent, whatever comes of it. The page empties its field
 * before calling `connect`.
 */
export function useConnectImap() {
  const client = useQueryClient();
  const secret = useRef("");
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: async (details: ImapDetails): Promise<MailStatus> => {
      const body = { host: details.host, port: IMAP_PORT, username: details.username, app_password: secret.current };
      secret.current = "";
      try {
        return await request<MailStatus>("/mail/imap", { method: "POST", json: body });
      } finally {
        body.app_password = "";
      }
    },
    onSuccess: (status) => {
      client.setQueryData(mailQuery.queryKey, status);
      return refreshMail(client);
    },
  });
  const { mutateAsync } = mutation;
  /** Sends the mailbox with `appPassword`, which goes no further than the request. */
  const connect = useCallback(
    (details: ImapDetails, appPassword: string) => {
      secret.current = appPassword;
      return mutateAsync(details);
    },
    [mutateAsync],
  );
  return { connect, isPending: mutation.isPending, reset: mutation.reset };
}

/** A forwarding address. The mailbox is asked for again, so that its address shows. */
export function useForward() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => request<ForwardAddress>("/mail/forward", { method: "POST" }),
    onSuccess: () => refreshMail(client),
  });
}

/**
 * Disconnects the mailbox, or cancels a setup that was not finished. A Cancel acts only on
 * the state it was offered for (`onlyIfState`): a view of a setup not finished must not
 * disconnect a mailbox that finished connecting meanwhile, in another tab say. Then nothing
 * is deleted, and the answer is false.
 */
export function useDisconnectMail() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ onlyIfState }: { onlyIfState?: string } = {}): Promise<boolean> => {
      if (onlyIfState) {
        const now = await request<MailStatus>("/mail");
        if (now.state !== onlyIfState) {
          client.setQueryData(mailQuery.queryKey, now);
          return false;
        }
      }
      await request("/mail", { method: "DELETE" });
      return true;
    },
    onSuccess: () => refreshMail(client),
  });
}
