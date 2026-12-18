/**
 * MCP servers (owner only, ADR 0051): servers whose tools Vidar's agent may load. The owner adds their own;
 * a project's `.mcp.json` only proposes servers, which wait here until the owner approves them. Secret
 * values (environment variables, headers) go to the service's credential store and never come back: the
 * list shows their names only. Changes are taken only from the computer's own app.
 */
import type { Ack, McpServerView, McpTrust } from "@vidar/protocol";
import { useState } from "react";
import { msg, plural, t } from "./i18n.tsx";
import { servedRemotely } from "./pwa.ts";
import { useStore } from "./store.tsx";
import { timeAgo, useAction } from "./ui.tsx";

const TRUSTS: readonly { value: McpTrust; label: string }[] = [
  { value: "ask", label: msg("Every tool asks, like a command") },
  { value: "hints", label: msg("Tools the server marks read-only run unasked") },
  { value: "read", label: msg("Every tool runs unasked") },
];

function TrustSelect({
  value,
  disabled,
  onChange,
}: {
  value: McpTrust;
  disabled?: boolean;
  onChange: (next: McpTrust) => void;
}) {
  return (
    <select
      value={value}
      disabled={disabled}
      aria-label={t("Approval")}
      onChange={(event) => onChange(event.target.value as McpTrust)}
    >
      {TRUSTS.map((trust) => (
        <option key={trust.value} value={trust.value}>
          {t(trust.label)}
        </option>
      ))}
    </select>
  );
}

function stateText(server: McpServerView): string {
  switch (server.state) {
    case "pending":
      return t("Waiting for you");
    case "off":
      return t("Off");
    case "failed":
      return t("Failed");
    case "ready":
      return plural(server.tools.length, "{count} tool", "{count} tools");
    default:
      return t("Not started yet");
  }
}

/** `NAME=value` lines; a line without `=` is ignored. */
function parseSecrets(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf("=");
    if (at <= 0) continue;
    values[line.slice(0, at).trim()] = line.slice(at + 1);
  }
  return values;
}

