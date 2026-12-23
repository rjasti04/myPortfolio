import { errorMessageFor } from "@shared/api-client/errors.ts";
import { revokeOtherSessions, revokeSession } from "@shared/auth/account.ts";
import type { UserSession } from "@shared/types/auth.ts";
import { useState } from "react";
import { confirmAction } from "@/app/confirm";
import { showToast } from "@/app/toasts";
import { Icon } from "@/components/Icon";
import { FormError } from "./form";
import { loadDevices } from "./open";
import { Panel } from "./Panel";
import { accountView, updatePanel, usePanelState } from "./view";

export function DevicesPanel() {
  const [isBusy, setIsBusy] = useState(false);

  async function signOutOthers() {
    const { visit } = accountView();
    const agreed = await confirmAction({
      title: "Sign out other devices?",
      body: "Every device except this one will be signed out now.",
      confirmLabel: "Log them out",
    });
    if (!agreed) return;
    setIsBusy(true);
    try {
      await revokeOtherSessions();
      await loadDevices(visit);
    } catch (error) {
      updatePanel(visit, { error: errorMessageFor(error, "Couldn't sign out your other devices. Try again.") });
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <Panel name="sessions" title="Signed-in devices" subtitle="Sign out any device you don't recognize.">
      <div id="sessions-list" className="sessions-list">
        <DeviceList />
      </div>
      <FormError panel="sessions" id="sessions" />
      <button
        type="button"
        className="btn auth-submit-btn auth-btn-warning"
        id="revoke-others-btn"
        disabled={isBusy}
        onClick={signOutOthers}
      >
        {isBusy ? (
          <>
            <Icon name="spinner" className="fa-spin" /> Signing out…
          </>
        ) : (
          <>
            Sign out other devices <Icon name="right-from-bracket" />
          </>
        )}
      </button>
    </Panel>
  );
}

function DeviceList() {
  const { devices } = usePanelState("sessions");
  if (!devices) return <p className="sessions-placeholder">Loading devices…</p>;
  if (devices === "loading") return [1, 2].map((row) => <DeviceSkeleton key={row} />);
  if (devices === "failed") return <p className="auth-session-note">Couldn't load your devices.</p>;
  if (!devices.length) return <p className="auth-session-note">No other devices are signed in.</p>;
  return devices.map((device) => <Device key={device.session_id} device={device} />);
}

const DeviceSkeleton = () => (
  <div className="auth-session-skeleton" aria-hidden="true">
    <div className="auth-session-skeleton-line auth-session-skeleton-title" />
    <div className="auth-session-skeleton-line auth-session-skeleton-sub" />
  </div>
);

function Device({ device }: { device: UserSession }) {
  const [isBusy, setIsBusy] = useState(false);
  const name = device.device_type || "Desktop Device";

  async function signOut() {
    const { visit } = accountView();
    const agreed = await confirmAction({
      title: "Sign out this device?",
      body: `The session on ${name} will be signed out immediately.`,
      confirmLabel: "Sign out",
    });
    if (!agreed) return;
    setIsBusy(true);
    try {
      await revokeSession(device.session_id);
      await loadDevices(visit);
      showToast("Device signed out.", "success");
    } catch (error) {
      updatePanel(visit, { error: errorMessageFor(error, "Couldn't sign out that device. Try again.") });
      setIsBusy(false);
    }
  }

  return (
    <div className="auth-session-row">
      <div className="auth-session-details">
        <div className="auth-session-device">
          <Icon name={name.toLowerCase().includes("mobile") ? "mobile-screen" : "laptop"} /> {name}
        </div>
        <div className="auth-session-ip">IP: {device.ip_address ?? "unknown"}</div>
      </div>
      <button
        type="button"
        className="btn-revoke-session"
        aria-label={`Sign out ${name}`}
        disabled={isBusy}
        onClick={signOut}
      >
        {isBusy ? "Signing out…" : "Sign out"}
      </button>
    </div>
  );
}
