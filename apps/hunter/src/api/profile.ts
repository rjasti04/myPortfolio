import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { type Outcome, useStepUp } from "@/app/stepup";
import { request } from "./client";
import { aiKeysQuery, answersQuery, automationQuery, profileQuery, setupQuery } from "./queries";
import type {
  AIKey,
  AIKeys,
  AutomationStatus,
  NewAIKey,
  NewAnswer,
  Profile,
  ProfileChange,
  StoredAnswer,
} from "./types";

const done = <T>(value: T): Outcome<T> => ({ isDone: true, value });

/**
 * After a change to the profile. Today's setup counts it, its regions decide which questions
 * Answers asks, and the pace preview and the automation section follow the saved settings.
 */
const refreshProfile = (client: QueryClient): Promise<unknown> =>
  Promise.all([
    client.invalidateQueries({ queryKey: setupQuery.queryKey }),
    client.invalidateQueries({ queryKey: automationQuery.queryKey }),
    // The questions of every list of regions.
    client.invalidateQueries({ queryKey: ["catalog"] }),
  ]);

export interface ProfileSave {
  change: ProfileChange;
  /**
   * The terms of automatic submission were accepted. The body says so, and the server may
   * ask for the password first.
   */
  isAcknowledged?: boolean;
}

/** `PUT /profile`. Not done when a step-up was asked for and cancelled. */
export function useSaveProfile() {
  const client = useQueryClient();
  const withStepUp = useStepUp();
  return useMutation({
    mutationFn: ({ change, isAcknowledged = false }: ProfileSave): Promise<Outcome<Profile>> => {
      const save = () =>
        request<Profile>("/profile", {
          method: "PUT",
          json: isAcknowledged ? { ...change, automation_terms_ack: true } : change,
        });
      return isAcknowledged ? withStepUp(save) : save().then(done);
    },
    onSuccess: (outcome) => {
      if (!outcome.isDone) return;
      client.setQueryData(profileQuery.queryKey, outcome.value);
      return refreshProfile(client);
    },
  });
}

/** What an automation change answers is the status as it is now. A pause is on the profile too. */
function putStatus(client: QueryClient, outcome: Outcome<AutomationStatus>): Promise<unknown> | undefined {
  if (!outcome.isDone) return;
  client.setQueryData(automationQuery.queryKey, outcome.value);
  return Promise.all([profileQuery, setupQuery].map(({ queryKey }) => client.invalidateQueries({ queryKey })));
}

/** "Pause everything". Stopping is never the risky way, so it needs no step-up. */
export function usePause() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => request<AutomationStatus>("/automation/pause", { method: "POST" }).then(done),
    onSuccess: (outcome) => putStatus(client, outcome),
  });
}

/** Resume, after a pause the account's lifecycle did not set. The server may ask for the password. */
export function useResume() {
  const client = useQueryClient();
  const withStepUp = useStepUp();
  return useMutation({
    mutationFn: () => withStepUp(() => request<AutomationStatus>("/automation/resume", { method: "POST" })),
    onSuccess: (outcome) => putStatus(client, outcome),
  });
}

/** "Confirm again": 30 more days of consent, once the terms were accepted. */
export function useConfirmAgain() {
  const client = useQueryClient();
  const withStepUp = useStepUp();
  return useMutation({
    mutationFn: () =>
      withStepUp(() =>
        request<AutomationStatus>("/automation/confirm", { method: "POST", json: { automation_terms_ack: true } }),
      ),
    onSuccess: (outcome) => putStatus(client, outcome),
  });
}

/** `PUT /answers/{question_key}`, for every employer. Today's setup counts the key questions. */
export function useSaveAnswer() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ key, answer }: { key: string; answer: NewAnswer }) =>
      request<StoredAnswer>(`/answers/${encodeURIComponent(key)}`, { method: "PUT", json: answer }),
    onSuccess: (saved) => {
      client.setQueryData(answersQuery.queryKey, (data) => {
        if (!data) return data;
        const others = data.items.filter(
          ({ question_key, scope }) => !(question_key === saved.question_key && scope === saved.scope),
        );
        return { items: [...others, saved] };
      });
      return client.invalidateQueries({ queryKey: setupQuery.queryKey });
    },
  });
}

/** The list as it is after `change`, for the keys that are on screen. */
function putKeys(client: QueryClient, change: (data: AIKeys) => AIKeys): void {
  client.setQueryData(aiKeysQuery.queryKey, (data) => (data ? change(data) : data));
}

/** What is sent with a new key, besides the key itself. */
export type NewAIKeyDetails = Omit<NewAIKey, "api_key">;

/**
 * Adds a key. The server asks for a step-up. The key never goes into the mutation's
 * variables, which the session's cache can read: it waits in this hook until the request is
 * built, and is emptied from it once it has been sent, whatever comes of it.
 */
export function useAddAIKey() {
  const client = useQueryClient();
  const withStepUp = useStepUp();
  const secret = useRef("");
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: async (details: NewAIKeyDetails): Promise<Outcome<AIKey>> => {
      const body: NewAIKey = { ...details, api_key: secret.current };
      secret.current = "";
      try {
        return await withStepUp(() => request<AIKey>("/ai-keys", { method: "POST", json: body }));
      } finally {
        body.api_key = "";
      }
    },
    onSuccess: (outcome) => {
      if (!outcome.isDone) return;
      const added = outcome.value;
      putKeys(client, (data) => ({
        ...data,
        active_key_id: added.active ? added.id : data.active_key_id,
        keys: [...data.keys.map((key) => (added.active ? { ...key, active: false } : key)), added],
      }));
    },
  });
  const { mutateAsync } = mutation;
  /** Sends `key`, and empties its `api_key` at once. */
  const add = useCallback(
    (key: NewAIKey) => {
      const { api_key, ...details } = key;
      secret.current = api_key;
      key.api_key = "";
      return mutateAsync(details);
    },
    [mutateAsync],
  );
  return { add, isPending: mutation.isPending };
}

/** Makes a key the one Hunter uses. Null is the System key. The server answers with the whole list. */
export function useChooseAIKey() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string | null) => request<AIKeys>("/ai-keys/active", { method: "PUT", json: { key_id: id } }),
    onSuccess: (data) => client.setQueryData(aiKeysQuery.queryKey, data),
  });
}

/** Asks Bedrock again whether a key works, and whether it reads files. */
export function useTestAIKey() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request<AIKey>(`/ai-keys/${encodeURIComponent(id)}/test`, { method: "POST" }),
    onSuccess: (tested) =>
      putKeys(client, (data) => ({ ...data, keys: data.keys.map((key) => (key.id === tested.id ? tested : key)) })),
  });
}

/** Forgets a key. When it was the active one, Hunter goes back to the System key. */
export function useDeleteAIKey() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request(`/ai-keys/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: (_, id) =>
      putKeys(client, (data) => ({
        ...data,
        active_key_id: data.active_key_id === id ? null : data.active_key_id,
        keys: data.keys.filter((key) => key.id !== id),
      })),
  });
}
