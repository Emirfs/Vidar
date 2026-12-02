import "./legacyStorage.ts";
import "@fontsource-variable/cinzel";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { installDaylight } from "./daylight.ts";
import { installGlassLight } from "./glassLight.ts";
import { keepTipsOnScreen } from "./keys.tsx";
import { registerServiceWorker } from "./pwa.ts";

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");
installGlassLight();
installDaylight();
keepTipsOnScreen();
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
registerServiceWorker();
