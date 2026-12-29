import { clsx } from "clsx";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { useLocation } from "react-router-dom";
import { useRefreshTab, useUpdatedAt } from "@/api/queries";
import { tabOf } from "@/domain/addresses";
import { updatedText } from "@/domain/format";
import { type Tab, WINDOWED_TABS } from "@/domain/permissions";
import { Button } from "@/ui/Button";
import { useIsDesktop } from "./desktop";
import { WindowPicker } from "./window";

/**
 * The head of a tab: its title, its one `h1`, and what acts on the whole of it. The window it
 * reports, when its figures arrived, and Refresh. One card at the end of the title's line on a
 * desktop; on a phone the window has a line of its own, under them.
 */
export function PageHead({ title }: { title: string }) {
  const { pathname } = useLocation();
  const isDesktop = useIsDesktop();
  const tab = tabOf(pathname);
  const hasWindow = Boolean(tab && WINDOWED_TABS.has(tab));
  // It takes the focus when a tab opens from another.
  const heading = (
    <h1 tabIndex={-1} className="mr-auto text-2xl font-semibold tracking-tight text-fg sm:text-3xl">
      {title}
    </h1>
  );
  const freshness = (
    <span className="flex items-center gap-2.5">
      <Updated tab={tab} isOnGround={!isDesktop || !hasWindow} />
      <RefreshButton tab={tab} />
    </span>
  );
  if (!isDesktop) {
    return (
      <div className="mb-3.5 flex flex-wrap items-center gap-3">
        {heading}
        {freshness}
        {hasWindow && (
          <div className="card w-full p-0.5 sm:w-auto">
            <WindowPicker />
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="mb-3.5 flex min-h-11 items-center gap-3">
      {heading}
      {hasWindow ? (
        <div className="card flex items-center gap-3 p-0.75">
          <WindowPicker />
          {freshness}
        </div>
      ) : (
        freshness
      )}
    </div>
  );
}

/** When what the open tab shows last arrived. On the bare ground, its dots stop behind the words. */
function Updated({ tab, isOnGround }: { tab: Tab | null; isOnGround: boolean }) {
  const at = useUpdatedAt(tab);
  return (
    <span role="status" className={clsx("text-sm whitespace-nowrap text-fg-soft", isOnGround && "bg-canvas")}>
      {updatedText(at)}
    </span>
  );
}

/** Asks again for the open tab alone, though its window is unchanged. */
function RefreshButton({ tab }: { tab: Tab | null }) {
  const refresh = useRefreshTab(tab);
  const [isBusy, setIsBusy] = useState(false);
  const run = async () => {
    setIsBusy(true);
    try {
      // A panel that fails says so itself, and a refusal goes to the gate: a rejection here
      // (that, or a window change cancelling it) is already shown, so it ends here.
      await refresh();
    } catch {
      // Ends here.
    } finally {
      setIsBusy(false);
    }
  };
  return <Button isIcon icon={RefreshCw} aria-label="Refresh this tab" isBusy={isBusy} onClick={() => void run()} />;
}
