import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type Outcome, useStepUp } from "@/app/stepup";
import { switchBody } from "@/domain/portal";
import { request } from "./client";
import { automationQuery, vaultQuery } from "./queries";
import type { AutomationStatus, PortalAccount } from "./types";

/**
 * Vault's portal switches, ported from `frontend/js/hunter/hunter-portal.js`. Every one goes
 * through the step-up, as the old page's did: the server asks only to turn a thing on, so turning one off
 * never shows the dialog. Not done: the confirmation was cancelled.
 */

export interface VendorSwitch {
  vendor: string;
  enabled: boolean;
  /** The version the status served, sent only to turn it on. */
  version?: string | null;
}

/** A vendor's own automation, and its consent. The answer is the status as it is now. */
export function usePortalAutomation() {
  const client = useQueryClient();
  const withStepUp = useStepUp();
  return useMutation({
    mutationFn: ({ vendor, enabled, version }: VendorSwitch): Promise<Outcome<AutomationStatus>> =>
      withStepUp(() =>
        request<AutomationStatus>("/portal-automation", { method: "PUT", json: switchBody(vendor, enabled, version) }),
      ),
    onSuccess: (outcome) => {
      if (outcome.isDone) client.setQueryData(automationQuery.queryKey, outcome.value);
    },
  });
}

/** "Let Autonomous mode create employer accounts", with its own consent. */
export function usePortalAutonomous() {
  const client = useQueryClient();
  const withStepUp = useStepUp();
  return useMutation({
    mutationFn: ({ vendor, enabled, version }: VendorSwitch): Promise<Outcome<AutomationStatus>> =>
      withStepUp(() =>
        request<AutomationStatus>("/portal-automation/autonomous", {
          method: "PUT",
          json: switchBody(vendor, enabled, version),
        }),
      ),
    onSuccess: (outcome) => {
      if (outcome.isDone) client.setQueryData(automationQuery.queryKey, outcome.value);
    },
  });
}

function putAccount(client: ReturnType<typeof useQueryClient>, outcome: Outcome<PortalAccount>): void {
  if (!outcome.isDone) return;
  const account = outcome.value;
  client.setQueryData(vaultQuery.queryKey, (data) =>
    data ? { ...data, items: data.items.map((item) => (item.id === account.id ? account : item)) } : data,
  );
}

/** A Workday account's "Let Hunter sign in". On needs a step-up. */
export function useBotAccess() {
  const client = useQueryClient();
  const withStepUp = useStepUp();
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      withStepUp(() =>
        request<PortalAccount>(`/vault/accounts/${encodeURIComponent(id)}/bot-access`, {
          method: "POST",
          json: { enabled },
        }),
      ),
    onSuccess: (outcome) => putAccount(client, outcome),
  });
}

/** A Workday account's "Check application status daily". */
export function useStatusChecks() {
  const client = useQueryClient();
  const withStepUp = useStepUp();
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      withStepUp(() =>
        request<PortalAccount>(`/vault/accounts/${encodeURIComponent(id)}/status-checks`, {
          method: "PATCH",
          json: { enabled },
        }),
      ),
    onSuccess: (outcome) => putAccount(client, outcome),
  });
}
