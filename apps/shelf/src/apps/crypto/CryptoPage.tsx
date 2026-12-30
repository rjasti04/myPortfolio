import { useCallback, useState } from "react";
import { Shell, type Tab } from "@/shell/Shell.tsx";
import { About } from "./About.tsx";
import { Everything } from "./Everything.tsx";
import { Generate } from "./Generate.tsx";
import { Jwt } from "./Jwt.tsx";
import { useCryptoSettings, writeLink, type CryptoTab } from "./state.ts";
import { Time } from "./Time.tsx";
import { NOTHING_TYPED, type SetTyped } from "./typed.ts";

const TABS: readonly Tab<CryptoTab>[] = [
  { id: "encoders", label: "Everything" },
  { id: "generators", label: "Generate" },
  { id: "jwt", label: "JWT" },
  { id: "time", label: "Time" },
];

export function CryptoPage() {
  const { settings, change, isAboutOpen, setAbout } = useCryptoSettings();
  const [typed, setAll] = useState(NOTHING_TYPED);
  const setTyped = useCallback<SetTyped>((next) => setAll((typed) => ({ ...typed, ...next })), []);
  const setTab = useCallback((tab: CryptoTab) => change({ tab }), [change]);

  return (
    <Shell
      app="crypto"
      title="Crypto & Encoders"
      tabs={TABS}
      tab={settings.tab}
      onTab={setTab}
      shareLink={() => writeLink(settings, window.location.href)}
      shareNote="A link to this view and its settings. Nothing you typed is in it."
      isAboutOpen={isAboutOpen}
      onAbout={setAbout}
      about={<About />}
      footerNote="Runs in your browser. Nothing you type is stored or sent anywhere."
    >
      {settings.tab === "encoders" && (
        <Everything settings={settings} typed={typed} setTyped={setTyped} onChange={change} />
      )}
      {settings.tab === "generators" && (
        <Generate settings={settings} typed={typed} setTyped={setTyped} onChange={change} />
      )}
      {settings.tab === "jwt" && <Jwt typed={typed} setTyped={setTyped} />}
      {settings.tab === "time" && <Time typed={typed} setTyped={setTyped} />}
    </Shell>
  );
}
