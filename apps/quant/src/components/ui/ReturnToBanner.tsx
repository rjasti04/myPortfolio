import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";

const SAFE_RETURN_PATH_RE = /^\/deployments\/[A-Za-z0-9_-]+(?:\?step=(?:config|prereg|research|limits|lifecycle))?$/;

/**
 * Strictly validates a `returnTo` query parameter so it can only point back
 * to an internal Quant Deployment Launchpad route (preventing open redirects).
 */
export function parseSafeReturnTo(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!SAFE_RETURN_PATH_RE.test(trimmed)) return null;
  return trimmed;
}

/** Builds an internal Quant URL with an allowlisted `returnTo` parameter. */
export function buildReturnHref(targetPath: "/" | "/risk", returnTo: string, strategyName?: string): string {
  const safe = parseSafeReturnTo(returnTo);
  if (!safe) return targetPath;
  const params = new URLSearchParams({ returnTo: safe });
  if (strategyName?.trim()) {
    params.set("from", strategyName.trim().slice(0, 80));
  }
  return `${targetPath}?${params.toString()}`;
}

/**
 * Contextual round-trip banner shown on Risk & Limits or Overview when the user
 * jumped there from a Deployment Launchpad blocker (e.g., global_limits_missing or kill_switch_engaged).
 */
export function ReturnToBanner({ contextHint }: { contextHint?: string }) {
  const [searchParams] = useSearchParams();
  const safeReturnTo = parseSafeReturnTo(searchParams.get("returnTo"));
  const fromName = (searchParams.get("from") ?? "").trim().slice(0, 80);

  if (!safeReturnTo) return null;

  return (
    <div
      role="region"
      aria-label="Return to deployment launchpad"
      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--q-radius-md)] border border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] px-3.5 py-2.5 text-xs"
    >
      <div className="min-w-0 text-[var(--q-text-primary)]">
        <span className="font-semibold">Blocker fix in progress</span>
        {fromName ? (
          <span className="text-[var(--q-text-secondary)]">
            {" "}
            for <span className="font-medium text-[var(--q-text-primary)]">{fromName}</span>
          </span>
        ) : null}
        {contextHint ? <span className="text-[var(--q-text-secondary)]"> — {contextHint}</span> : null}
      </div>
      <Link
        to={safeReturnTo}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--q-radius-sm)] border border-[var(--q-accent-border)] bg-[var(--q-bg-surface)] px-2.5 py-1 font-medium text-[var(--q-accent)] transition-colors hover:bg-[var(--q-bg-elevated)]"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{fromName ? `Return to ${fromName}` : "Return to deployment"}</span>
      </Link>
    </div>
  );
}
