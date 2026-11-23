/**
 * What only the desktop shell offers the UI: files the OS asked cockpit to open (a double-clicked `.md`,
 * on first launch or while cockpit already runs). The shell keeps them until the UI takes them, and says
 * when new ones arrive, so none is lost to a UI that is still starting. Outside Tauri this does nothing.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IN_TAURI } from "./Workspace.tsx";

/** Calls `open` with every file waiting now and with each later batch; returns the unsubscribe. */
export function onOpenFiles(open: (paths: string[]) => void): () => void {
  if (!IN_TAURI) return () => {};
  const take = () =>
    void invoke<string[]>("take_open_files").then((paths) => {
      if (paths.length > 0) open(paths);
    });
  const unlisten = listen("open-files", take);
  take();
  return () => void unlisten.then((stop) => stop());
}
