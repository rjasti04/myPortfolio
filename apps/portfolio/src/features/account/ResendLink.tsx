import { resendVerification } from "@shared/auth/account.ts";
import { useState } from "react";

/** The link can be slow, filed as spam or missed, and registering again sends no second one. */
export function ResendLink({ id, email }: { id: string; email: string }) {
  const [state, setState] = useState<"offered" | "sending" | "sent">("offered");

  async function resend() {
    setState("sending");
    // The server does not say whether it knows the address. A failure must not either.
    await resendVerification(email).catch(() => {});
    setState("sent");
  }

  return (
    <p id={id} className="auth-inline-action">
      {state === "sent" ? (
        "If that address needs confirming, a new link is on its way."
      ) : (
        <button type="button" className="auth-link-btn" disabled={state === "sending"} onClick={resend}>
          {state === "sending" ? "Sending…" : "Send me a new confirmation link"}
        </button>
      )}
    </p>
  );
}
