/**
 * Markdown files dragged in from Explorer open as document tabs. The page only gets them as `File`s,
 * without their paths, so it hands them to the desktop shell through WebView2
 * (`chrome.webview.postMessageWithAdditionalObjects`); the shell reads the paths and queues them like
 * double-clicked files, and `onOpenFiles` opens them. Only file drags are taken here, in the capture
 * phase: the page's own drags (board cards, conversations onto panes and the tab bar) never carry files
 * and pass untouched. Outside the Windows desktop app this renders nothing.
 */
import { useEffect, useState } from "react";

declare global {
  interface Window {
    /** WebView2's page API; present only inside the Windows desktop app. */
    chrome?: {
      webview?: { postMessageWithAdditionalObjects?: (message: string, objects: readonly File[]) => void };
    };
  }
}

/**
 * Read by the shell (`FILES_DROPPED` in `src-tauri/src/lib.rs`). A string, because the shell's own IPC
 * listener drops any other message before cockpit's sees it; Tauri logs one JSON error for it.
 */
const FILES_DROPPED = "cockpit:files-dropped";

/** How long the note about skipped files stays up. */
const NOTICE_MS = 4000;

export function FileDrop() {
  const [over, setOver] = useState(false);
  const [notice, setNotice] = useState<string>();

  useEffect(() => {
    const webview = window.chrome?.webview;
    const post = webview?.postMessageWithAdditionalObjects?.bind(webview);
    if (!post) return;
    // Enter and leave fire for every element the drag crosses; the window is left when they balance.
    let depth = 0;
    let noticeTimer: number | undefined;
    const take = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    };
    const onEnter = (event: DragEvent) => {
      if (!take(event)) return;
      depth += 1;
      setOver(true);
    };
    const onLeave = (event: DragEvent) => {
      if (!take(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    // Also shows the overlay: a drag that entered before this listener existed sends no enter of its own.
    const onOver = (event: DragEvent) => {
      if (!take(event) || !event.dataTransfer) return;
      event.dataTransfer.dropEffect = "copy";
      setOver(true);
    };
    const onDrop = (event: DragEvent) => {
      if (!take(event)) return;
      depth = 0;
      setOver(false);
      const files = [...(event.dataTransfer?.files ?? [])];
      const markdown = files.filter((file) => /\.(md|markdown)$/i.test(file.name));
      if (markdown.length > 0) post(FILES_DROPPED, markdown);
      const skipped = files.length - markdown.length;
      if (skipped === 0) return;
      setNotice(
        `Only Markdown files open here; ${skipped === 1 ? "1 file was" : `${skipped} files were`} skipped.`,
      );
      window.clearTimeout(noticeTimer);
      noticeTimer = window.setTimeout(() => setNotice(undefined), NOTICE_MS);
    };
    const listeners = [
      ["dragenter", onEnter],
      ["dragleave", onLeave],
      ["dragover", onOver],
      ["drop", onDrop],
    ] as const;
    for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
    return () => {
      for (const [type, listener] of listeners) window.removeEventListener(type, listener, true);
      window.clearTimeout(noticeTimer);
    };
  }, []);

  return (
    <>
      {over && (
        <div className="file-drop" aria-hidden="true">
          <p className="file-drop-label">Drop Markdown files to open them</p>
        </div>
      )}
      {notice && (
        <p className="file-drop-notice" role="status">
          {notice}
        </p>
      )}
    </>
  );
}
