import "./legacyStorage.ts";
import "@fontsource-variable/cinzel";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import "./styles/faces.css";
import "./styles/home-cards.css";
import "./styles/thread.css";
import "./styles/composer.css";
import "./styles/shell.css";
import "./styles/panel.css";
import "./styles/nav.css";
import "./styles/jira-writes.css";
import "./styles/usage-bars.css";
import "./styles/notes.css";
import "./styles/github.css";
import "./styles/boxes.css";
import "./styles/crew.css";
import "./styles/usage.css";
import "./styles/fresh-start.css";
import "./styles/look.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { keepTipsOnScreen } from "./keys.tsx";
import { registerServiceWorker } from "./pwa.ts";

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");
keepTipsOnScreen();
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
registerServiceWorker();
