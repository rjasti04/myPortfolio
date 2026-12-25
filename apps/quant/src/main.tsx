import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/global.css";
import { App } from "./App";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Quant root element #root is missing.");
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
