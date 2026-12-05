import { Component, type ErrorInfo, type ReactNode } from "react";
import { track } from "../lib/analytics";
import { reportProblem } from "../lib/errors";

// A render error used to blank the whole screen (Sift has a pure-black
// background, so an unhandled throw looked like a dead page). This boundary
// catches it and shows a recoverable, on-brand fallback instead. Nothing about
// the user's file is touched: it lives only in memory and is lost on reload,
// which is exactly the privacy promise, so we say so.

type Props = { children: ReactNode };
type State = { hasError: boolean };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Log for local debugging. No data leaves the browser here.
    console.error("Sift caught a render error:", error, info.componentStack);
    // Count-only signal (error NAME, never the user's data or file contents)
    // so a crash in the wild is visible instead of dying silently.
    track("error_boundary_hit", { name: error.name });
    reportProblem("render_crash", error);
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="error-boundary" role="alert">
        <p className="error-boundary-label">SOMETHING WENT WRONG</p>
        <p className="error-boundary-body">
          Sift hit an unexpected error. Your file never left your browser and nothing was uploaded
          or saved, so reloading is safe. If it keeps happening on the same file, that file may have
          an odd shape worth a feedback note.
        </p>
        <button className="btn primary" onClick={() => window.location.reload()}>
          Reload Sift
        </button>
      </div>
    );
  }
}
