/**
 * Saved layouts (templates) and the service's snapshots of the last layouts. A template can be exported
 * as a JSON file (the service answers `layout_template_export` with `layout_template`, which the store
 * downloads) and imported from one; applying a template or restoring a snapshot keeps the replaced layout
 * as a snapshot, so either can be undone.
 */
import { Layout, type LayoutSnapshotView, type LayoutTemplateView } from "@vidar/protocol";
import { useRef, useState } from "react";
import { locale, plural, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction } from "./ui.tsx";

const tabCount = (tabs: number) => plural(tabs, "{count} tab", "{count} tabs");

/** Reads an exported template (`{ name, layout }`) or a bare layout; the file's name names a bare one. */
async function readTemplateFile(file: File): Promise<{ name: string; layout: Layout }> {
  let data: unknown;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error(t("This file is not JSON."));
  }
  const wrapped = data as { name?: unknown; layout?: unknown } | null;
  const layout = Layout.safeParse(wrapped && "layout" in wrapped ? wrapped.layout : data);
  if (!layout.success) throw new Error(t("This file holds no Vidar layout."));
  const fromFile = file.name.replace(/(\.(vidar|cockpit)-layout)?\.json$/i, "");
  const name = typeof wrapped?.name === "string" && wrapped.name.trim() ? wrapped.name : fromFile;
  return { name: name.trim().slice(0, 80) || t("Imported layout"), layout: layout.data };
}

function TemplateRow({ template }: { template: LayoutTemplateView }) {
  const { request } = useStore();
  const apply = useAction(() => request({ type: "layout_template_apply", templateId: template.id }));
  const exportFile = useAction(() => request({ type: "layout_template_export", templateId: template.id }));
  const remove = useAction(() => request({ type: "layout_template_delete", templateId: template.id }));
  const error = apply.error ?? exportFile.error ?? remove.error;
  return (
    <li className="project-row">
      <div className="project-text">
        <span className="project-name">{template.name}</span>
        <span className="muted">
          {t("{tabs} · saved {time}", { tabs: tabCount(template.tabs), time: timeAgo(template.savedAt) })}
        </span>
      </div>
      <span />
      <div className="row-actions">
        <button
          type="button"
          className="button button-primary button-small"
          disabled={apply.busy}
          onClick={() => void apply.trigger()}
        >
          {t("Apply")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={exportFile.busy}
          title={t("Download as a JSON file")}
          onClick={() => void exportFile.trigger()}
        >
          {t("Export")}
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
      {error && (
        <span className="inline-error project-error" role="alert">
          {error}
        </span>
      )}
    </li>
  );
}

function SnapshotRow({ snapshot }: { snapshot: LayoutSnapshotView }) {
  const { request } = useStore();
  const restore = useAction(() => request({ type: "layout_snapshot_restore", snapshotId: snapshot.id }));
  return (
    <li className="project-row">
      <div className="project-text">
        <span className="project-name">{timeAgo(snapshot.at)}</span>
        <span className="muted">
          {tabCount(snapshot.tabs)} · {new Date(snapshot.at).toLocaleString(locale())}
        </span>
      </div>
      <span />
      <div className="row-actions">
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={restore.busy}
          onClick={() => void restore.trigger()}
        >
          {t("Restore")}
        </button>
      </div>
      {restore.error && (
        <span className="inline-error project-error" role="alert">
          {restore.error}
        </span>
      )}
    </li>
  );
}

export function LayoutSettings() {
  const { workspace, request } = useStore();
  const [name, setName] = useState("");
  const [importError, setImportError] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const save = useAction(
    () => request({ type: "layout_template_save", name: name.trim() }),
    () => setName(""),
  );
  const importTemplate = useAction((template: { name: string; layout: Layout }) =>
    request({ type: "layout_template_save", ...template }),
  );
  const templates = workspace?.layoutTemplates ?? [];
  const snapshots = workspace?.layoutSnapshots ?? [];

  return (
    <>
      <section className="panel" aria-labelledby="layout-templates-title">
        <div className="panel-head">
          <h2 className="panel-title" id="layout-templates-title">
            {t("Saved layouts")}
          </h2>
          <span className="pill">{templates.length}</span>
        </div>
        {templates.length === 0 ? (
          <p className="muted empty-line">
            {t(
              "No saved layouts yet. Save the tabs and panes you have now under a name to come back to them.",
            )}
          </p>
        ) : (
          <ul className="project-list">
            {templates.map((template) => (
              <TemplateRow key={template.id} template={template} />
            ))}
          </ul>
        )}
        <form
          className="add-project"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() && !save.busy) void save.trigger();
          }}
        >
          <input
            value={name}
            maxLength={80}
            placeholder={t("Name, e.g. Review")}
            aria-label={t("Layout name")}
            onChange={(event) => {
              setName(event.target.value);
              save.clear();
            }}
          />
          <button type="submit" className="button button-primary" disabled={!name.trim() || save.busy}>
            {t("Save current layout")}
          </button>
          <button
            type="button"
            className="button button-secondary"
            disabled={importTemplate.busy}
            onClick={() => fileInput.current?.click()}
          >
            {t("Import…")}
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              setImportError(undefined);
              readTemplateFile(file).then(
                (template) => void importTemplate.trigger(template),
                (error: unknown) => setImportError(error instanceof Error ? error.message : String(error)),
              );
            }}
          />
        </form>
        {(save.error ?? importTemplate.error ?? importError) && (
          <p className="inline-error" role="alert">
            {save.error ?? importTemplate.error ?? importError}
          </p>
        )}
        <p className="field-hint">{t("A saved layout with the same name is replaced.")}</p>
      </section>

      <section className="panel" aria-labelledby="layout-snapshots-title">
        <div className="panel-head">
          <h2 className="panel-title" id="layout-snapshots-title">
            {t("Recent layouts")}
          </h2>
          <span className="pill">{snapshots.length}</span>
        </div>
        <p className="field-hint">
          {t(
            "Vidar keeps your last ten layouts: one every few minutes while you change it, and the one a saved layout or a restore replaced. Restoring one keeps the current layout here too.",
          )}
        </p>
        {snapshots.length === 0 ? (
          <p className="muted empty-line">{t("Nothing kept yet.")}</p>
        ) : (
          <ul className="project-list">
            {snapshots.map((snapshot) => (
              <SnapshotRow key={snapshot.id} snapshot={snapshot} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
