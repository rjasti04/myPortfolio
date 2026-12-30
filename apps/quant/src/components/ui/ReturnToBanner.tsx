import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";

const SAFE_RETURN_PATH_RE = /^\/deployments\/[A-Za-z0-9_-]+(?:\?step=(?:config|prereg|research|limits|lifecycle))?$/;

/**
 * Strictly validates a `returnTo` query parameter so it can only point back
 * to a strategy page (preventing open redirects).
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
 * Shown on Limits or Overview when the user came to clear a signal that locks a
 * strategy's start button (global_limits_missing or kill_switch_engaged).
 */
export function ReturnToBanner({ contextHint }: { contextHint?: string }) {
  const [searchParams] = useSearchParams();
  const safeReturnTo = parseSafeReturnTo(searchParams.get("returnTo"));
  const fromName = (searchParams.get("from") ?? "").trim().slice(0, 80);

  if (!safeReturnTo) return null;

  return (
    <div
      role="region"
      aria-label="Way back to the strategy"
      className="flex flex-wrap items-center justify-between gap-3 bg-[var(--q-accent-soft)] px-5 py-4"
    >
      <div className="min-w-0 text-[var(--q-text-primary)]">
        <p className="q-display text-base font-semibold">
          {fromName ? `You came here to clear a signal for ${fromName}` : "You came here to clear a signal"}
        </p>
        {contextHint ? <p>{contextHint}</p> : null}
      </div>
      <Link
        to={safeReturnTo}
        className="q-display inline-flex min-h-10 items-center gap-1.5 border-2 border-[var(--q-control)] bg-[var(--q-bg-plate)] px-3 text-sm font-semibold hover:bg-[var(--q-bg-hover)]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        <span>{fromName ? `Back to ${fromName}` : "Back to the strategy"}</span>
      </Link>
    </div>
  );
}
