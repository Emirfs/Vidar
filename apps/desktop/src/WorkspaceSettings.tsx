/**
 * Settings › Workspace: how this workspace feels to use. Each section is its own component and panel, so
 * adding one is one line here.
 */
import { LayoutSettings } from "./LayoutSettings.tsx";
import { NotifySettings } from "./NotifySettings.tsx";
import { QuickActionsSettings } from "./QuickActionsSettings.tsx";
import { StatusWidgetSettings } from "./StatusWidgetSettings.tsx";
import { useStore } from "./store.tsx";

export function WorkspaceSettings() {
  const { workspace } = useStore();
  const owner = (workspace?.team.me.role ?? "owner") === "owner";
  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>Workspace</h1>
          <p className="title-line">Saved prompts, saved layouts, notifications and the status bar.</p>
        </div>
      </div>
      <QuickActionsSettings />
      {/* Notifications: this device's own, kept in localStorage. */}
      <NotifySettings />
      <LayoutSettings />
      {/* The status bar command runs on the service's computer, so only its owner sets it. */}
      {owner && <StatusWidgetSettings />}
    </div>
  );
}
