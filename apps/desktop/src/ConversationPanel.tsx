/**
 * What a conversation can show in the window's right panel (ADR 0045, amended 2026-12-18): its changes (the
 * files its agent changed, with their diffs), its document (its artifacts, a version switch each) and its
 * flow (the tool calls under each step of the agent's plan, the Flow panel). None of them is there until
 * asked for: the thread's file chips open the changes, an artifact card the document, the plan line's Flow
 * the flow (`conversationViews.ts`). A view is on offer only while it has something to show.
 */
import type { TodoItem } from "@vidar/protocol";
import { useContext, useEffect, useMemo, useRef } from "react";
import { ArtifactPanel, showArtifact } from "./Artifacts.tsx";
import { ChangesTab } from "./ChangesTab.tsx";
import { conversationChanges } from "./changes.ts";
import { conversationViewId, openConversationView } from "./conversationViews.ts";
import { t } from "./i18n.tsx";
import { BranchIcon, ListIcon } from "./icons.tsx";
import { PaneFocusContext } from "./nav.tsx";
import { type PanelView, publishPanelViews } from "./panelViews.ts";
import { type CardHost, type EventIndex, summaryOf } from "./RunView.tsx";
import { type FlowEntry, WorkflowPanel } from "./WorkflowPanel.tsx";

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
  /** Undefined while a run is not known yet: no views then. */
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
  const planned = (plan?.length ?? 0) > 0;

  const views = useMemo(() => {
    const shown: PanelView[] = [];
    if (!host) return shown;
    if (files.length > 0)
      shown.push({
        id: conversationViewId(conversation, "changes"),
        label: t("Changes"),
        icon: <BranchIcon />,
        body: <ChangesTab conversation={conversation} host={host} files={files} index={index} />,
      });
    if (artifacts.size > 0)
      shown.push({
        id: conversationViewId(conversation, "doc"),
        label: t("Document"),
        body: <ArtifactPanel conversation={conversation} artifacts={artifacts} />,
        bare: true,
        wide: true,
      });
    if (planned)
      shown.push({
        id: conversationViewId(conversation, "flow"),
        label: t("Flow"),
        icon: <ListIcon />,
        body: <WorkflowPanel host={host} entries={entries} />,
      });
    return shown;
  }, [conversation, host, entries, index, files, artifacts, planned]);

  // Every conversation on screen offers its own views; the focused pane's come first for the toggle.
  useEffect(() => publishPanelViews(conversation, views, focused), [conversation, views, focused]);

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
    openConversationView(conversation, "doc");
  }, [ids, loaded]);
}
