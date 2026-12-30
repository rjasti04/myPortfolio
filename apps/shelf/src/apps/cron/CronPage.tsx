import { useCallback } from "react";
import { Shell, type Tab } from "@/shell/Shell.tsx";
import { About } from "./About.tsx";
import { Pattern } from "./Pattern.tsx";
import { Schedule } from "./Schedule.tsx";
import { isTooLongToShare, useCronState, writeLink, type CronTab } from "./state.ts";

const TABS: readonly Tab<CronTab>[] = [
  { id: "cron", label: "Schedule" },
  { id: "regex", label: "Pattern" },
];

export function CronPage() {
  const { state, change, isAboutOpen, setAbout } = useCronState();
  const setTab = useCallback((tab: CronTab) => change({ tab }), [change]);

  return (
    <Shell
      app="cron"
      title="Cron & Regex"
      tabs={TABS}
      tab={state.tab}
      onTab={setTab}
      shareLink={() => writeLink(state, window.location.href)}
      shareGap={isTooLongToShare(state) ? "The link leaves the text out: it is too long." : undefined}
      shareNote="A link that opens this page with what is in it now"
      isAboutOpen={isAboutOpen}
      onAbout={setAbout}
      about={<About />}
      footerNote="Runs in your browser. Nothing you type is sent anywhere."
    >
      {state.tab === "cron" ? (
        <Schedule expr={state.expr} zone={state.zone} onChange={change} />
      ) : (
        <Pattern pattern={state.pattern} flags={state.flags} text={state.text} onChange={change} />
      )}
    </Shell>
  );
}
