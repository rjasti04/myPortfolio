import { useQuery } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { automationQuery, vaultQuery } from "@/api/queries";
import type { AutomationStatus, PortalAccounts } from "@/api/types";
import { useNotify } from "@/app/notices";
import { ACCOUNTS_TITLE, NOTICE_LEAD, ONCE, PURPOSE, SAID } from "@/domain/vault";
import { useFocusLater } from "@/lib/focus-later";
import { PageHead } from "@/ui/PageHead";
import { Panel } from "@/ui/Panel";
import { Failure, Loading, OutOfDate } from "@/ui/States";
import { Accounts } from "./Accounts";
import { AddAccount } from "./AddAccount";
import { PortalCards } from "./Consent";
import { Once } from "./Once";
import { ACCOUNTS_HEADING, ACCOUNTS_ID, useDropOnSessionEnd } from "./shared";

/**
 * Vault, ported from `frontend/js/hunter/hunter-vault.js` and `hunter-portal.js`: who can see the
 * passwords, what the page is for, one consent card per portal vendor, the accounts, and then
 * "Add a portal account", in that order. A failed automation status drops only the cards.
 */
export default function Vault() {
  const vault = useQuery(vaultQuery);
  const automation = useQuery(automationQuery);
  // The cards go above the accounts: both are waited for, so that nothing moves the list down.
  const isReady = vault.data !== undefined && !automation.isPending;

  return (
    <>
      <PageHead name="Vault" title="Vault" />
      <OutOfDate queries={[vault]} />
      {isReady ? (
        <Loaded data={vault.data} status={automation.data ?? null} />
      ) : (
        <Panel title={ACCOUNTS_TITLE} id={ACCOUNTS_ID} className="mt-5">
          {vault.error ? (
            <Failure
              what="Your portal accounts could not be loaded."
              error={vault.error}
              onRetry={() => void vault.refetch()}
            />
          ) : (
            <Loading rows={3} label="Loading your portal accounts…" />
          )}
        </Panel>
      )}
    </>
  );
}

/** A generated password, shown once: `id` tells one from the next. */
interface Generated {
  id: number;
  heading: string;
  password: string;
}

function Loaded({ data, status }: { data: PortalAccounts; status: AutomationStatus | null }) {
  const [generated, setGenerated] = useState<Generated | null>(null);
  const count = useRef(0);
  const add = useRef<HTMLDetailsElement>(null);
  const notify = useNotify();
  const focusLater = useFocusLater();

  const drop = useCallback(() => setGenerated(null), []);
  useDropOnSessionEnd(drop);

  const show = (heading: string, password: string) => setGenerated({ id: ++count.current, heading, password });

  const openAdd = () => {
    const details = add.current;
    if (!details) return;
    details.open = true;
    details.querySelector<HTMLElement>("select, input")?.focus();
  };

  return (
    <div className="mt-5 grid gap-5">
      <div className="grid gap-2">
        <p id="hunter-vault-notice" role="note" className="max-w-3xl rounded-lg bg-blaze-tint px-4 py-3 text-sm">
          <strong>{NOTICE_LEAD}</strong>
          <span>{data.operator_access_notice}</span>
        </p>
        <p className="max-w-prose text-sm text-soft" data-purpose>
          {PURPOSE}
        </p>
      </div>
      {status && <PortalCards status={status} />}
      {generated && (
        <Once
          key={generated.id}
          heading={generated.heading}
          password={generated.password}
          onDone={() => {
            drop();
            focusLater(ACCOUNTS_HEADING);
          }}
        />
      )}
      <Accounts data={data} onGenerated={(password) => show(ONCE.rotated, password)} onAdd={openAdd} />
      <AddAccount
        ref={add}
        onSaved={(password) => {
          notify({ text: SAID.saved });
          if (password) show(ONCE.added, password);
        }}
      />
    </div>
  );
}
