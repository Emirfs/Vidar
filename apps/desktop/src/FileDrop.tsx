/**
 * Files dragged in from Explorer. The page only gets them as `File`s, without their paths, so it hands
 * them to the desktop shell through WebView2 (`chrome.webview.postMessageWithAdditionalObjects`); the shell
 * reads the paths and sends them back (`files-dropped`). What each becomes depends on its kind and where it
 * landed (`planDrop`): CAD files are brought in as designs, files dropped on a conversation go into its
 * message box as paths the agent reads, Markdown dropped elsewhere opens as a document. A Claude export
 * (ADR 0025) dropped anywhere but a conversation opens the Import page with the file itself, so that works
 * in a browser too, where it is the only drop taken. Only file drags are taken here, in the capture phase:
 * the page's own drags (board cards, conversations onto panes and the tab bar) never carry files and pass
 * untouched.
 */
import { useEffect, useRef, useState } from "react";
import { type ComposerTarget, composerIn } from "./Composer.tsx";
import { offerClaudeExport } from "./claudeImport.ts";
import { onDroppedFiles } from "./desktop.ts";
import { EXPORT_DRAG_TYPES, isClaudeExport, pathsText, planDrop } from "./dropRoute.ts";
import { plural, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";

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
 * listener drops any other message before Vidar's sees it; Tauri logs one JSON error for it.
 */
const FILES_DROPPED = "vidar:files-dropped";

/** How long a note about the drop stays up. */
const NOTICE_MS = 5000;

/** What the overlay says, by what lies under the pointer. */
type Over = "conversation" | "elsewhere";

export function FileDrop({ onOpenDocs }: { onOpenDocs: (paths: readonly string[]) => void }) {
  const { request } = useStore();
  const { open, view } = useNav();
  const [over, setOver] = useState<Over>();
  const [notice, setNotice] = useState<string>();
  /** The message box under the last drop; the paths come back from the shell a moment later. */
  const target = useRef<ComposerTarget | undefined>(undefined);
  const latest = useRef({ request, open, view, onOpenDocs });
  latest.current = { request, open, view, onOpenDocs };

  useEffect(() => {
    let noticeTimer: number | undefined;
    const say = (text: string) => {
      setNotice(text);
      window.clearTimeout(noticeTimer);
      noticeTimer = window.setTimeout(() => setNotice(undefined), NOTICE_MS);
    };
    const stop = onDroppedFiles((paths) => {
      const { request, open, view, onOpenDocs } = latest.current;
      const box = target.current;
      target.current = undefined;
      const plan = planDrop(paths, box !== undefined);
      if (box && plan.message.length > 0) box.insert(pathsText(plan.message), false);
      if (plan.docs.length > 0) onOpenDocs(plan.docs);
      const where = view.page === "designs" ? "here" : "right";
      let failed = 0;
      void Promise.all(
        plan.designs.map((path) =>
          request({ type: "design_import", path }).then((ack) => {
            if (ack.ok && ack.createdId) return ack.createdId;
            failed += 1;
            return undefined;
          }),
        ),
      ).then((ids) => {
        const last = ids.filter(Boolean).at(-1);
        if (last) open({ page: "design", designId: last }, where);
        const brought = plan.designs.length - failed;
        const notes = [
          brought > 0
            ? plural(brought, "{count} file brought in as a design.", "{count} files brought in as designs.")
            : "",
          failed > 0
            ? plural(
                failed,
                "{count} file could not be brought in.",
                "{count} files could not be brought in.",
              )
            : "",
          plan.skipped.length > 0
            ? plural(
                plan.skipped.length,
                "{count} file was skipped: drop it on a conversation to give it to the agent.",
                "{count} files were skipped: drop them on a conversation to give them to the agent.",
              )
            : "",
        ].filter(Boolean);
        if (notes.length > 0) say(notes.join(" "));
      });
    });

    const webview = window.chrome?.webview;
    const post = webview?.postMessageWithAdditionalObjects?.bind(webview);
    // Enter and leave fire for every element the drag crosses; the window is left when they balance.
    let depth = 0;
    const take = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return false;
      // Without the shell (a browser) only a Claude export is taken; other drops keep the browser's way.
      if (!post && ![...event.dataTransfer.items].some((item) => EXPORT_DRAG_TYPES.includes(item.type)))
        return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    };
    // Without the shell no path reaches a message box: a drop is only ever an import there.
    const place = (event: DragEvent): Over =>
      post && event.target instanceof Element && composerIn(event.target) ? "conversation" : "elsewhere";
    const onEnter = (event: DragEvent) => {
      if (!take(event)) return;
      depth += 1;
      setOver(place(event));
    };
    const onLeave = (event: DragEvent) => {
      if (!take(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(undefined);
    };
    // Also shows the overlay: a drag that entered before this listener existed sends no enter of its own.
    const onOver = (event: DragEvent) => {
      if (!take(event) || !event.dataTransfer) return;
      event.dataTransfer.dropEffect = "copy";
      setOver(place(event));
    };
    const onDrop = (event: DragEvent) => {
      if (!take(event)) return;
      depth = 0;
      setOver(undefined);
      target.current = place(event) === "conversation" ? composerIn(event.target as Element) : undefined;
      const files = [...(event.dataTransfer?.files ?? [])];
      // On a conversation a zip is a file for the agent; anywhere else a Claude export is imported.
      const exports = target.current ? [] : files.filter((file) => isClaudeExport(file.name));
      const [first] = exports;
      if (first) {
        offerClaudeExport(first);
        latest.current.open({ page: "import" }, "right");
      }
      const rest = files.filter((file) => !exports.includes(file));
      if (post && rest.length > 0) post(FILES_DROPPED, rest);
    };
    const listeners = [
      ["dragenter", onEnter],
      ["dragleave", onLeave],
      ["dragover", onOver],
      ["drop", onDrop],
    ] as const;
    for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
    return () => {
      stop();
      for (const [type, listener] of listeners) window.removeEventListener(type, listener, true);
      window.clearTimeout(noticeTimer);
    };
  }, []);

  return (
    <>
      {over && (
        <div className="file-drop" aria-hidden="true">
          <p className="file-drop-label">
            {over === "conversation"
              ? t("Drop to give the files to the agent; CAD files become designs")
              : window.chrome?.webview?.postMessageWithAdditionalObjects
                ? t(
                    "Drop CAD files to bring them in as designs, Markdown to open it, a Claude export to import it",
                  )
                : t("Drop your Claude export to import it")}
          </p>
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
