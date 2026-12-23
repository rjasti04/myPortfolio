import { type ComponentType, lazy } from "react";
import { updateOffer } from "./updates";

const online = () => new Promise((resolve) => window.addEventListener("online", resolve, { once: true }));

/**
 * A deploy deletes the files of the build before it, so a page that is still
 * open can ask for one that is gone. That is answered with an offer to reload.
 * Without a network it is no new version: the file is asked for again later.
 * Until it comes the part never arrives, which leaves its prerendered markup on
 * the page. A failure would remove it.
 */
async function load<T>(importer: () => Promise<T>): Promise<T> {
  try {
    return await importer();
  } catch (error) {
    console.warn("Part of the page failed to load:", error);
    if (navigator.onLine) updateOffer.set(true);
    await online();
    return load(importer);
  }
}

/** A component whose code loads after the page shows, or when it is first needed. */
export const lazyPart = <Props>(importer: () => Promise<{ default: ComponentType<Props> }>) =>
  lazy(() => load(importer));
