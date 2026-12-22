import type { MemoryExcerpt, MemoryRoute } from "@vidar/protocol";
import { useId, useState } from "react";
import { t } from "./i18n.tsx";
import { offeredModels } from "./offeredModels.ts";
import { useStore } from "./store.tsx";

export function MemorySelection({
  route,
  saved,
  query,
  projectId,
}: {
  route: MemoryRoute | null;
  saved: (route: MemoryRoute | null) => void;
  query: string;
  projectId?: string;
}) {
  const { workspace, request, models } = useStore();
  const id = useId();
  const [accountId, account] = useState(route?.accountId ?? ""),
    [model, setModel] = useState(route?.model ?? "");
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [excerpts, setExcerpts] = useState<MemoryExcerpt[]>();
  const accounts = workspace?.accounts.filter((a) => a.kind !== "oauth") ?? [],
    selected = accounts.find((a) => a.id === accountId);
  const modified = accountId !== (route?.accountId ?? "") || (!!accountId && model !== route?.model);
  async function save() {
    setBusy(true);
    const next = accountId ? { accountId, model: model.trim() } : null;
    const ack = await request({ type: "memory_route_set", route: next });
    setBusy(false);
    if (ack.ok) saved(next);
    else setNotice(ack.error ?? t("Route was not saved."));
  }
  async function digest() {
    if (!route) return;
    setBusy(true);
    setExcerpts(undefined);
    setNotice(t("Selecting passages…"));
    const ack = await request({ type: "memory_digest", route, query, projectId });
    setBusy(false);
    if (!ack.ok) {
      setNotice(ack.error ?? t("Selection unavailable."));
      return;
    }
    setExcerpts(ack.memoryDigest ?? []);
    setNotice(ack.memoryDigest?.length ? t("Selected passages") : t("No matching passages selected."));
  }
  return (
    <details className="notebook">
      <summary>{t("Memory model · {model}", { model: route?.model ?? t("Index only") })}</summary>
      <p className="muted">
        {t(
          "Search stays offline. Selecting passages sends the query and excerpts from up to six matching memories to the saved account. An API call may be billed. Results quote saved text; nothing is written back.",
        )}
      </p>
      <div className="repo-controls">
        <label>
          {t("Selection account")}{" "}
          <select
            value={accountId}
            disabled={busy}
            onChange={(e) => {
              account(e.target.value);
              setModel("");
              setExcerpts(undefined);
            }}
          >
            <option value="">{t("Index only · no model")}</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label} · {a.provider}
              </option>
            ))}
          </select>
        </label>
        {accountId && (
          <label>
            {t("Selection model")}{" "}
            <input
              value={model}
              disabled={busy}
              list={id}
              placeholder={`${selected?.provider ?? "provider"}/model`}
              onChange={(e) => setModel(e.target.value)}
            />
            <datalist id={id}>
              {offeredModels(models, model.trim())
                .filter((m) => m.provider === selected?.provider)
                .map((m) => (
                  <option key={m.ref} value={m.ref} />
                ))}
            </datalist>
          </label>
        )}
        <button
          type="button"
          className="button button-secondary"
          disabled={
            busy || !modified || (!!accountId && (!selected || !model.startsWith(`${selected.provider}/`)))
          }
          onClick={() => void save()}
        >
          {t("Save memory route")}
        </button>
      </div>
      {route && (
        <button
          type="button"
          className="button"
          disabled={busy || !query.trim() || modified || !selected}
          onClick={() => void digest()}
        >
          {query.trim()
            ? t("Select passages for “{query}”", { query })
            : t("Select passages after searching")}
        </button>
      )}
      <p role="status">{notice}</p>
      {!!excerpts?.length && (
        <ol>
          {excerpts.map((e) => (
            <li key={`${e.source}:${e.title}:${e.text.slice(0, 80)}`}>
              <strong>{e.title}</strong>
              <blockquote>{e.text}</blockquote>
              <small>{t("Source: {source}", { source: e.source })}</small>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
