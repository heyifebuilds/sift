import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { installProblemReporting } from "./lib/errors";
import "./styles.css";

// Report errors nothing else catches (what failed and where, never the message).
installProblemReporting();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

// Offline support: the whole app runs client-side, so once cached it works
// with no connection at all, the strongest possible proof that files are
// processed locally. Production only (a SW would fight Vite's dev server).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // offline support is progressive enhancement; the app works without it
    });
  });
}
