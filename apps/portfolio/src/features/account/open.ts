/** The panels that need something from the server before they can show it. */
import { errorMessageFor } from "@shared/api-client/errors.ts";
import { fetchActiveSessions, setup2FA } from "@shared/auth/account.ts";
import { showPanel, updatePanel } from "./view";

export async function openEnrolment(): Promise<void> {
  const visit = showPanel("2fa-setup");
  try {
    updatePanel(visit, { enrolment: await setup2FA() });
  } catch (error) {
    updatePanel(visit, { error: errorMessageFor(error, "Couldn't start 2FA setup. Try again.") });
  }
}

export async function loadDevices(visit: number): Promise<void> {
  updatePanel(visit, { devices: "loading", error: "" });
  try {
    updatePanel(visit, { devices: await fetchActiveSessions() });
  } catch (error) {
    const reason = errorMessageFor(error, "Couldn't load your devices. Try again.");
    updatePanel(visit, { devices: "failed", error: reason });
  }
}

export const openDevices = (): Promise<void> => loadDevices(showPanel("sessions"));
