/**
 * Light on black glass: where the pointer is over a pane or the message box, its edge catches a soft light
 * that follows the pointer (`--light-x`, `--light-y` and `--light` on that sheet, drawn by `styles.css`). One
 * listener for the whole window, at most once a frame; the light fades when the pointer leaves the sheet.
 */
const SHEETS = ".pane, .chat-composer";

export function installGlassLight(root: Document = document): () => void {
  let lit: HTMLElement | undefined;
  let pending: PointerEvent | undefined;
  let frame = 0;

  const apply = () => {
    frame = 0;
    const event = pending;
    pending = undefined;
    if (!event) return;
    const sheet = event.target instanceof Element ? event.target.closest<HTMLElement>(SHEETS) : null;
    if (lit && lit !== sheet) lit.style.setProperty("--light", "0");
    lit = sheet ?? undefined;
    if (!sheet) return;
    const box = sheet.getBoundingClientRect();
    sheet.style.setProperty("--light-x", `${event.clientX - box.left}px`);
    sheet.style.setProperty("--light-y", `${event.clientY - box.top}px`);
    sheet.style.setProperty("--light", "1");
  };

  const move = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    pending = event;
    frame ||= requestAnimationFrame(apply);
  };
  const leave = () => {
    lit?.style.setProperty("--light", "0");
    lit = undefined;
  };

  root.addEventListener("pointermove", move, { passive: true });
  root.documentElement.addEventListener("pointerleave", leave);
  return () => {
    root.removeEventListener("pointermove", move);
    root.documentElement.removeEventListener("pointerleave", leave);
    cancelAnimationFrame(frame);
  };
}
