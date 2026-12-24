import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { intoApp } from "./domain/addresses";
import "./styles/app.css";

// The live page's addresses, /admin and /admin.html, lead into the app; the tab after their # leads on to it.
const into = intoApp(window.location);
if (into) window.history.replaceState(null, "", into);

createRoot(document.getElementById("root") as HTMLElement).render(<App />);
