import { useCallback, useEffect, useMemo, useRef } from "react";
import { Shell, type Shortcut, type Tab } from "@/shell/Shell.tsx";
import { About } from "./About.tsx";
import { Compare } from "./Compare.tsx";
import type { ComparisonHandle } from "./Comparison.tsx";
import { Patch } from "./Patch.tsx";
import { useDiffPage, type DiffTab } from "./state.ts";
import styles from "./threads.module.css";

const TABS: readonly Tab<DiffTab>[] = [
  { id: "compare", label: "Compare" },
  { id: "patch", label: "Patch" },
];

export function DiffPage() {
  const page = useDiffPage();
  const { state, change, setEditing, isAboutOpen, setAbout } = page;
  const { tab } = state.kept;
  const comparison = useRef<ComparisonHandle>(null);
  const setTab = useCallback((tab: DiffTab) => change({ tab }), [change]);

  // Whoever asked to type gets the first field that waits for a text.
  const isAsked = useRef(false);
  const onEdit = useCallback(
    (isEditing: boolean) => {
      isAsked.current = isEditing;
      setEditing(isEditing);
    },
    [setEditing],
  );
  useEffect(() => {
    if (!isAsked.current) return;
    isAsked.current = false;
    const fields = [...document.querySelectorAll<HTMLTextAreaElement>("#main textarea")];
    (fields.find(({ value }) => !value) ?? fields[0])?.focus();
  });

  const shortcuts = useMemo<readonly Shortcut[]>(
    () => [
      { keys: ["j", "ArrowDown"], label: "Next change", run: () => comparison.current?.step(1) ?? false },
      { keys: ["k", "ArrowUp"], label: "Previous change", run: () => comparison.current?.step(-1) ?? false },
      { keys: ["e"], label: "Edit the two texts", run: () => (tab === "compare" ? onEdit(true) : false) },
    ],
    [tab, onEdit],
  );
  const onMainField = useCallback(() => onEdit(true), [onEdit]);

  return (
    <Shell
      app="diff"
      title="Diff Checker"
      tabs={TABS}
      tab={tab}
      onTab={setTab}
      shortcuts={shortcuts}
      onMainField={onMainField}
      isAboutOpen={isAboutOpen}
      onAbout={setAbout}
      about={<About />}
      footerNote="Runs in your browser. Nothing you paste is sent anywhere."
    >
      <div className={styles.page}>
        {tab === "compare" ? (
          <Compare page={page} comparison={comparison} onEdit={onEdit} />
        ) : (
          <Patch page={page} comparison={comparison} />
        )}
      </div>
    </Shell>
  );
}
