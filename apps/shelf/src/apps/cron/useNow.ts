import { useEffect, useState } from "react";
import { useIsHydrated } from "@/shell/hydrated.ts";

/** The time, moved on every half minute while the page can be seen. Null in the prerendered page, which has no now. */
export function useNow(): Date | null {
  const isHydrated = useIsHydrated();
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const update = () => {
      if (document.visibilityState === "visible") setNow(new Date());
    };
    const timer = window.setInterval(update, 30_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  return isHydrated ? now : null;
}
