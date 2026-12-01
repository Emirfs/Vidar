import type { RunEvent } from "@cockpit/protocol";
import { locale, msg, plural, t } from "./i18n.tsx";

type Batch = Extract<RunEvent, { kind: "helper_batch" }>;
type State = Extract<RunEvent, { kind: "helper_state" }>["state"];
const STATE_LABEL: Record<string, string> = {
  queued: msg("queued"),
  working: msg("working"),
  done: msg("done"),
  failed: msg("failed"),
  blocked: msg("blocked"),
};

export interface HelperActivity {
  state?: State;
  tokens?: number;
}

/** A row is one assignment; each lane belongs to a prerequisite. Positions follow the declared order. */
export function HelperGraph({
  batch,
  activity,
  atRest,
}: {
  batch: Batch;
  activity?: ReadonlyMap<string, HelperActivity> | undefined;
  atRest: boolean;
}) {
  const indices = new Map(batch.assignments.map((a, i) => [a.name, i + 1]));
  const nodes = [{ name: t("Main agent"), dependsOn: [] }, ...batch.assignments];
  const step = 52;
  const width = 24 + 5 * nodes.length;
  const y = (i: number) => (i + 0.5) * step;
  return (
    <details className="helper-graph" open>
      <summary>
        {t("Agent work")}{" "}
        <span className="helper-graph-count">
          {plural(batch.assignments.length, "{count} helper", "{count} helpers")}
        </span>
      </summary>
      <div className="helper-graph-body">
        <svg aria-hidden="true" width={width} height={step * nodes.length}>
          {batch.assignments.flatMap((node, i) =>
            (node.dependsOn.length ? node.dependsOn.map((d) => indices.get(d)) : [0]).map((from) => {
              if (from === undefined || from > i) return null;
              const lane = 7 + from * 5;
              return (
                <path
                  key={`${from}-${node.name}`}
                  d={`M${width - 4} ${y(from)} H${lane} V${y(i + 1)} H${width - 4}`}
                  fill="none"
                  stroke="var(--muted)"
                />
              );
            }),
          )}
          {nodes.map((node, i) => (
            <circle
              key={i === 0 ? "root" : `node-${node.name}`}
              cx={width - 4}
              cy={y(i)}
              r="3"
              fill="var(--text)"
            />
          ))}
        </svg>
        <ol className="helper-graph-nodes" aria-label={t("Helper assignments")}>
          {nodes.map((node, i) => {
            const item = i ? activity?.get(node.name) : undefined;
            const state = item?.state ?? "queued";
            const label =
              atRest && (state === "working" || state === "queued")
                ? t("No final status")
                : t(STATE_LABEL[state] ?? state);
            const parents = node.dependsOn.join(", ") || t("Main agent");
            return (
              <li key={i === 0 ? "root" : `helper-${node.name}`}>
                <strong className="helper-graph-name" title={node.name}>
                  {node.name}
                </strong>
                {i > 0 && (
                  <small title={t("Depends on: {names}", { names: parents })}>
                    <span className="visually-hidden">{t("Depends on: {names}", { names: parents })}. </span>
                    <span data-state={state}>{label}</span>
                    {item?.tokens !== undefined &&
                      ` · ${t("{count} tokens", { count: item.tokens.toLocaleString(locale()) })}`}
                  </small>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </details>
  );
}
