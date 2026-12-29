import { useEffect, useState } from "react";

/** `lg` in the classes. From here the tabs are across the top, below it in a bar at the foot. */
const DESKTOP = "(min-width: 1024px)";

export function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(() => window.matchMedia(DESKTOP).matches);
  useEffect(() => {
    const media = window.matchMedia(DESKTOP);
    const onChange = () => setIsDesktop(media.matches);
    media.addEventListener("change", onChange);
    onChange();
    return () => media.removeEventListener("change", onChange);
  }, []);
  return isDesktop;
}
