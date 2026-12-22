import { currentModels, type EngineId, newestModel } from "@vidar/protocol";
import { useEffect, useId, useRef, useState } from "react";
import {
  ControlPickers,
  rememberApprovals,
  rememberedApprovals,
  rememberedThinking,
  rememberThinking,
  thinkingControl,
} from "./Composer.tsx";
import { FolderInput, lastFolder, rememberFolder } from "./FolderInput.tsx";
import { t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { offeredModels } from "./offeredModels.ts";
import { useStore } from "./store.tsx";
import { MachinePicker, useAction } from "./ui.tsx";

/** The last model the user ran Vidar's engine with, offered first next time. */
const LAST_MODEL_KEY = "vidar.lastModel";

/** Start a run: pick a folder (home by default) and an engine, write the prompt. Ctrl+Enter starts it. */
export function NewRunDialog({ cwd, onClose }: { cwd?: string; onClose: () => void }) {
  const { workspace, models, request } = useStore();
  const { go, addAccount } = useNav();
  const [machineId, setMachineId] = useState("");
  const machine = workspace?.machines.list.find((m) => m.id === machineId);
  // A second PC offers its own engines and folders.
  const engines = machine ? (machine.info?.engines ?? []) : (workspace?.engines ?? []);
  const accounts = workspace?.accounts ?? [];
  const [folder, setFolder] = useState(cwd ?? lastFolder());
  const [engine, setEngine] = useState<EngineId>(
    models.length > 0 ? "vidar" : (engines.find((e) => e.ok && e.id !== "vidar")?.id ?? "claude"),
  );
  const folderListId = useId();
  const [model, setModel] = useState(() => {
    const last = localStorage.getItem(LAST_MODEL_KEY);
    return (last && newestModel(models, last)) || "";
  });
  const [accountId, setAccountId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [approvals, setApprovals] = useState(rememberedApprovals);
  const [thinkingChoice, setThinkingChoice] = useState(rememberedThinking);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const modelListId = useId();

  const vidar = engine === "vidar";
  const chosenModel = models.find((m) => m.ref === model.trim());
  // A second PC runs Vidar's engine with its own accounts: its models, when it says which.
  const machineModels = machine?.info?.models;
  const remoteModel = machineModels?.find((m) => m.ref === model.trim());
  const listedModels = machine
    ? currentModels(machineModels ?? [], model.trim())
    : offeredModels(models, model.trim());
  const modelOk = machine
    ? machineModels
      ? remoteModel !== undefined
      : /^[^/\s]+\/\S+$/.test(model.trim())
    : chosenModel !== undefined;
  // Claude Code takes its own model names; a provider/model is Vidar's engine's.
  const claudeMixup = engine === "claude" && model.trim().includes("/");
  const modelAccounts = chosenModel ? accounts.filter((a) => a.provider === chosenModel.provider) : [];
  const rotation = workspace?.providers.find((p) => p.id === chosenModel?.provider)?.rotation;
  const levels = (machine ? remoteModel?.thinkingLevels : chosenModel?.thinkingLevels) ?? [];
  // A level the chosen model lacks falls back to Auto without forgetting the preference.
  const thinking = levels.find((level) => level === thinkingChoice);
  // Approvals and thinking reach Vidar's own engine, here or on a second PC; Claude Code takes approvals.
  const controls = vidar
    ? { controls: { approvals, ...thinkingControl(levels, thinking) } }
    : engine === "claude"
      ? { controls: { approvals } }
      : {};

  const start = useAction(
    () =>
      request({
        type: "run_start",
        engine,
        prompt: prompt.trim(),
        model: model.trim() || undefined,
        ...controls,
        ...(machine
          ? { machineId: machine.id, ...(folder.trim() ? { cwd: folder.trim() } : {}) }
          : { cwd: folder.trim() || "~", accountId: vidar && accountId ? accountId : undefined }),
      }),
    (ack) => {
      if (vidar) localStorage.setItem(LAST_MODEL_KEY, model.trim());
      if (!machine) rememberFolder(folder.trim() || "~");
      onClose();
      if (ack.createdId) go({ page: "run", runId: ack.createdId });
    },
  );

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    promptRef.current?.focus();
    return () => previous?.focus();
  }, []);

  const selectedEngine = engines.find((e) => e.id === engine);
  const canStart = Boolean(
    prompt.trim() && selectedEngine?.ok && !start.busy && !claudeMixup && (!vidar || modelOk),
  );
  const submit = () => {
    if (canStart) void start.trigger();
  };

  return (
    <div className="palette-layer">
      <button
        type="button"
        className="palette-backdrop"
        aria-label={t("Close new run")}
        tabIndex={-1}
        onClick={onClose}
      />
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-run-title"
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
        <h2 id="new-run-title" className="dialog-title">
          {t("New run")}
        </h2>

        <MachinePicker
          workspace={workspace}
          value={machineId}
          onChange={(id) => {
            setMachineId(id);
            setFolder(id ? "" : lastFolder());
          }}
        />

        <div className="field">
          <span className="field-label" aria-hidden="true">
            {t("Folder")}
          </span>
          {machine ? (
            <>
              <input
                aria-label={t("Folder on {name}", { name: machine.name })}
                value={folder}
                list={folderListId}
                placeholder={`${t("Home folder on {name}", { name: machine.name })}${machine.info ? ` (${machine.info.homeDir})` : ""}`}
                onChange={(event) => setFolder(event.target.value)}
              />
              <datalist id={folderListId}>
                {[
                  ...new Set([
                    ...(machine.info?.projects.map((p) => p.path) ?? []),
                    ...(machine.info?.recentFolders ?? []),
                  ]),
                ].map((path) => (
                  <option key={path} value={path} />
                ))}
              </datalist>
            </>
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
                  name="engine"
                  value={e.id}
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
          {selectedEngine && !selectedEngine.ok && (
            <span className="inline-error">
              {selectedEngine.reason ?? t("This engine is not available.")}
            </span>
          )}
        </fieldset>

        {vidar ? (
          !machine && models.length === 0 ? (
            <div className="empty">
              <strong>{t("No model accounts yet.")}</strong>
              <span className="muted">
                {t("Vidar's own agent needs an API key, a subscription login or a local server.")}
              </span>
              <div>
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => {
                    onClose();
                    addAccount();
                  }}
                >
                  {t("Add account")}
                </button>
              </div>
            </div>
          ) : (
            <>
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
                      {machine
                        ? machineModels
                          ? t("{name} has no such model: pick one from its list.", { name: machine.name })
                          : t("Give the model as provider/model.")
                        : t("Pick a model from the list.")}
                    </span>
                  )}
                </label>
                {!machine && (
                  <label className="field">
                    <span className="field-label">{t("Account")}</span>
                    <select
                      value={accountId}
                      disabled={!chosenModel}
                      onChange={(event) => setAccountId(event.target.value)}
                    >
                      <option value="">
                        {rotation === "spread"
                          ? t("Automatic (spread evenly)")
                          : t("Automatic (next one on limit)")}
                      </option>
                      {modelAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              {(!machine || remoteModel || !machineModels) && (
                <div className="chat-composer-bar">
                  <ControlPickers
                    levels={levels}
                    thinking={thinking}
                    approvals={approvals}
                    onThinking={(next) => {
                      setThinkingChoice(next ?? "");
                      rememberThinking(next);
                    }}
                    onApprovals={(next) => {
                      setApprovals(next);
                      rememberApprovals(next);
                    }}
                  />
                </div>
              )}
            </>
          )
        ) : (
          <>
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
            {engine === "claude" && (
              <div className="chat-composer-bar">
                <ControlPickers
                  levels={[]}
                  thinking={undefined}
                  approvals={approvals}
                  onThinking={() => undefined}
                  onApprovals={(next) => {
                    setApprovals(next);
                    rememberApprovals(next);
                  }}
                />
              </div>
            )}
          </>
        )}

        <label className="field">
          <span className="field-label">{t("Prompt")}</span>
          <textarea
            ref={promptRef}
            value={prompt}
            rows={6}
            placeholder={t("What should the agent do?")}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </label>

        <div className="dialog-actions">
          {start.error && (
            <span className="inline-error" role="alert">
              {start.error}
            </span>
          )}
          <button type="button" className="button button-secondary" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button type="submit" className="button button-primary" disabled={!canStart}>
            {start.busy ? t("Starting…") : t("Start run")}
            <kbd className="kbd-on-primary">Ctrl ↵</kbd>
          </button>
        </div>
      </form>
    </div>
  );
}
