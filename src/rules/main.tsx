import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { RulesPage } from "./RulesPage";
import "./rules.css";

// A render error would otherwise leave a blank dark page. Nothing is reported
// anywhere: the files are only in this tab's memory.
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="start" role="alert">
        <p className="mono">Something went wrong</p>
        <p>The page hit an error. Your files were not changed and nothing was uploaded. Reload and open them again.</p>
        <button className="btn go" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Boundary>
      <RulesPage />
    </Boundary>
  </StrictMode>,
);
