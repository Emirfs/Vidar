/**
 * Recorded flows in the preview pane (ADR 0026, beyond the phases): the way from a page to a state of it
 * (a dialog open, a form filled). The owner records one by using the page while Record is on (the bridge
 * reports each click, typed text and key as a step); the service keeps it per conversation and plays it
 * again, in the pane, for the owner or the agent (`ui_flows`).
 */
import type { UiFlow, UiFlowStep } from "@cockpit/protocol";
import { useEffect, useState } from "react";
import { msg, plural, t } from "./i18n.tsx";
import { CloseIcon, PlayIcon, RecordIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { useStore } from "./store.tsx";

/** The conversation's flows, kept current by `ui_flows` frames. */
export function useUiFlows(conversation: string): UiFlow[] {
  const { request, onUi, connection } = useStore();
  const [flows, setFlows] = useState<UiFlow[]>([]);
  const connected = connection.state === "connected";
  useEffect(() => {
    if (!connected) return;
    let live = true;
    void request({ type: "ui_flow_list", conversation }).then((ack) => {
      if (live && ack.ok && ack.uiFlows) setFlows(ack.uiFlows);
    });
    const off = onUi((message) => {
      if (message.type === "ui_flows" && message.conversation === conversation) setFlows(message.flows);
    });
    return () => {
      live = false;
      off();
    };
  }, [conversation, connected, request, onUi]);
  return flows;
}

const short = (text: string, max = 40) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** A step in words, for the owner. */
export function flowStepText(step: UiFlowStep): string {
  const what = step.text && step.op !== "type" ? `“${short(step.text)}”` : (step.selector ?? "");
  switch (step.op) {
    case "navigate":
      return t("Go to {url}", { url: step.url ?? "" });
    case "type":
      return t("Type “{text}” into {field}", {
        text: short(step.text ?? ""),
        field: step.field ? `“${short(step.field)}”` : (step.selector ?? ""),
      });
    case "press":
      return t("Press {key}", { key: step.key ?? "Enter" });
    case "hover":
      return t("Point at {what}", { what });
    case "scroll":
      return t("Scroll to {what}", { what });
    case "wait":
      return t("Wait for {what}", { what });
    default:
      return t("Click {what}", { what });
  }
}

const BY_LABEL: Record<UiFlow["by"], string> = {
  owner: msg("Recorded by you"),
  agent: msg("Saved by the agent"),
};

/** The side list: the recording under way, then the saved flows, each played with one click. */
export function FlowList({
  flows,
  recording,
  playing,
  canRecord,
  onRecord,
  onPlay,
  onDelete,
}: {
  flows: readonly UiFlow[];
  recording: { steps: readonly UiFlowStep[] } | undefined;
  playing: string | undefined;
  canRecord: boolean;
  onRecord: () => void;
  onPlay: (flow: UiFlow) => void;
  onDelete: (flow: UiFlow) => void;
}) {
  return (
    <div className="preview-pins preview-flows">
      {recording ? (
        <div className="preview-flow-recording">
          <strong>{t("Recording")}</strong>
          {recording.steps.length === 0 ? (
            <p className="muted">{t("Use the page: each click, text and key becomes a step.")}</p>
          ) : (
            <ol className="preview-flow-steps">
              {recording.steps.map((step, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: steps only grow, in order.
                <li key={index}>{flowStepText(step)}</li>
              ))}
            </ol>
          )}
        </div>
      ) : flows.length === 0 ? (
        <p className="muted preview-pins-empty">
          {t(
            "No flows yet. Record the way to a state of the page (a dialog open, a form filled) to play it again after a reload; the agent can play it too.",
          )}
        </p>
      ) : null}
      {flows.length > 0 && (
        <ul className="preview-flow-list">
          {flows.map((flow) => (
            <li key={flow.id} className="preview-flow" data-playing={playing === flow.id}>
              <IconButton
                label={t("Play {name}", { name: flow.name })}
                disabled={playing !== undefined || recording !== undefined}
                onClick={() => onPlay(flow)}
              >
                <PlayIcon />
              </IconButton>
              <details className="preview-flow-body">
                <summary>
                  <span className="preview-flow-name">{flow.name}</span>
                  <span className="muted">
                    {" · "}
                    {plural(flow.steps.length, "1 step", "{count} steps")}
                    {" · "}
                    {t(BY_LABEL[flow.by])}
                  </span>
                </summary>
                <p className="muted preview-flow-start">{flow.start}</p>
                <ol className="preview-flow-steps">
                  {flow.steps.map((step, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a saved flow's steps do not move.
                    <li key={index}>{flowStepText(step)}</li>
                  ))}
                </ol>
              </details>
              <IconButton
                label={t("Delete the flow {name}", { name: flow.name })}
                onClick={() => onDelete(flow)}
              >
                <CloseIcon />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {!recording && (
        <div className="preview-pins-foot">
          <button
            type="button"
            className="button button-secondary"
            disabled={!canRecord || playing !== undefined}
            title={t("Record what you do in the page, to play it again")}
            onClick={onRecord}
          >
            <RecordIcon />
            {t("Record a flow")}
          </button>
        </div>
      )}
    </div>
  );
}

/** The bar shown while recording: how many steps, a name, Save and Discard. */
export function RecordingBar({
  steps,
  onSave,
  onDiscard,
}: {
  steps: number;
  onSave: (name: string) => void;
  onDiscard: () => void;
}) {
  const [name, setName] = useState("");
  return (
    <form
      className="preview-dev preview-recording"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() && steps > 0) onSave(name.trim());
      }}
    >
      <span className="preview-recording-dot" aria-hidden="true" />
      <span>
        {t("Recording")}
        {" · "}
        {plural(steps, "1 step", "{count} steps")}
      </span>
      <input
        aria-label={t("Flow name")}
        placeholder={t("Name it, e.g. Open the settings dialog")}
        value={name}
        maxLength={120}
        onChange={(event) => setName(event.target.value)}
      />
      <button type="submit" className="button button-primary" disabled={!name.trim() || steps === 0}>
        {t("Save the flow")}
      </button>
      <button type="button" className="button button-secondary" onClick={onDiscard}>
        {t("Discard")}
      </button>
    </form>
  );
}
