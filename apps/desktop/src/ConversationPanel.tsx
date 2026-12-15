/**
 * The focused conversation's tabs in the window's right panel (ADR 0045, replacing ADR 0043's side column):
 * Changes (the files its agent changed, with their diffs), Document (its artifacts, a version switch each)
 * and Plan (the agent's plan with the tool calls of each step, the Flow panel). Only the conversation in the
 * focused pane publishes them, and a tab is there only while it has something to show. The thread's file
 * chips and artifact cards open the matching tab (`panelTabs.ts`).
 */
import type { TodoItem } from "@vidar/protocol";
import { useContext, useEffect, useMemo, useRef } from "react";
import { ArtifactPanel, showArtifact } from "./Artifacts.tsx";
import { ChangesTab } from "./ChangesTab.tsx";
import { conversationChanges } from "./changes.ts";
import { t } from "./i18n.tsx";
import { PaneFocusContext } from "./nav.tsx";
import {
  type ConversationTab,
  closeConversationTab,
  openConversationTab,
  useConversationTabs,
} from "./panelTabs.ts";
import { type PanelTab, publishPanelTabs } from "./RightPanel.tsx";
import { type CardHost, type EventIndex, summaryOf } from "./RunView.tsx";
import { type FlowEntry, WorkflowPanel } from "./WorkflowPanel.tsx";

/** One owner for every conversation: the focused one replaces the last. */
const OWNER = "conversation";

export function useConversationPanel({
  conversation,
  host,
  entries,
  index,
  plan,
  loaded,
}: {
  /** `chat:<id>` or `run:<id>`. */
  conversation: string;
  /** Undefined while a run is not known yet: no tabs then. */
  host: CardHost | undefined;
  /** The conversation's timeline: its events with their times. */
  entries: readonly FlowEntry[];
  index: EventIndex;
  /** The agent's plan, when it keeps one. */
  plan: readonly TodoItem[] | undefined;
  /** Whether the conversation's events have arrived: what was there before is not news. */
  loaded: boolean;
}): void {
  const focused = useContext(PaneFocusContext);
  const cwd = host ? summaryOf(host).cwd : "";
  const files = useMemo(() => conversationChanges(entries, cwd), [entries, cwd]);
  const { artifacts } = index;
  const { closed } = useConversationTabs(conversation);

  // What each tab shows, in one string: a closed tab comes back when it changes.
  const changes = files.map((file) => `${file.path} ${file.added} ${file.removed}`).join("\n");
  const doc = [...artifacts].map(([id, versions]) => `${id} ${versions.length}`).join("\n");
  const steps = plan?.map((item) => item.text).join("\n") ?? "";

  const tabs = useMemo(() => {
    const shown: PanelTab[] = [];
    if (!host) return shown;
    const add = (id: ConversationTab, content: string, label: string, body: PanelTab["body"]) => {
      if (content !== "" && closed.get(id) !== content)
        shown.push({ id, label, body, onClose: () => closeConversationTab(conversation, id, content) });
    };
    add(
      "changes",
      changes,
      t("Changes"),
      <ChangesTab conversation={conversation} host={host} files={files} index={index} />,
    );
    add("doc", doc, t("Document"), <ArtifactPanel conversation={conversation} artifacts={artifacts} />);
    add("plan", steps, t("Plan"), <WorkflowPanel host={host} entries={entries} />);
    return shown;
  }, [conversation, host, entries, index, files, artifacts, closed, changes, doc, steps]);

  useEffect(() => (focused ? publishPanelTabs(OWNER, tabs) : undefined), [focused, tabs]);

  // A new artifact made while the conversation is on screen opens on itself, as in Claude.
  const known = useRef<ReadonlySet<string> | undefined>(undefined);
  const ids = [...artifacts.keys()].join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the set of artifacts changes.
  useEffect(() => {
    if (!loaded) return;
    const now = new Set(artifacts.keys());
    const before = known.current;
    known.current = now;
    if (before === undefined || !focused) return;
    const arrived = [...now].filter((id) => !before.has(id)).at(-1);
    if (arrived === undefined) return;
    showArtifact(conversation, { artifactId: arrived });
    openConversationTab(conversation, "doc");
  }, [ids, loaded]);
}
