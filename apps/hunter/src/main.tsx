import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { createInbox } from "./app/inbox";
import "./styles/app.css";

// Listens before anything is asked, so that a link sent meanwhile is not lost.
const inbox = createInbox(window);

createRoot(document.getElementById("root") as HTMLElement).render(<App inbox={inbox} />);
