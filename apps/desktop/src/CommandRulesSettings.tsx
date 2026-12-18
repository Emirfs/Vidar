/**
 * Command rules (owner only): which shell commands of Vidar's agent run unasked, always ask, or are refused,
 * everywhere or in one project's folder. The service keeps them; the next shell call of every conversation
 * reads them. Read-only commands already run unasked and risky ones ask even in YOLO without any rule; these
 * rules come before both. An agent cannot change them.
 */
import { COMMAND_RULES_MAX, type CommandRule } from "@vidar/protocol";
import { useState } from "react";
import { msg, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

const EFFECTS: readonly { value: CommandRule["effect"]; label: string }[] = [
  { value: "allow", label: msg("Run without asking") },
  { value: "ask", label: msg("Always ask") },
  { value: "deny", label: msg("Never run") },
];

/** The service keeps one rule per effect, pattern and folder, so these three name a row. */
const ruleKey = (rule: CommandRule): string =>
  `${rule.effect}\u0000${rule.pattern}\u0000${rule.folder ?? ""}`;

export function CommandRulesSettings() {
  const { workspace, request } = useStore();
  const rules = workspace?.commandRules;
  const [pattern, setPattern] = useState("");
  const [effect, setEffect] = useState<CommandRule["effect"]>("ask");
  const [folder, setFolder] = useState("");
  const save = useAction((next: CommandRule[]) => request({ type: "command_rules_set", rules: next }));
  const add = useAction(
    (next: CommandRule[]) => request({ type: "command_rules_set", rules: next }),
    () => setPattern(""),
  );
  if (rules === undefined) return null;
  const projects = workspace?.projects ?? [];
  const folderName = (path: string): string => projects.find((p) => p.path === path)?.name ?? path;
  const ready = pattern.trim() !== "" && rules.length < COMMAND_RULES_MAX;

  return (
    <section className="panel" aria-labelledby="command-rules-title">
      <div className="panel-head">
        <h2 className="panel-title" id="command-rules-title">
          {t("Command rules")}
        </h2>
        <span className="pill">{rules.length}</span>
      </div>
      <p className="field-hint">
        {t(
          "Commands that only read (git status, ls, Get-Content) run without asking in every mode. Risky ones (recursive delete, force push, registry, deploy) ask even in YOLO. Your rules come first: Never run refuses in every mode, Always ask asks, Run without asking lets it through. * stands for any text: git push * also matches git push.",
        )}
      </p>
      {rules.length === 0 ? (
        <p className="muted empty-line">{t("No rules yet.")}</p>
      ) : (
        <ul className="project-list">
          {rules.map((rule, index) => (
            <li key={ruleKey(rule)} className="project-row">
              <div className="project-text">
                <code className="project-name">{rule.pattern}</code>
                <span className="muted">{rule.folder ? folderName(rule.folder) : t("Everywhere")}</span>
              </div>
              <select
                aria-label={t("What happens")}
                value={rule.effect}
                disabled={save.busy}
                onChange={(event) =>
                  void save.trigger(
                    rules.map((r, i) =>
                      i === index ? { ...r, effect: event.target.value as CommandRule["effect"] } : r,
                    ),
                  )
                }
              >
                {EFFECTS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
              <div className="row-actions">
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={save.busy}
                  onClick={() => void save.trigger(rules.filter((_, i) => i !== index))}
                >
                  {t("Delete")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {save.error && (
        <p className="inline-error" role="alert">
          {save.error}
        </p>
      )}
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready || add.busy) return;
          void add.trigger([
            ...rules,
            { pattern: pattern.trim(), effect, ...(folder === "" ? {} : { folder }) },
          ]);
        }}
      >
        <label className="field">
          <span className="field-label">{t("Command")}</span>
          <input
            value={pattern}
            maxLength={200}
            placeholder="git push *"
            spellCheck={false}
            onChange={(event) => setPattern(event.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">{t("What happens")}</span>
          <select value={effect} onChange={(event) => setEffect(event.target.value as CommandRule["effect"])}>
            {EFFECTS.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.label)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">{t("Where")}</span>
          <select value={folder} onChange={(event) => setFolder(event.target.value)}>
            <option value="">{t("Everywhere")}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.path}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        <div className="row-actions">
          <button type="submit" className="button button-primary" disabled={!ready || add.busy}>
            {t("Add rule")}
          </button>
        </div>
        {add.error && (
          <p className="inline-error" role="alert">
            {add.error}
          </p>
        )}
      </form>
    </section>
  );
}
