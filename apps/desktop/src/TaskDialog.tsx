/**
 * Create or edit a task: what to do (title and description, which together are the run's prompt), where
 * (a folder), who does it (an engine, with a model and account for Vidar's own), and where it sits on the
 * board (column, priority, labels). "Create and start" also starts its run.
 */
import { currentModels, type EngineId, type Task, type TaskPriority, TaskStatus } from "@vidar/protocol";
import { useEffect, useId, useRef, useState } from "react";
import { FolderInput, lastFolder } from "./FolderInput.tsx";
import { t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { offeredModels } from "./offeredModels.ts";
import { useStore } from "./store.tsx";
import { folderLabel, MachinePicker, PRIORITY_LABEL, TASK_STATUS_LABEL, useAction } from "./ui.tsx";

/** Labels as typed: comma-separated, trimmed, no repeats. */
const parseLabels = (text: string) => [...new Set(text.split(",").map((l) => l.trim()))].filter(Boolean);

export function TaskDialog({
  task,
  status,
  onClose,
}: {
  task?: Task;
  /** The column a new task goes to. */
  status?: Task["status"];
  onClose: () => void;
}) {
  const { workspace, models, request } = useStore();
  const { open } = useNav();
  const [machineId, setMachineId] = useState(task?.machineId ?? "");
  const machine = workspace?.machines.list.find((m) => m.id === machineId);
  // A second PC offers its own engines; a task there keeps whatever engine it was given until it is online.
  const engines = machineId ? (machine?.info?.engines ?? []) : (workspace?.engines ?? []);
  const accounts = workspace?.accounts ?? [];
  const home = workspace?.homeDir;
  /** A Jira task: Jira owns its title, description and status, and the service keeps them on save. */
  const fromJira = Boolean(task && workspace?.tasks.find((t) => t.task.id === task.id)?.jira);
  const [assigneeId, setAssigneeId] = useState(task?.assigneeId ?? "");
  const [botId, setBotId] = useState(task?.botId ?? "");
  const bots = workspace?.bots ?? [];
  const bot = bots.find((b) => b.id === botId);
  const [title, setTitle] = useState(task?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [folder, setFolder] = useState(
    task?.machineId ? (task.cwd ?? "") : task?.cwd ? folderLabel(task.cwd, home) : lastFolder(),
  );
  const [engine, setEngine] = useState<EngineId>(
    task?.engine ??
      (models.length > 0 ? "vidar" : (engines.find((e) => e.ok && e.id !== "vidar")?.id ?? "claude")),
  );
  const [model, setModel] = useState(task?.model ?? "");
  const [accountId, setAccountId] = useState(task?.accountId ?? "");
  const [column, setColumn] = useState<Task["status"]>(task?.status ?? status ?? "todo");
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? "normal");
  const [labels, setLabels] = useState(task?.labels.join(", ") ?? "");
  const titleRef = useRef<HTMLInputElement>(null);
  const modelListId = useId();

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    titleRef.current?.focus();
    return () => previous?.focus();
  }, []);

  const vidar = engine === "vidar";
  const chosenModel = models.find((m) => m.ref === model.trim());
  // A second PC runs Vidar's engine with its own accounts: its models, when it says which.
  const machineModels = machineId ? machine?.info?.models : undefined;
  const listedModels = machineId
    ? currentModels(machineModels ?? [], model.trim())
    : offeredModels(models, model.trim());
  const modelOk = machineId
    ? machineModels
      ? machineModels.some((m) => m.ref === model.trim())
      : /^[^/\s]+\/\S+$/.test(model.trim())
    : chosenModel !== undefined;
  // Claude Code takes its own model names; a provider/model is Vidar's engine's.
  const claudeMixup = engine === "claude" && model.trim().includes("/");
  const modelAccounts = chosenModel ? accounts.filter((a) => a.provider === chosenModel.provider) : [];
  // A card handed to a bot is worked on by the bot, with its own model: the engine fields do not matter.
  const valid = Boolean(title.trim() && (bot || ((!vidar || modelOk) && !claudeMixup)));

  const build = (): Task => ({
    id: task?.id ?? crypto.randomUUID(),
    title: title.trim(),
    description: description.trim(),
    engine,
    status: column,
    priority,
    labels: parseLabels(labels),
    ...(folder.trim() && folder.trim() !== "~" ? { cwd: folder.trim() } : {}),
    ...(model.trim() ? { model: model.trim() } : bot && vidar ? { model: bot.model } : {}),
    ...(vidar && accountId && !machineId ? { accountId } : {}),
    ...(machineId ? { machineId } : {}),
    // Who handed it over stays with the task through edits.
    ...(task?.origin ? { origin: task.origin } : {}),
    ...(assigneeId ? { assigneeId } : {}),
    ...(bot ? { botId: bot.id } : {}),
    // A finding's card stays its finding's (ADR 0042, ADR 0050).
    ...(task?.findingId ? { findingId: task.findingId } : {}),
    ...(task?.retroFindingId ? { retroFindingId: task.retroFindingId } : {}),
  });

  const save = useAction(() => request({ type: "task_set", task: build() }), onClose);
  const saveAndStart = useAction(
    async () => {
      const built = build();
      const saved = await request({ type: "task_set", task: built });
      return saved.ok ? request({ type: "task_start", taskId: built.id }) : saved;
    },
    (ack) => {
      onClose();
      if (ack.createdId) open({ page: "run", runId: ack.createdId }, "right");
    },
  );
  const busy = save.busy || saveAndStart.busy;
  const error = save.error ?? saveAndStart.error;
  const submit = () => {
    if (valid && !busy) void save.trigger();
  };

  return (
    <div className="palette-layer">
      <button
        type="button"
        className="palette-backdrop"
        aria-label={t("Close task")}
        tabIndex={-1}
        onClick={onClose}
      />
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-title"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            submit();
          }
        }}
      >
        <h2 id="task-title" className="dialog-title">
          {task ? t("Edit task") : t("New task")}
        </h2>

        <label className="field">
          <span className="field-label">{t("Title")}</span>
          <input
            ref={titleRef}
            value={title}
            maxLength={200}
            readOnly={fromJira}
            placeholder={t("e.g. Fix the login button on Safari")}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>

        <label className="field">
          <span className="field-label">{t("Description")}</span>
          <textarea
            value={description}
            rows={5}
            readOnly={fromJira}
            placeholder={t("What the agent should know and do. The run's prompt is the title and this.")}
            onChange={(event) => setDescription(event.target.value)}
          />
          {fromJira && (
            <span className="field-hint">{t("From Jira: change the title and description there.")}</span>
          )}
        </label>

        <MachinePicker
          workspace={workspace}
          value={machineId}
          onChange={(id) => {
            setMachineId(id);
            setFolder(id ? "" : lastFolder());
            setAccountId("");
          }}
        />

        <div className="field">
          <span className="field-label" aria-hidden="true">
            {t("Folder")}
          </span>
          {machineId ? (
            <input
              aria-label={t("Folder on {name}", { name: machine?.name ?? t("the second PC") })}
              value={folder}
              placeholder={t("Home folder on {name}", { name: machine?.name ?? t("the second PC") })}
              onChange={(event) => setFolder(event.target.value)}
            />
          ) : (
            <FolderInput value={folder} onChange={setFolder} />
          )}
        </div>

        <fieldset className="field">
          <legend className="field-label">{t("Engine")}</legend>
          <div className="segmented">
            {engines.map((e) => (
              <label key={e.id} className="segment" data-disabled={!e.ok || undefined} title={e.reason}>
                <input
                  type="radio"
                  name="task-engine"
                  checked={engine === e.id}
                  disabled={!e.ok}
                  onChange={() => {
                    setEngine(e.id);
                    setModel("");
                    setAccountId("");
                  }}
                />
                {e.label}
              </label>
            ))}
          </div>
        </fieldset>

        {vidar ? (
          <div className="field-row">
            <label className="field">
              <span className="field-label">{t("Model")}</span>
              <input
                value={model}
                list={modelListId}
                placeholder={t("Type to search, e.g. anthropic/claude")}
                onChange={(event) => {
                  setModel(event.target.value);
                  setAccountId("");
                }}
              />
              <datalist id={modelListId}>
                {listedModels.map((m) => (
                  <option key={m.ref} value={m.ref}>
                    {m.name}
                  </option>
                ))}
              </datalist>
              {model.trim() && !modelOk && (
                <span className="inline-error">
                  {machine && machineModels
                    ? t("{name} has no such model: pick one from its list.", { name: machine.name })
                    : machineId
                      ? t("Give the model as provider/model.")
                      : t("Pick a model from the list.")}
                </span>
              )}
            </label>
            <label className="field">
              <span className="field-label">{t("Account")}</span>
              <select
                value={accountId}
                disabled={!chosenModel || Boolean(machineId)}
                onChange={(event) => setAccountId(event.target.value)}
              >
                <option value="">{t("Automatic")}</option>
                {modelAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : (
          <label className="field">
            <span className="field-label">{t("Model")}</span>
            <input
              value={model}
              placeholder={
                engine === "claude"
                  ? t("Default (e.g. sonnet, opus, haiku)")
                  : t("Default (omp's configured model)")
              }
              onChange={(event) => setModel(event.target.value)}
            />
            {claudeMixup && (
              <span className="inline-error">
                {t("Claude Code takes its own model names; a provider/model runs on Vidar's engine.")}
              </span>
            )}
          </label>
        )}

        <div className="task-dialog-row">
          <label className="field">
            <span className="field-label">{t("Column")}</span>
            <select
              value={column}
              disabled={fromJira}
              title={fromJira ? t("Move a Jira task on the board or the task page") : undefined}
              onChange={(event) => setColumn(event.target.value as Task["status"])}
            >
              {TaskStatus.options.map((s) => (
                <option key={s} value={s}>
                  {t(TASK_STATUS_LABEL[s])}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">{t("Priority")}</span>
            <select value={priority} onChange={(event) => setPriority(event.target.value as TaskPriority)}>
              {(Object.keys(PRIORITY_LABEL) as TaskPriority[]).map((p) => (
                <option key={p} value={p}>
                  {t(PRIORITY_LABEL[p])}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">{t("Labels")}</span>
            <input
              value={labels}
              placeholder={t("bug, frontend")}
              onChange={(event) => setLabels(event.target.value)}
            />
          </label>
          {(workspace?.team.users.length ?? 0) > 1 && (
            <label className="field">
              <span className="field-label">{t("Assignee")}</span>
              <select value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}>
                <option value="">{t("Nobody")}</option>
                {workspace?.team.users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.id === workspace.team.me.userId ? t("{name} (you)", { name: u.name }) : u.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {bots.length > 0 && (
          <label className="field">
            <span className="field-label">{t("Hand to a bot")}</span>
            <select value={botId} onChange={(event) => setBotId(event.target.value)}>
              <option value="">{t("No bot: start it as a run")}</option>
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} (@{b.handle}){b.enabled ? "" : ` · ${t("off")}`}
                </option>
              ))}
            </select>
          </label>
        )}
        <p className="field-hint">
          {bot
            ? `${t(
                "{name} takes the card when it reaches To do (or when you press Start): it moves it, writes notes on it and puts it in Review when its part is done.",
                { name: bot.name },
              )}${bot.enabled ? "" : ` ${t("It is off now: it takes the card once you turn it on, or right away when you press Start.")}`}`
            : t(
                "Starting a task runs its engine in its folder. Approvals work as in any run: reads go ahead, writes and commands wait for you.",
              )}
        </p>

        <div className="dialog-actions">
          {error && (
            <span className="inline-error" role="alert">
              {error}
            </span>
          )}
          <button type="button" className="button button-secondary" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button
            type="button"
            className="button button-secondary"
            disabled={!valid || busy}
            onClick={() => void saveAndStart.trigger()}
          >
            {saveAndStart.busy ? t("Starting…") : task ? t("Save and start") : t("Create and start")}
          </button>
          <button type="submit" className="button button-primary" disabled={!valid || busy}>
            {save.busy ? t("Saving…") : task ? t("Save") : t("Create")}
            <kbd className="kbd-on-primary">Ctrl ↵</kbd>
          </button>
        </div>
      </form>
    </div>
  );
}
