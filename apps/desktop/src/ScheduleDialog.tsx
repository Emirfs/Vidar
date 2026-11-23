/**
 * Create or edit a schedule: a name, when it fires, and what it does (start a run, write to a chat, or
 * create a task and start it: an autopilot). The service reads the timing and refuses what it cannot read;
 * the error shows next to Save.
 */
import type { EngineId, Schedule, ScheduleTarget } from "@cockpit/protocol";
import { useEffect, useId, useRef, useState } from "react";
import { FolderInput } from "./FolderInput.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

/** Timing examples offered under the field; a click fills it in. */
const EXAMPLES = [
  "every 30 minutes",
  "daily 09:00",
  "weekdays 08:30",
  `workdays 09:00-18:00 ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
  "0 */2 * * *",
];

export function ScheduleDialog({ schedule, onClose }: { schedule?: Schedule; onClose: () => void }) {
  const { workspace, models, request } = useStore();
  const engines = workspace?.engines ?? [];
  const chats = workspace?.chats ?? [];
  const target = schedule?.target;
  const [name, setName] = useState(schedule?.name ?? "");
  const [spec, setSpec] = useState(schedule?.spec ?? "");
  const [kind, setKind] = useState<ScheduleTarget["kind"]>(target?.kind ?? "run");
  const [engine, setEngine] = useState<EngineId>(
    target?.kind === "run" || target?.kind === "task"
      ? target.engine
      : (engines.find((e) => e.ok && e.id !== "cockpit")?.id ?? "claude"),
  );
  const [folder, setFolder] = useState(target?.cwd ?? "~");
  const [model, setModel] = useState(target?.model ?? "");
  const [chatId, setChatId] = useState(target?.kind === "chat" ? (target.chatId ?? "") : "");
  const [taskTitle, setTaskTitle] = useState(target?.kind === "task" ? target.title : "");
  const [prompt, setPrompt] = useState(target?.kind === "task" ? target.description : (target?.prompt ?? ""));
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [accountId, setAccountId] = useState(target?.accountId ?? "");
  const [reserve, setReserve] = useState(
    schedule?.quotaReserve === undefined ? "" : String(schedule.quotaReserve),
  );
  const nameRef = useRef<HTMLInputElement>(null);
  const modelListId = useId();

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    nameRef.current?.focus();
    return () => previous?.focus();
  }, []);

  const startsAgent = kind === "run" || kind === "task";
  const needsModel = (startsAgent && engine === "cockpit") || (kind === "chat" && chatId === "");
  const modelOk = !needsModel || models.some((m) => m.ref === model.trim());
  const subscription = kind === "chat" || engine === "cockpit";
  const chosenRef = kind === "chat" && chatId ? chats.find((c) => c.id === chatId)?.model : model.trim();
  const eligible = (workspace?.accounts ?? []).filter(
    (a) =>
      a.kind === "oauth" &&
      ["anthropic", "openai"].includes(a.provider) &&
      chosenRef?.startsWith(`${a.provider}/`),
  );
  const valid = name.trim() && spec.trim() && (kind === "task" ? taskTitle.trim() : prompt.trim()) && modelOk;

  const build = (): Schedule => {
    const cwd = folder.trim() && folder.trim() !== "~" ? { cwd: folder.trim() } : {};
    const chosenModel = model.trim() ? { model: model.trim() } : {};
    const account = accountId && subscription ? { accountId } : {};
    return {
      id: schedule?.id ?? crypto.randomUUID(),
      name: name.trim(),
      spec: spec.trim(),
      enabled,
      ...(reserve && subscription ? { quotaReserve: Number(reserve) } : {}),
      target:
        kind === "run"
          ? { kind: "run", engine, prompt: prompt.trim(), ...cwd, ...chosenModel, ...account }
          : kind === "task"
            ? {
                kind: "task",
                engine,
                title: taskTitle.trim(),
                description: prompt.trim(),
                ...cwd,
                ...chosenModel,
                ...account,
              }
            : chatId
              ? { kind: "chat", chatId, prompt: prompt.trim(), ...account }
              : { kind: "chat", prompt: prompt.trim(), ...cwd, ...chosenModel, ...account },
    };
  };

  const save = useAction(() => request({ type: "schedule_set", schedule: build() }), onClose);
  const submit = () => {
    if (valid && !save.busy) void save.trigger();
  };

  return (
    <div className="palette-layer">
      <button
        type="button"
        className="palette-backdrop"
        aria-label="Close schedule"
        tabIndex={-1}
        onClick={onClose}
      />
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-title"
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
        <h2 id="schedule-title" className="dialog-title">
          {schedule ? "Edit schedule" : "New schedule"}
        </h2>

        <div className="field-row">
          <label className="field">
            <span className="field-label">Name</span>
            <input
              ref={nameRef}
              value={name}
              placeholder="e.g. Morning report"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">When</span>
            <input
              value={spec}
              spellCheck={false}
              placeholder="daily 09:00"
              onChange={(event) => setSpec(event.target.value)}
            />
          </label>
        </div>
        <p className="field-hint schedule-examples">
          Work slots use their named time zone; other schedules use the service computer's time. Try{" "}
          {EXAMPLES.map((example) => (
            <button key={example} type="button" className="chip" onClick={() => setSpec(example)}>
              {example}
            </button>
          ))}{" "}
          or any five-field cron line.
        </p>
        {spec.trim().toLowerCase().startsWith("workdays ") && (
          <p className="field-hint">
            Runs the work below every five hours from opening on weekdays, never at closing. Missed slots are
            skipped. This does not open or extend a provider's quota window.
          </p>
        )}

        <fieldset className="field">
          <legend className="field-label">Does</legend>
          <div className="segmented">
            <label className="segment">
              <input
                type="radio"
                name="schedule-kind"
                checked={kind === "run"}
                onChange={() => setKind("run")}
              />
              Start a run
            </label>
            <label className="segment">
              <input
                type="radio"
                name="schedule-kind"
                checked={kind === "chat"}
                onChange={() => setKind("chat")}
              />
              Write to a chat
            </label>
            <label className="segment">
              <input
                type="radio"
                name="schedule-kind"
                checked={kind === "task"}
                onChange={() => setKind("task")}
              />
              Create a task
            </label>
          </div>
        </fieldset>

        {startsAgent ? (
          <>
            <fieldset className="field">
              <legend className="field-label">Engine</legend>
              <div className="segmented">
                {engines.map((e) => (
                  <label key={e.id} className="segment" data-disabled={!e.ok || undefined} title={e.reason}>
                    <input
                      type="radio"
                      name="schedule-engine"
                      checked={engine === e.id}
                      disabled={!e.ok}
                      onChange={() => {
                        setEngine(e.id);
                        setModel("");
                      }}
                    />
                    {e.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="field">
              <span className="field-label" aria-hidden="true">
                Folder
              </span>
              <FolderInput value={folder} onChange={setFolder} />
            </div>
          </>
        ) : (
          <label className="field">
            <span className="field-label">Chat</span>
            <select value={chatId} onChange={(event) => setChatId(event.target.value)}>
              <option value="">A new chat each time</option>
              {chats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>
        )}

        {kind === "chat" && chatId === "" && (
          <div className="field">
            <span className="field-label" aria-hidden="true">
              Folder
            </span>
            <FolderInput value={folder} onChange={setFolder} />
          </div>
        )}

        {(needsModel || (startsAgent && engine !== "cockpit")) && (
          <label className="field">
            <span className="field-label">Model</span>
            <input
              value={model}
              list={needsModel ? modelListId : undefined}
              placeholder={needsModel ? "Type to search, e.g. anthropic/claude" : "The engine's default"}
              onChange={(event) => setModel(event.target.value)}
            />
            {needsModel && (
              <datalist id={modelListId}>
                {models.map((m) => (
                  <option key={m.ref} value={m.ref}>
                    {m.name}
                  </option>
                ))}
              </datalist>
            )}
            {needsModel && model.trim() && !modelOk && (
              <span className="inline-error">Pick a model from the list.</span>
            )}
          </label>
        )}
        {subscription && (
          <fieldset className="field">
            <legend className="field-label">Quota pacing (optional)</legend>
            <label>
              Account
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">Default account selection</option>
                {(workspace?.accounts ?? [])
                  .filter((a) => a.provider === chosenRef?.split("/")[0])
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Weekly reserve (%)
              <input
                type="number"
                min="1"
                max="99"
                value={reserve}
                placeholder="Off"
                onChange={(e) => setReserve(e.target.value)}
              />
            </label>
            {reserve && !eligible.some((a) => a.id === accountId) && (
              <p className="inline-error">Choose a matching subscription account to use quota pacing.</p>
            )}
            <p className="field-hint">
              A paced job is held if usage is stale, unknown or projects exceeding the reserve. It never sends
              a paid probe or switches to an unselected account. For an existing chat, select the account that
              chat already uses.
            </p>
          </fieldset>
        )}

        {kind === "task" && (
          <label className="field">
            <span className="field-label">Task title</span>
            <input
              value={taskTitle}
              maxLength={200}
              placeholder="e.g. Check for outdated dependencies"
              onChange={(event) => setTaskTitle(event.target.value)}
            />
          </label>
        )}

        <label className="field">
          <span className="field-label">
            {kind === "run" ? "Prompt" : kind === "task" ? "Description" : "Message"}
          </span>
          <textarea
            value={prompt}
            rows={4}
            placeholder={
              kind === "task"
                ? "What the agent should do each time. The task lands on the board, its result in the inbox."
                : "What should the agent do each time?"
            }
            onChange={(event) => setPrompt(event.target.value)}
          />
        </label>

        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          On: fire at its times
        </label>

        <div className="dialog-actions">
          {save.error && (
            <span className="inline-error" role="alert">
              {save.error}
            </span>
          )}
          <button type="button" className="button button-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button button-primary" disabled={!valid || save.busy}>
            {save.busy ? "Saving…" : "Save"}
            <kbd className="kbd-on-primary">Ctrl ↵</kbd>
          </button>
        </div>
      </form>
    </div>
  );
}