function ServerEditor({ server, onDone }: { server: McpServerView | undefined; onDone: () => void }) {
  const { request } = useStore();
  const [name, setName] = useState(server?.name ?? "");
  const [transport, setTransport] = useState<"stdio" | "http">(server?.transport ?? "stdio");
  const [command, setCommand] = useState(server?.command ?? "");
  const [args, setArgs] = useState((server?.args ?? []).join("\n"));
  const [url, setUrl] = useState(server?.url ?? "");
  const [secrets, setSecrets] = useState("");
  const [removed, setRemoved] = useState<string[]>([]);
  const [trust, setTrust] = useState<McpTrust>(server?.trust ?? "ask");
  const keys = transport === "stdio" ? (server?.envKeys ?? []) : (server?.headerKeys ?? []);
  const save = useAction(() => {
    const values: Record<string, string | null> = parseSecrets(secrets);
    for (const key of removed) if (!(key in values)) values[key] = null;
    return request({
      type: "mcp_server_set",
      ...(server ? { serverId: server.id } : {}),
      name: name.trim(),
      transport,
      ...(transport === "stdio"
        ? {
            command: command.trim(),
            args: args
              .split(/\r?\n/)
              .map((arg) => arg.trim())
              .filter(Boolean),
            env: values,
          }
        : { url: url.trim(), headers: values }),
      trust,
      enabled: server?.enabled ?? true,
    });
  }, onDone);
  const ready =
    name.trim() !== "" && (transport === "stdio" ? command.trim() !== "" : /^https?:\/\//i.test(url.trim()));

  return (
    <form
      className="dialog-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !save.busy) void save.trigger();
      }}
    >
      <div className="field-row">
        <label className="field">
          <span className="field-label">{t("Name")}</span>
          <input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">{t("Kind")}</span>
          <select
            value={transport}
            onChange={(event) => setTransport(event.target.value as "stdio" | "http")}
          >
            <option value="stdio">{t("A program on this computer (stdio)")}</option>
            <option value="http">{t("An address (streamable HTTP)")}</option>
          </select>
        </label>
      </div>
      {transport === "stdio" ? (
        <>
          <label className="field">
            <span className="field-label">{t("Command")}</span>
            <input
              className="mono"
              value={command}
              spellCheck={false}
              placeholder="npx"
              onChange={(event) => setCommand(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">{t("Arguments, one per line")}</span>
            <textarea
              className="mono"
              rows={3}
              value={args}
              spellCheck={false}
              placeholder={"-y\n@modelcontextprotocol/server-filesystem\nC:\\path"}
              onChange={(event) => setArgs(event.target.value)}
            />
          </label>
        </>
      ) : (
        <label className="field">
          <span className="field-label">{t("Address")}</span>
          <input
            className="mono"
            value={url}
            spellCheck={false}
            placeholder="https://example.com/mcp"
            onChange={(event) => setUrl(event.target.value)}
          />
        </label>
      )}
      <label className="field">
        <span className="field-label">
          {transport === "stdio" ? t("Environment variables (NAME=value)") : t("Headers (Name=value)")}
        </span>
        <textarea
          className="mono"
          rows={2}
          value={secrets}
          spellCheck={false}
          autoComplete="off"
          placeholder={transport === "stdio" ? "GITHUB_TOKEN=…" : "Authorization=Bearer …"}
          onChange={(event) => setSecrets(event.target.value)}
        />
      </label>
      {keys.length > 0 && (
        <p className="field-hint">
          {t("Stored:")}{" "}
          {keys.map((key) => (
            <label key={key} className="check">
              <input
                type="checkbox"
                checked={!removed.includes(key)}
                onChange={(event) =>
                  setRemoved((list) =>
                    event.target.checked ? list.filter((k) => k !== key) : [...list, key],
                  )
                }
              />
              <code>{key}</code>
            </label>
          ))}
        </p>
      )}
      <p className="field-hint">
        {t(
          "Values go to this computer's credential store and are never shown again; a name typed again replaces its value.",
        )}
      </p>
      <div className="field">
        <span className="field-label">{t("Approval")}</span>
        <TrustSelect value={trust} onChange={setTrust} />
      </div>
      <div className="row-actions">
        <button type="submit" className="button button-primary" disabled={!ready || save.busy}>
          {server ? t("Save") : t("Add")}
        </button>
        <button type="button" className="button button-secondary" onClick={onDone}>
          {t("Cancel")}
        </button>
      </div>
      {save.error && (
        <p className="inline-error" role="alert">
          {save.error}
        </p>
      )}
    </form>
  );
}

function ServerRow({ server, onEdit }: { server: McpServerView; onEdit: () => void }) {
  const { request } = useStore();
  const act = useAction((run: () => Promise<Ack>) => run());
  const busy = act.busy || servedRemotely;
  const what =
    server.transport === "stdio"
      ? [server.command, ...(server.args ?? [])].filter(Boolean).join(" ")
      : server.url;
  const keys = server.transport === "stdio" ? server.envKeys : server.headerKeys;
  return (
    <li className="project-row">
      <div className="project-text">
        <span className="project-name">
          {server.name}{" "}
          <span className={server.state === "failed" ? "pill pill-negative" : "pill"}>
            {stateText(server)}
          </span>
        </span>
        {server.folder && (
          <span className="muted">{t("From {file}", { file: `${server.folder}\\.mcp.json` })}</span>
        )}
        <code className="muted">{what}</code>
        {keys.length > 0 && (
          <span className="muted">{t("Secrets: {names}", { names: keys.join(", ") })}</span>
        )}
        {server.error && <span className="inline-error">{server.error}</span>}
        {server.checkedAt && (
          <span className="muted">{t("Checked {time}", { time: timeAgo(server.checkedAt) })}</span>
        )}
        {act.error && (
          <span className="inline-error" role="alert">
            {act.error}
          </span>
        )}
      </div>
      <span />
      <div className="row-actions">
        {server.origin === "project" && server.state === "pending" ? (
          <>
            <button
              type="button"
              className="button button-primary button-small"
              disabled={busy}
              onClick={() =>
                void act.trigger(() =>
                  request({ type: "mcp_server_approve", serverId: server.id, approve: true, trust: "ask" }),
                )
              }
            >
              {t("Allow")}
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={busy}
              onClick={() =>
                void act.trigger(() =>
                  request({ type: "mcp_server_approve", serverId: server.id, approve: false, trust: "ask" }),
                )
              }
            >
              {t("Decline")}
            </button>
          </>
        ) : (
          <>
            <TrustSelect
              value={server.trust}
              disabled={busy || !server.enabled}
              onChange={(trust) =>
                void act.trigger(() =>
                  server.origin === "project"
                    ? request({ type: "mcp_server_approve", serverId: server.id, approve: true, trust })
                    : request({
                        type: "mcp_server_set",
                        serverId: server.id,
                        name: server.name,
                        transport: server.transport,
                        ...(server.transport === "stdio"
                          ? { command: server.command ?? "", args: server.args ?? [] }
                          : { url: server.url ?? "" }),
                        trust,
                        enabled: server.enabled,
                      }),
                )
              }
            />
            {server.enabled && (
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={act.busy}
                onClick={() =>
                  void act.trigger(() => request({ type: "mcp_server_check", serverId: server.id }))
                }
              >
                {t("Check")}
              </button>
            )}
            {server.origin === "owner" && (
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={onEdit}
              >
                {t("Edit")}
              </button>
            )}
          </>
        )}
        {server.state !== "pending" && (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={busy}
            onClick={() =>
              void act.trigger(() => request({ type: "mcp_server_delete", serverId: server.id }))
            }
          >
            {server.origin === "owner" ? t("Remove") : t("Ask again")}
          </button>
        )}
      </div>
    </li>
  );
}

export function McpSettings() {
  const { workspace } = useStore();
  const servers = workspace?.mcpServers;
  /** The server open in the editor; `null` for a new one. */
  const [editing, setEditing] = useState<McpServerView | null>();
  if (servers === undefined) return null;
  const ready = servers.filter((server) => server.state === "ready").length;

  return (
    <section className="panel" aria-labelledby="mcp-title">
      <div className="panel-head">
        <h2 className="panel-title" id="mcp-title">
          {t("MCP servers")}
        </h2>
        <div className="row-actions">
          <span className="pill">{t("{ready} of {total} ready", { ready, total: servers.length })}</span>
          {editing === undefined && (
            <button
              type="button"
              className="button button-primary button-small"
              disabled={servedRemotely}
              onClick={() => setEditing(null)}
            >
              {t("Add server")}
            </button>
          )}
        </div>
      </div>
      <p className="field-hint">
        {t(
          "Vidar's agent loads a server's tools when it needs them. A project's .mcp.json only proposes servers: they wait here until you allow them.",
        )}
        {servedRemotely && t(" Servers can be changed only from the computer Vidar runs on.")}
      </p>
      {editing !== undefined && (
        <ServerEditor
          key={editing?.id ?? ""}
          server={editing ?? undefined}
          onDone={() => setEditing(undefined)}
        />
      )}
      {servers.length === 0 ? (
        <p className="muted empty-line">{t("No servers yet.")}</p>
      ) : (
        <ul className="project-list">
          {servers.map((server) => (
            <ServerRow key={server.id} server={server} onEdit={() => setEditing(server)} />
          ))}
        </ul>
      )}
    </section>
  );
}
