/**
 * Settings › Workspace: how this workspace feels to use. Each section is its own component and panel, so
 * adding one is one line here.
 */

import { t } from "./i18n.tsx";
import { LayoutSettings } from "./LayoutSettings.tsx";
import { MemorySettings } from "./MemorySettings.tsx";
import { NotifySettings } from "./NotifySettings.tsx";
import { PlanRemindersSettings } from "./PlanRemindersSettings.tsx";
import { ProfileSettings } from "./ProfileSettings.tsx";
import { PushSettings } from "./PushSettings.tsx";
import { QuickActionsSettings } from "./QuickActionsSettings.tsx";
import { StatusWidgetSettings } from "./StatusWidgetSettings.tsx";
import { useStore } from "./store.tsx";

export function WorkspaceSettings() {
  const { workspace } = useStore();
  const role = workspace?.team.me.role ?? "owner";
  const owner = role === "owner";
  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Workspace")}</h1>
          <p className="title-line">
            {t(
              "Saved prompts, saved layouts, agent profiles, the agent's memory and plan reminders, notifications and the status bar.",
            )}
          </p>
        </div>
      </div>
      <QuickActionsSettings />
      {/* Notifications: this device's own, kept in localStorage. */}
      <NotifySettings />
      {/* Phone notifications (Web Push): the user's phones, kept by the service. */}
      <PushSettings />
      <LayoutSettings />
      {/* Listing profiles is for those who start chats and runs; viewers do neither. */}
      {role !== "viewer" && <ProfileSettings />}
      <MemorySettings />
      {/* How every conversation's agent is held to its plan: the owner's to choose. */}
      {owner && <PlanRemindersSettings />}
      {/* The status bar command runs on the service's computer, so only its owner sets it. */}
      {owner && <StatusWidgetSettings />}
    </div>
  );
}
