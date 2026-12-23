import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { App } from "./app/App";
import { watchForErrors } from "./app/errors";
import { startRouter } from "./app/route";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");

const page = (
  <StrictMode>
    <App />
  </StrictMode>
);

watchForErrors();
startRouter();
// The dev server's page is not prerendered.
if (root.firstElementChild) hydrateRoot(root, page);
else createRoot(root).render(page);
