/**
 * What only the desktop shell offers the UI: files the OS asked cockpit to open (a double-clicked `.md`,
 * on first launch or while cockpit already runs). The shell keeps them until the UI takes them, and says
 * when new ones arrive, so none is lost to a UI that is still starting. Outside Tauri this does nothing.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IN_TAURI } from "./shortcuts.ts";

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

/** Calls `take` with the paths of files dragged onto the window from Explorer; returns the unsubscribe. */
export function onDroppedFiles(take: (paths: string[]) => void): () => void {
  if (!IN_TAURI) return () => {};
  const unlisten = listen<string[]>("files-dropped", (event) => take(event.payload));
  return () => void unlisten.then((stop) => stop());
}

/**
 * A picture of the part of the window `box` covers (CSS pixels), as a PNG data URL at most `maxWidth` wide:
 * the preview pane's screenshot (ADR 0026, phase 3). The shell pictures the whole web view (`capture_view`,
 * WebView2's own capture, Windows only); undefined outside Tauri or when that fails.
 */
export async function captureBox(
  box: { left: number; top: number; width: number; height: number },
  maxWidth: number,
  type: "image/png" | "image/jpeg" = "image/png",
): Promise<string | undefined> {
  if (!IN_TAURI || box.width < 1 || box.height < 1) return undefined;
  try {
    const bytes = await invoke<ArrayBuffer>("capture_view");
    const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    // The picture is in device pixels; the box in CSS pixels.
    const scale = picture.width / window.innerWidth;
    const width = Math.min(maxWidth, Math.round(box.width * scale));
    const height = Math.round((box.height / box.width) * width);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas
      .getContext("2d")
      ?.drawImage(
        picture,
        box.left * scale,
        box.top * scale,
        box.width * scale,
        box.height * scale,
        0,
        0,
        width,
        height,
      );
    picture.close();
    return canvas.toDataURL(type, 0.82);
  } catch (error) {
    console.warn("The window could not be pictured:", error);
    return undefined;
  }
}
