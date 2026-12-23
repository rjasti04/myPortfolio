import { type KeyboardEvent, Suspense, useRef, useState } from "react";
import { useView } from "@/app/route";
import { Icon } from "@/components/Icon";
import { NextSection } from "@/components/NextSection";
import { lazyPart } from "@/lib/lazy-part";
import { ReportControls } from "./ReportControls";
import { SessionPanel } from "./SessionPanel";

const ReportPanel = lazyPart(() => import("./ReportPanel"));

const TABS = [
  { id: "app", label: "App activity", icon: "chart-line" },
  { id: "session", label: "Session activity", icon: "user" },
] as const;
type Tab = (typeof TABS)[number]["id"];

export default function ActivitySection() {
  const isOnShow = useView().section === "activity";
  const [tab, setTab] = useState<Tab>("app");
  const isReportOpen = isOnShow && tab === "app";
  // Its code comes with the first look at it, and stays.
  const [wasReportOpen, setWasReportOpen] = useState(false);
  if (isReportOpen && !wasReportOpen) setWasReportOpen(true);

  const noReport = <div className="admin-panel" id="app-act-overview" />;
  return (
    <>
      <h1 className="section-title">Activity</h1>
      <div className="act-nav admin-embed">
        <Tabs selected={tab} onSelect={setTab} />
        <ReportControls isShown={tab === "app"} />
      </div>
      <div
        className="act-panel admin-embed"
        id="act-panel-app"
        role="tabpanel"
        aria-labelledby="act-tab-app"
        hidden={tab !== "app"}
      >
        <p className="act-panel-intro">Aggregate site metrics, device mix, and assistant usage across recent visits.</p>
        {wasReportOpen ? (
          <Suspense fallback={noReport}>
            <ReportPanel isOpen={isReportOpen} />
          </Suspense>
        ) : (
          noReport
        )}
      </div>
      <div
        className="act-panel"
        id="act-panel-session"
        role="tabpanel"
        aria-labelledby="act-tab-session"
        hidden={tab !== "session"}
      >
        <p className="act-panel-intro">
          Live telemetry trace of your current visit: Browser → FastAPI → Kafka → PostgreSQL.
        </p>
        <SessionPanel isOpen={isOnShow && tab === "session"} />
      </div>
      <noscript>
        <div className="noscript-message noscript-message--accent">
          <Icon name="exclamation-circle" className="noscript-message__icon" />
          <p>JavaScript is required to view your session activity.</p>
        </div>
      </noscript>
      <NextSection to="contact" />
    </>
  );
}

/** One stop for the Tab key. The arrow keys select a tab as they go to it. */
function Tabs({ selected, onSelect }: { selected: Tab; onSelect: (tab: Tab) => void }) {
  const buttons = useRef(new Map<Tab, HTMLButtonElement | null>());

  function onKeyDown(event: KeyboardEvent) {
    const at = TABS.findIndex(({ id }) => id === selected);
    const next = {
      ArrowRight: TABS[(at + 1) % TABS.length],
      ArrowLeft: TABS.at(at - 1),
      Home: TABS[0],
      End: TABS.at(-1),
    }[event.key];
    if (!next) return;
    event.preventDefault();
    onSelect(next.id);
    buttons.current.get(next.id)?.focus();
  }

  return (
    <div className="act-tabs" id="act-tabs" role="tablist" aria-label="Activity views" onKeyDown={onKeyDown}>
      {TABS.map(({ id, label, icon }) => (
        <button
          key={id}
          ref={(button) => {
            buttons.current.set(id, button);
          }}
          type="button"
          className="act-tab"
          role="tab"
          id={`act-tab-${id}`}
          data-tab={id}
          aria-controls={`act-panel-${id}`}
          aria-selected={id === selected}
          tabIndex={id === selected ? undefined : -1}
          onClick={() => onSelect(id)}
        >
          <Icon name={icon} />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}
