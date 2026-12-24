import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { intoApp } from "./domain/addresses";
import "./styles/app.css";

// `/admin` and `/admin.html` are the live page's: their tab, after the `#`, leads on from here.
const into = intoApp(window.location);
if (into) window.history.replaceState(null, "", into);

createRoot(document.getElementById("root") as HTMLElement).render(<App />);
