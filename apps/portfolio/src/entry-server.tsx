import { text } from "node:stream/consumers";
import { StrictMode } from "react";
import { prerenderToNodeStream } from "react-dom/static";
import { App } from "./app/App";

/** The page's markup, written into dist/index.html by scripts/finish-build.mjs. */
export async function render(): Promise<string> {
  const { prelude } = await prerenderToNodeStream(
    <StrictMode>
      <App />
    </StrictMode>,
    {
      // By default React moves large parts out of place and swaps them in with
      // an inline script, which the CSP blocks and a reader without JS never runs.
      progressiveChunkSize: Infinity,
      onError(error) {
        throw error;
      },
    },
  );
  return text(prelude);
}
