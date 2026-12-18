/**
 * Keeps one broken view from blanking the whole window: a pane (or the right panel's view) whose content
 * throws while rendering shows what went wrong, a way back, a way to close it and a way to try again, and
 * every other pane, the sidebar and the tabs keep working. Esc in it goes back (else closes); the window's
 * keys (Ctrl+[, Ctrl+W) keep working, as they live outside it.
 */
import { Component, createRef, type ErrorInfo, type ReactNode } from "react";
import { t } from "./i18n.tsx";

interface Props {
  children: ReactNode;
  /** The way back from the broken view; no button without one. */
  onBack?: (() => void) | undefined;
  /** Closes what holds the broken view (the pane, the right panel's view); no button without one. */
  onClose?: (() => void) | undefined;
}

export class PaneError extends Component<Props, { error?: Error }> {
  override state: { error?: Error } = {};
  readonly #box = createRef<HTMLDivElement>();

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("A pane failed to render:", error, info.componentStack);
  }

  override componentDidUpdate(_props: Props, before: { error?: Error }): void {
    // The view took the focus down with it: the first way out takes it, so Esc and Enter work at once.
    const active = document.activeElement;
    if (this.state.error && !before.error && (!active || active === document.body))
      this.#box.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { onBack, onClose } = this.props;
    const out = onBack ?? onClose;
    return (
      <div
        ref={this.#box}
        className="pane-error"
        role="alert"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !out) return;
          event.preventDefault();
          event.stopPropagation();
          out();
        }}
      >
        <strong>{t("This view could not be shown.")}</strong>
        <p className="muted">{error.message}</p>
        <div className="row-actions">
          {onBack && (
            <button type="button" className="button button-primary" onClick={onBack}>
              {t("Back")}
            </button>
          )}
          {onClose && (
            <button type="button" className="button button-secondary" onClick={onClose}>
              {t("Close")}
            </button>
          )}
          <button
            type="button"
            className="button button-secondary"
            onClick={() => this.setState({ error: undefined })}
          >
            {t("Try again")}
          </button>
        </div>
      </div>
    );
  }
}
