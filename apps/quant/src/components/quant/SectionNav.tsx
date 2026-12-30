import { useLocation } from "react-router-dom";
import { PairedViewSwitch } from "@/components/ui";

const RESULTS = [
  { to: "/backtests", label: "Backtests" },
  { to: "/validation", label: "Report" },
  { to: "/compare", label: "Compare" },
];

const OPERATIONS = [
  { to: "/data", label: "Data" },
  { to: "/alerts", label: "Alerts" },
];

/** The three pages behind the masthead's Results item. */
export function ResultsNav() {
  const { pathname } = useLocation();
  return (
    <PairedViewSwitch
      ariaLabel="Results views"
      items={RESULTS.map((item) => ({ ...item, active: pathname.startsWith(item.to) }))}
    />
  );
}

/** The two pages behind the masthead's Data and alerts item. */
export function DataNav({ openAlerts }: { openAlerts?: number }) {
  const { pathname } = useLocation();
  return (
    <PairedViewSwitch
      ariaLabel="Data and alerts views"
      items={OPERATIONS.map((item) => ({
        ...item,
        active: pathname.startsWith(item.to),
        badge: item.to === "/alerts" && openAlerts ? openAlerts : undefined,
      }))}
    />
  );
}
