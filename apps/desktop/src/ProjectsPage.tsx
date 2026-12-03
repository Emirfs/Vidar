import { isBusy, type Project } from "@vidar/protocol";
import { useState } from "react";
import { t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { RepositoryInspector } from "./RepositoryInspector.tsx";
import { useOpenRepository } from "./repositories.tsx";
import { useStore } from "./store.tsx";
import { TestHostsPanel } from "./TestHostsPanel.tsx";
import { useAction } from "./ui.tsx";

function ProjectRow({ project, inspect }: { project: Project; inspect: () => void }) {
  const { workspace, request } = useStore();
  const { newRun, open } = useNav();
  const remove = useAction(() => request({ type: "project_remove", projectId: project.id }));
  const working = (workspace?.runs ?? []).filter(
    (r) => r.projectId === project.id && isBusy(r.status),
  ).length;
  return (
    <li className="project-row">
      <div className="project-text">
        <span className="project-name">{project.name}</span>
        <span className="mono muted project-path">{project.path}</span>
      </div>
      <span className="muted">{working > 0 ? t("{count} working", { count: working }) : ""}</span>
      <div className="row-actions">
        {workspace?.team.me.role === "owner" && (
          <>
            <button
              type="button"
              className="button button-secondary button-small"
              title={t("Open the Git client (Ctrl+click: new tab, Shift+click: beside)")}
              onClick={(event) => open({ page: "git", projectId: project.id }, event)}
            >
              Git
            </button>
            <button type="button" className="button button-secondary button-small" onClick={inspect}>
              {t("Inspect")}
            </button>
          </>
        )}
        <button
          type="button"
          className="button button-primary button-small"
          onClick={() => newRun(project.path)}
        >
          {t("New run")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={remove.busy}
          onClick={() => remove.trigger()}
        >
          {t("Remove")}
        </button>
      </div>
      {remove.error && (
        <span className="inline-error project-error" role="alert">
          {remove.error}
        </span>
      )}
    </li>
  );
}

function Suggestion({ path }: { path: string }) {
  const { request } = useStore();
  const add = useAction(() => request({ type: "project_add", path }));
  const openRepository = useOpenRepository();
  const [gitError, setGitError] = useState<string>();
  return (
    <li className="project-row">
      <div className="project-text">
        <span className="project-name">{path.split(/[\\/]/).pop()}</span>
        <span className="mono muted project-path">{path}</span>
      </div>
      <span />
      <div className="row-actions">
        <button
          type="button"
          className="button button-secondary button-small"
          title={t("Open the Git client (Ctrl+click: new tab, Shift+click: beside)")}
          disabled={add.busy}
          onClick={(event) =>
            void openRepository({ path, name: path.split(/[\\/]/).pop() ?? path }, event).then(setGitError)
          }
        >
          Git
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={add.busy}
          onClick={() => add.trigger()}
        >
          {t("Add")}
        </button>
      </div>
      {(add.error ?? gitError) && (
        <span className="inline-error project-error" role="alert">
          {add.error ?? gitError}
        </span>
      )}
    </li>
  );
}

export function ProjectsPage() {
  const { workspace, request } = useStore();
  const [path, setPath] = useState("");
  const [selected, setSelected] = useState<string>();
  const add = useAction(
    () => request({ type: "project_add", path: path.trim() }),
    () => setPath(""),
  );
  const projects = workspace?.projects ?? [];
  const suggestions = workspace?.suggestions ?? [];
  const project = projects.find((entry) => entry.id === selected);

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Projects")}</h1>
          <p className="title-line">{t("Folders runs can work in. Each run works inside one project.")}</p>
        </div>
      </div>

      <section className="panel" aria-labelledby="projects-title">
        <div className="panel-head">
          <h2 className="panel-title" id="projects-title">
            {t("Your projects")}
          </h2>
          <span className="pill">{projects.length}</span>
        </div>
        {projects.length === 0 ? (
          <p className="muted empty-line">
            {t("No projects yet. Add a folder below or pick one of the suggestions.")}
          </p>
        ) : (
          <ul className="project-list">
            {projects.map((p) => (
              <ProjectRow key={p.id} project={p} inspect={() => setSelected(p.id)} />
            ))}
          </ul>
        )}
        <form
          className="add-project"
          onSubmit={(event) => {
            event.preventDefault();
            if (path.trim()) void add.trigger();
          }}
        >
          <input
            value={path}
            placeholder="C:\\path\\to\\folder"
            aria-label={t("Folder path")}
            onChange={(event) => {
              setPath(event.target.value);
              add.clear();
            }}
          />
          <button type="submit" className="button button-primary" disabled={!path.trim() || add.busy}>
            {t("Add folder")}
          </button>
        </form>
        {add.error && (
          <p className="inline-error" role="alert">
            {add.error}
          </p>
        )}
      </section>
      {project && workspace?.team.me.role === "owner" && (
        <RepositoryInspector key={project.id} project={project} close={() => setSelected(undefined)} />
      )}

      {suggestions.length > 0 && (
        <section className="panel" aria-labelledby="suggestions-title">
          <div className="panel-head">
            <h2 className="panel-title" id="suggestions-title">
              {t("Git repositories found on this computer")}
            </h2>
            <span className="pill">{suggestions.length}</span>
          </div>
          <ul className="project-list">
            {suggestions.map((s) => (
              <Suggestion key={s} path={s} />
            ))}
          </ul>
        </section>
      )}
      <TestHostsPanel />
    </div>
  );
}
