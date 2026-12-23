import { CheckCheck } from "lucide-react";
import type { Claim } from "@/api/types";
import { claimReasons } from "@/domain/labels";
import { Button } from "@/ui/Button";
import { Panel } from "@/ui/Panel";
import type { Claims } from "./claims";

/** What the tailored resume says and the base resume does not. Before an approval each one is ticked. */
export function ClaimList({ claims, canTick }: { claims: Claims; canTick: boolean }) {
  if (!claims.claims.length) return null;
  if (!canTick) {
    return (
      <Panel title="Unverified claims" count={claims.claims.length}>
        <p className="border-t border-line px-4 pt-3 text-sm text-soft sm:px-5">
          Hunter could not trace these to your base resume.
        </p>
        <Plain claims={claims.claims} />
      </Panel>
    );
  }
  return (
    <Panel
      title="Unverified claims"
      count={claims.claims.length}
      actions={
        claims.claims.length > 1 &&
        claims.left > 0 && (
          <Button look="quiet" icon={CheckCheck} onClick={claims.tickAll}>
            I've read them all: confirm all
          </Button>
        )
      }
    >
      <p className="border-t border-line px-4 pt-3 text-sm text-soft sm:px-5">
        Hunter could not trace these to your base resume. Tick each one you can stand behind. Approve unlocks when all
        are ticked.
      </p>
      <ul ref={claims.list} className="px-4 py-2 sm:px-5">
        {claims.claims.map(({ id, text, reason }) => (
          <li key={id}>
            <label className="flex cursor-pointer items-start gap-3 py-2">
              <input
                type="checkbox"
                className="mt-0.5 size-5 shrink-0 accent-brand"
                checked={claims.accepted.includes(id)}
                onChange={(event) => claims.tick(id, event.target.checked)}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {text}
                <span className="block text-sm text-soft">{claimReasons(reason)}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <p role="status" className="border-t border-line px-4 py-2.5 text-sm font-semibold sm:px-5">
        {claims.line}
      </p>
    </Panel>
  );
}

/** What went out with an automatic approval, for the record. */
export function SentClaims({ claims }: { claims: Claim[] }) {
  return (
    <Panel title={`Sent with ${claims.length} unconfirmed ${claims.length === 1 ? "claim" : "claims"}`}>
      <p className="border-t border-line px-4 py-3 text-sm text-soft sm:px-5">
        Autonomous mode submitted these without your tick. Each is logged here as it was sent.
      </p>
      <Plain claims={claims} />
    </Panel>
  );
}

const Plain = ({ claims }: { claims: Claim[] }) => (
  <ul className="space-y-2 px-4 pt-2 pb-4 sm:px-5">
    {claims.map(({ id, text, reason }) => (
      <li key={id} className="[overflow-wrap:anywhere]">
        {text}
        <span className="block text-sm text-soft">{claimReasons(reason)}</span>
      </li>
    ))}
  </ul>
);
