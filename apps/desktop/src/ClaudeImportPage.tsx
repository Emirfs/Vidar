/**
 * Settings › Import (ADR 0025): bring your Claude conversations in. Pick (or drop on the window) the zip
 * claude.ai e-mails from Settings › Privacy › Export data; the page sends it to the service, shows what
 * it holds, and imports it once you agree. Imported chats are yours only, never sent to Telegram or
 * WhatsApp, and go on here with the model you choose. The computer's owner can also bring in Claude Code's
 * sessions and memory files straight from this computer (ADR 0029, `ClaudeCodeImport`).
 */
import type { ChatSearchHit, ClaudeCodeImportReport, ClaudeImportReport } from "@vidar/protocol";
import { useCallback, useEffect, useState } from "react";
import { LAST_CHAT_MODEL_KEY } from "./Composer.tsx";
import { takeClaudeExports, uploadExport } from "./claudeImport.ts";
import { isClaudeExport } from "./dropRoute.ts";
import { locale, plural, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { offeredModels, startingModel } from "./offeredModels.ts";
import { useStore } from "./store.tsx";

/** What a chat imported with no account set up yet is continued with; the composer can change it. */
const FALLBACK_MODEL = "anthropic/claude-sonnet-5-5";

type Step =
  | { kind: "idle" }
  | { kind: "sending"; name: string; share: number }
  | { kind: "counted"; name: string; uploadId: string; report: ClaudeImportReport }
  | { kind: "importing"; name: string }
  | { kind: "done"; report: ClaudeImportReport }
  | { kind: "failed"; error: string };

const day = (iso: string | undefined) =>
  iso ? new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" }) : "";

export function ClaudeImportPage() {
  const { request, models, workspace } = useStore();
  const { open } = useNav();
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [model, setModel] = useState(() => {
    const last = localStorage.getItem(LAST_CHAT_MODEL_KEY);
    return startingModel(models, last) ?? FALLBACK_MODEL;
  });
  const [projects, setProjects] = useState(true);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<readonly ChatSearchHit[]>();

  // Models arrive after the page may have opened: take the first one then.
  useEffect(() => {
    const first = startingModel(models, undefined);
    if (model === FALLBACK_MODEL && first) setModel(first);
  }, [model, models]);

  const read = useCallback(
    async (file: File) => {
      if (!isClaudeExport(file.name)) {
        setStep({
          kind: "failed",
          error: t("{name} is not a Claude export: pick the .zip Claude sent, or its conversations.json.", {
            name: file.name,
          }),
        });
        return;
      }
      setStep({ kind: "sending", name: file.name, share: 0 });
      try {
        const uploadId = await uploadExport(request, file, (share) =>
          setStep({ kind: "sending", name: file.name, share }),
        );
        const ack = await request({ type: "claude_import", uploadId, dryRun: true, model });
        if (!ack.ok || !ack.claudeImport) throw new Error(ack.error ?? t("The request failed."));
        setStep({ kind: "counted", name: file.name, uploadId, report: ack.claudeImport });
      } catch (error) {
        setStep({ kind: "failed", error: error instanceof Error ? error.message : String(error) });
      }
    },
    [request, model],
  );

  // A file dropped on the window while (or before) this page is open.
  useEffect(() => takeClaudeExports((file) => void read(file)), [read]);

  const bringIn = async (uploadId: string, name: string) => {
    setStep({ kind: "importing", name });
    const ack = await request({ type: "claude_import", uploadId, dryRun: false, model, projects });
    if (ack.ok && ack.claudeImport) setStep({ kind: "done", report: ack.claudeImport });
    else setStep({ kind: "failed", error: ack.error ?? t("The request failed.") });
  };

  const search = async (text: string) => {
    if (text.trim().length < 2) return setHits(undefined);
    const ack = await request({ type: "chat_search", query: text.trim() });
    setHits(ack.ok ? (ack.chatHits ?? []) : []);
  };

  return (
    <section className="panel claude-import" aria-labelledby="claude-import-title">
      <h2 className="panel-title" id="claude-import-title">
        {t("Import from Claude")}
      </h2>
      <p className="muted">
        {t(
          "Bring the conversations you had in Claude (claude.ai or Claude Desktop) into Vidar. In Claude, open Settings › Privacy › Export data; Claude e-mails you a link to a .zip. Pick that file here or drop it on the window.",
        )}
      </p>
      <p className="muted">
        {t(
          "Everything stays on this computer: the file goes only to your Vidar service. Imported chats are yours alone, are never sent to Telegram or WhatsApp, and are found by search and /recall. Your name and e-mail in the export are not read.",
        )}
      </p>

      <label className="field">
        <span className="field-label">{t("Claude export (.zip)")}</span>
        <input
          type="file"
          accept=".zip,application/zip,application/json,.json"
          disabled={step.kind === "sending" || step.kind === "importing"}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void read(file);
          }}
        />
      </label>

      {step.kind === "sending" && (
        <p role="status">
          {t("Reading {name}… {percent}%", { name: step.name, percent: Math.round(step.share * 100) })}
        </p>
      )}
      {step.kind === "failed" && (
        <p className="inline-error" role="alert">
          {step.error}
        </p>
      )}
      {step.kind === "counted" && (
        <div className="claude-import-summary">
          <ReportLines report={step.report} />
          {step.report.added + step.report.updated === 0 ? (
            <p>{t("Everything in this export is already here.")}</p>
          ) : (
            <>
              <label className="field">
                <span className="field-label">{t("Go on with")}</span>
                <select value={model} onChange={(event) => setModel(event.target.value)}>
                  {!models.some((m) => m.ref === model) && <option value={model}>{model}</option>}
                  {offeredModels(models, model).map((m) => (
                    <option key={m.ref} value={m.ref}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              {step.report.projects > 0 && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={projects}
                    onChange={(event) => setProjects(event.target.checked)}
                  />
                  {plural(
                    step.report.projects,
                    "Also keep my Claude project (instructions and documents) as a private note",
                    "Also keep my {count} Claude projects (instructions and documents) as private notes",
                  )}
                </label>
              )}
              <div className="row-actions">
                <button
                  type="button"
                  className="button"
                  onClick={() => void bringIn(step.uploadId, step.name)}
                >
                  {plural(
                    step.report.added + step.report.updated,
                    "Import {count} conversation",
                    "Import {count} conversations",
                  )}
                </button>
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => setStep({ kind: "idle" })}
                >
                  {t("Cancel")}
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {step.kind === "importing" && <p role="status">{t("Importing {name}…", { name: step.name })}</p>}
      {step.kind === "done" && (
        <div className="claude-import-summary" role="status">
          <p>
            {plural(
              step.report.added + step.report.updated,
              "{count} conversation imported. It is in your conversations, by its date in Claude.",
              "{count} conversations imported. They are in your conversations, by their dates in Claude.",
            )}
          </p>
          <ReportLines report={step.report} />
        </div>
      )}

      {workspace?.team.me.role === "owner" && <ClaudeCodeImport model={model} setModel={setModel} />}

      <h3 className="panel-subtitle">{t("Search imported conversations")}</h3>
      <form
        className="row-actions"
        onSubmit={(event) => {
          event.preventDefault();
          void search(query);
        }}
      >
        <input
          type="search"
          value={query}
          placeholder={t("What did you talk about?")}
          aria-label={t("Search imported conversations")}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="submit" className="button button-secondary">
          {t("Search")}
        </button>
      </form>
      {hits?.length === 0 && <p className="muted">{t("Nothing matches.")}</p>}
      {hits && hits.length > 0 && (
        <ul className="claude-import-hits">
          {hits.map((hit) => (
            <li key={`${hit.chatId}:${hit.seq}`}>
              <button
                type="button"
                className="imported-hit"
                onClick={(event) => open({ page: "chat", chatId: hit.chatId }, event)}
              >
                <span className="imported-hit-title">{hit.title}</span>
                <span className="imported-hit-excerpt">{hit.excerpt}</span>
                <span className="imported-hit-meta">
                  {hit.role === "user" ? t("You") : "Claude"} · {day(hit.at)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type CodeStep =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "counted"; report: ClaudeCodeImportReport }
  | { kind: "importing" }
  | { kind: "done"; report: ClaudeCodeImportReport; memories: boolean }
  | { kind: "failed"; error: string };

/**
 * Claude Code on this computer (ADR 0029): the service reads `~/.claude` itself, so nothing is picked or
 * sent. Its memory files become memory cards; its sessions are kept for search, out of the conversation
 * list, and followed ones are distilled into cards (ADR 0047).
 */
function ClaudeCodeImport({ model, setModel }: { model: string; setModel: (model: string) => void }) {
  const { request, models } = useStore();
  const [step, setStep] = useState<CodeStep>({ kind: "idle" });
  const [memories, setMemories] = useState(true);

  const look = async () => {
    setStep({ kind: "reading" });
    const ack = await request({ type: "claude_code_import", dryRun: true, model });
    if (ack.ok && ack.claudeCodeImport) setStep({ kind: "counted", report: ack.claudeCodeImport });
    else setStep({ kind: "failed", error: ack.error ?? t("The request failed.") });
  };

  const bringIn = async () => {
    setStep({ kind: "importing" });
    const ack = await request({ type: "claude_code_import", dryRun: false, model, memories });
    if (ack.ok && ack.claudeCodeImport) setStep({ kind: "done", report: ack.claudeCodeImport, memories });
    else setStep({ kind: "failed", error: ack.error ?? t("The request failed.") });
  };

  const busy = step.kind === "reading" || step.kind === "importing";
  const counted = step.kind === "counted" ? step.report : undefined;
  const nothingNew =
    counted !== undefined && counted.added + counted.updated === 0 && counted.memoriesChanged === 0;

  return (
    <>
      <h3 className="panel-subtitle">{t("Claude Code on this computer")}</h3>
      <p className="muted">
        {t(
          "Bring in the sessions Claude Code keeps in your .claude folder and the memories its agent wrote. Nothing needs exporting: the Vidar service reads the folder itself. Sessions do not join your conversations: their text is kept for search and recall, and followed sessions become memory cards. Scratch, test and worktree folders are left out.",
        )}
      </p>
      <FollowLive model={model} />
      {(step.kind === "idle" || step.kind === "failed" || step.kind === "done") && (
        <div className="row-actions">
          <button type="button" className="button button-secondary" onClick={() => void look()}>
            {step.kind === "done" ? t("Look again") : t("Look at Claude Code's sessions")}
          </button>
        </div>
      )}
      {step.kind === "reading" && <p role="status">{t("Reading Claude Code's folder…")}</p>}
      {step.kind === "importing" && <p role="status">{t("Importing Claude Code's sessions…")}</p>}
      {step.kind === "failed" && (
        <p className="inline-error" role="alert">
          {step.error}
        </p>
      )}
      {counted && (
        <div className="claude-import-summary">
          <CodeReportLines report={counted} />
          {nothingNew ? (
            <>
              <p>{t("Everything Claude Code keeps is already here.")}</p>
              <div className="row-actions">
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => setStep({ kind: "idle" })}
                >
                  {t("Close")}
                </button>
              </div>
            </>
          ) : (
            <>
              <label className="field">
                <span className="field-label">{t("Go on with")}</span>
                <select value={model} disabled={busy} onChange={(event) => setModel(event.target.value)}>
                  {!models.some((m) => m.ref === model) && <option value={model}>{model}</option>}
                  {offeredModels(models, model).map((m) => (
                    <option key={m.ref} value={m.ref}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              {counted.memoriesChanged > 0 && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={memories}
                    onChange={(event) => setMemories(event.target.checked)}
                  />
                  {plural(
                    counted.memoriesChanged,
                    "Also keep Claude Code's memory as a memory card",
                    "Also keep Claude Code's {count} memories as memory cards",
                  )}
                </label>
              )}
              <div className="row-actions">
                <button type="button" className="button" onClick={() => void bringIn()}>
                  {counted.added + counted.updated > 0
                    ? plural(
                        counted.added + counted.updated,
                        "Import {count} session",
                        "Import {count} sessions",
                      )
                    : t("Import the memories")}
                </button>
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => setStep({ kind: "idle" })}
                >
                  {t("Cancel")}
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {step.kind === "done" && (
        <div className="claude-import-summary" role="status">
          <p>
            {plural(
              step.report.added + step.report.updated,
              "{count} session read. Its text is found by search; it does not show in your conversations.",
              "{count} sessions read. Their text is found by search; they do not show in your conversations.",
            )}
            {step.memories && step.report.memoriesChanged > 0
              ? ` ${plural(
                  step.report.memoriesChanged,
                  "{count} memory card kept.",
                  "{count} memory cards kept.",
                )}`
              : ""}
          </p>
          <CodeReportLines report={step.report} />
        </div>
      )}
    </>
  );
}

/**
 * The owner's switch for following Claude Code (ADR 0029 §4, ADR 0047): the service watches the folder, and
 * a session that has gone quiet becomes memory cards; the last 30 days are read once.
 */
function FollowLive({ model }: { model: string }) {
  const { request, workspace } = useStore();
  const sync = workspace?.claudeCodeSync;
  const [error, setError] = useState<string>();
  const set = async (on: boolean) => {
    setError(undefined);
    const ack = await request({
      type: "claude_code_sync",
      on,
      // A switch turned on keeps the model it was turned on with; the picker above changes it.
      model: sync?.on && sync.model ? sync.model : model,
      memories: sync?.memories ?? true,
    });
    if (!ack.ok) setError(ack.error ?? t("The request failed."));
  };
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={sync?.on ?? false}
          onChange={(event) => void set(event.target.checked)}
        />
        {t("Follow Claude Code: each finished session becomes memory cards by itself")}
      </label>
      {sync?.on && (
        <p className="muted">
          {t(
            "Followed. A session quiet for ten minutes becomes memory cards; the last 30 days are read once. They are distilled with {model} unless memory has its own model.",
            { model: sync.model },
          )}
        </p>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** What Claude Code's folder holds or what reading it did, in a few lines. */
function CodeReportLines({ report }: { report: ClaudeCodeImportReport }) {
  const lines = [
    plural(report.conversations, "{count} session", "{count} sessions") +
      (report.firstAt ? ` (${day(report.firstAt)} – ${day(report.lastAt)})` : ""),
    report.folders > 0 ? plural(report.folders, "in {count} folder", "in {count} folders") : "",
    report.added > 0 ? plural(report.added, "{count} new", "{count} new") : "",
    report.updated > 0
      ? plural(report.updated, "{count} with newer messages", "{count} with newer messages")
      : "",
    report.unchanged > 0 ? plural(report.unchanged, "{count} already here", "{count} already here") : "",
    plural(report.messages, "{count} message", "{count} messages"),
    report.toolCalls > 0 ? plural(report.toolCalls, "{count} tool call", "{count} tool calls") : "",
    report.memories > 0
      ? plural(report.memories, "{count} memory file", "{count} memory files") +
        (report.memoriesChanged < report.memories
          ? ` (${plural(report.memoriesChanged, "{count} new or changed", "{count} new or changed")})`
          : "")
      : "",
    report.empty > 0
      ? plural(report.empty, "{count} empty session left out", "{count} empty sessions left out")
      : "",
  ].filter(Boolean);
  return (
    <>
      <ul className="claude-import-report">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {report.problems.length > 0 && (
        <details>
          <summary>{plural(report.problems.length, "{count} problem", "{count} problems")}</summary>
          <ul>
            {report.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** What an export holds or what an import did, in a few lines. */
function ReportLines({ report }: { report: ClaudeImportReport }) {
  const lines = [
    plural(report.conversations, "{count} conversation", "{count} conversations") +
      (report.firstAt ? ` (${day(report.firstAt)} – ${day(report.lastAt)})` : ""),
    report.added > 0 ? plural(report.added, "{count} new", "{count} new") : "",
    report.updated > 0
      ? plural(report.updated, "{count} with newer messages", "{count} with newer messages")
      : "",
    report.unchanged > 0 ? plural(report.unchanged, "{count} already here", "{count} already here") : "",
    plural(report.messages, "{count} message", "{count} messages"),
    report.artifacts > 0
      ? plural(report.artifacts, "{count} artifact version", "{count} artifact versions")
      : "",
    report.attachments > 0
      ? plural(report.attachments, "{count} attached document", "{count} attached documents")
      : "",
    report.missingFiles > 0
      ? plural(
          report.missingFiles,
          "{count} uploaded file is not in the export (Claude leaves files out)",
          "{count} uploaded files are not in the export (Claude leaves files out)",
        )
      : "",
    report.empty > 0
      ? plural(report.empty, "{count} empty conversation left out", "{count} empty conversations left out")
      : "",
  ].filter(Boolean);
  return (
    <>
      <ul className="claude-import-report">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {report.problems.length > 0 && (
        <details>
          <summary>{plural(report.problems.length, "{count} problem", "{count} problems")}</summary>
          <ul>
            {report.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
