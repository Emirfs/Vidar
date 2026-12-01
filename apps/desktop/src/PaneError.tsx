/**
 * Keeps one broken view from blanking the whole window: a pane whose content throws while rendering shows
 * what went wrong and a way to try again, and every other pane, the sidebar and the tabs keep working.
 */
import { Component, type ErrorInfo, type ReactNode } from "react";
import { t } from "./i18n.tsx";

export class PaneError extends Component<{ children: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("A pane failed to render:", error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="pane-error" role="alert">
        <strong>{t("This view could not be shown.")}</strong>
        <p className="muted">{error.message}</p>
        <button
          type="button"
          className="button button-secondary"
          onClick={() => this.setState({ error: undefined })}
        >
          {t("Try again")}
        </button>
      </div>
    );
  }
}
