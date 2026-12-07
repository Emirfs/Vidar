/**
 * Quick actions: saved prompts the composer's "Quick actions" chip and the palette insert. Shared ones are
 * offered to everyone on the team; only the person who saved one can change or remove it.
 */
import type { QuickAction } from "@vidar/protocol";
import { useState } from "react";
import { t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { isTeam, useAction, userName } from "./ui.tsx";

function QuickActionRow({ action, onEdit }: { action: QuickAction; onEdit?: () => void }) {
  const { workspace, request } = useStore();
  const remove = useAction(() => request({ type: "quick_action_delete", quickActionId: action.id }));
  const mine = action.ownerUserId === workspace?.team.me.userId;
  return (
    <li className="project-row">
      <div className="project-text">
        <span className="project-name">
          {action.title} {action.shared && isTeam(workspace) && <span className="pill">{t("Shared")}</span>}
        </span>
        <span className="muted quick-action-text">{action.text}</span>
        {!mine && (
          <span className="field-hint">
            {t("From {name}", { name: userName(action.ownerUserId, workspace) })}
          </span>
        )}
      </div>
      <span />
      {mine ? (
        <div className="row-actions">
          <button type="button" className="button button-secondary button-small" onClick={onEdit}>
            {t("Edit")}
          </button>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={remove.busy}
            onClick={() => void remove.trigger()}
          >
            {t("Delete")}
          </button>
        </div>
      ) : (
        <span />
      )}
      {remove.error && (
        <span className="inline-error project-error" role="alert">
          {remove.error}
        </span>
      )}
    </li>
  );
}

export function QuickActionsSettings() {
  const { workspace, request } = useStore();
  const [editing, setEditing] = useState<string>();
  /** The form is open: a new quick action is being typed, or one is being edited. */
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [shared, setShared] = useState(false);
  const reset = () => {
    setFormOpen(false);
    setEditing(undefined);
    setTitle("");
    setText("");
    setShared(false);
  };
  const save = useAction(
    () =>
      request({
        type: "quick_action_save",
        ...(editing ? { quickActionId: editing } : {}),
        title: title.trim(),
        text,
        shared,
      }),
    reset,
  );
  const actions = workspace?.quickActions ?? [];
  const canEdit = workspace?.team.me.role !== "viewer";
  const ready = title.trim() !== "" && text.trim() !== "";

  return (
    <section className="panel" aria-labelledby="quick-actions-title">
      <div className="panel-head">
        <h2 className="panel-title" id="quick-actions-title">
          {t("Quick actions")}
        </h2>
        <span className="pill">{actions.length}</span>
      </div>
      {actions.length === 0 ? (
        <p className="muted empty-line">
          {t("No quick actions yet. Save a prompt you type often; the message box and Ctrl+K offer it.")}
        </p>
      ) : (
        <ul className="project-list">
          {actions.map((action) => (
            <QuickActionRow
              key={action.id}
              action={action}
              onEdit={() => {
                setEditing(action.id);
                setFormOpen(true);
                setTitle(action.title);
                setText(action.text);
                setShared(action.shared);
                save.clear();
              }}
            />
          ))}
        </ul>
      )}
      {/* The form waits behind a button, so an empty list is one line and nothing takes the keyboard. */}
      {canEdit && !formOpen && (
        <div className="row-actions">
          <button type="button" className="button button-secondary" onClick={() => setFormOpen(true)}>
            {t("Add quick action")}
          </button>
        </div>
      )}
      {canEdit && formOpen && (
        <form
          className="dialog-form quick-action-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready && !save.busy) void save.trigger();
          }}
        >
          <label className="field">
            <span className="field-label">{t("Title")}</span>
            <input
              value={title}
              maxLength={80}
              placeholder={t("Review the diff")}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">{t("Text")}</span>
            <textarea
              value={text}
              rows={4}
              maxLength={8000}
              placeholder={t("What the message box gets when you pick it")}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          {isTeam(workspace) && (
            <label className="check">
              <input type="checkbox" checked={shared} onChange={(event) => setShared(event.target.checked)} />
              {t("Share with the team")}
            </label>
          )}
          <div className="row-actions">
            <button type="submit" className="button button-primary" disabled={!ready || save.busy}>
              {editing ? t("Save changes") : t("Add quick action")}
            </button>
            <button type="button" className="button button-secondary" onClick={reset}>
              {t("Cancel")}
            </button>
          </div>
          {save.error && (
            <p className="inline-error" role="alert">
              {save.error}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
