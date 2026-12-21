/**
 * Two settings pages made of panels, each its own component, so adding one is one line here:
 * Settings › Agent › Behaviour (`WorkspaceSettings`, page kind `workspace`) and Settings › Appearance
 * (`AppearanceSettings`).
 */

import { AppearancePage } from "./AppearancePage.tsx";
import { CommandRulesSettings } from "./CommandRulesSettings.tsx";
import { FreshStartSettings } from "./FreshStartSettings.tsx";
import { GatesSettings } from "./GatesSettings.tsx";
import { t } from "./i18n.tsx";
import { KeepWarmSettings } from "./KeepWarmSettings.tsx";
import { LayoutSettings } from "./LayoutSettings.tsx";
import { McpSettings } from "./McpSettings.tsx";
import { MemorySettings } from "./MemorySettings.tsx";
import { NotifySettings } from "./NotifySettings.tsx";
import { PlanRemindersSettings } from "./PlanRemindersSettings.tsx";
import { ProfileSettings } from "./ProfileSettings.tsx";
import { PushSettings } from "./PushSettings.tsx";
import { QuickActionsSettings } from "./QuickActionsSettings.tsx";
import { StatusWidgetSettings } from "./StatusWidgetSettings.tsx";
import { useStore } from "./store.tsx";

/** How agents work for you: plan reminders, gates, command rules, profiles, keep-warm, memory and saved prompts. */
export function WorkspaceSettings() {
  const { workspace } = useStore();
  const role = workspace?.team.me.role ?? "owner";
  const owner = role === "owner";
  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Agent behaviour")}</h1>
        </div>
      </div>
      {/* How every conversation's agent is held to its plan: the owner's to choose. */}
      {owner && <PlanRemindersSettings />}
      {/* The checks every turn of the agent has to pass (ADR 0041): the owner's to choose. */}
      {owner && <GatesSettings />}
      {/* Which shell commands run unasked, ask or are refused: the owner's to choose. */}
      {owner && <CommandRulesSettings />}
      {/* Servers whose tools the agent may load (ADR 0051): they run on this computer, so the owner's. */}
      {owner && <McpSettings />}
      {/* Listing profiles is for those who start chats and runs; viewers do neither. */}
      {role !== "viewer" && <ProfileSettings />}
      {/* What new chats started here do with their prompt cache: for those who start chats. */}
      {role !== "viewer" && <KeepWarmSettings />}
      <MemorySettings />
      {/* Everything into memory, then the chats cleared (ADR 0049): the owner's. */}
      {owner && <FreshStartSettings />}
      <QuickActionsSettings />
    </div>
  );
}

/** How the app looks and tells you things: appearance, layouts, the status bar and notifications. */
export function AppearanceSettings() {
  const { workspace } = useStore();
  const owner = (workspace?.team.me.role ?? "owner") === "owner";
  return (
    <div className="canvas-inner">
      <AppearancePage />
      <LayoutSettings />
      {/* The status bar command runs on the service's computer, so only its owner sets it. */}
      {owner && <StatusWidgetSettings />}
      {/* Notifications: this device's own, kept in localStorage. */}
      <NotifySettings />
      {/* Phone notifications (Web Push): the user's phones, kept by the service. */}
      <PushSettings />
    </div>
  );
}
