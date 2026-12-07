/**
 * A button that opens a small panel beside it, above when there is more room there (a composer at the
 * bottom of a pane). The panel is rendered into `<body>`, so a pane's clipping never cuts it off; a click
 * outside or Escape closes it. Picker lists opened from inside the panel count as inside.
 */
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const GAP = 8;
const EDGE = 8;

interface Placement {
  left: number;
  top?: number;
  bottom?: number;
}

export function Popover({
  label,
  title,
  className,
  panelClassName,
  width = 300,
  trigger,
  children,
}: {
  /** Names the button and the panel for screen readers. */
  label: string;
  /** The button's tooltip. */
  title?: string;
  className?: string;
  panelClassName?: string;
  width?: number;
  /** What the button shows. */
  trigger: ReactNode;
  /** The panel; as a function it gets `close`, for a choice in it that is done once made. */
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<Placement>();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const rect = button.current.getBoundingClientRect();
    const left = Math.max(EDGE, Math.min(rect.left, window.innerWidth - width - EDGE));
    const above = rect.top > window.innerHeight - rect.bottom;
    setAt(above ? { left, bottom: window.innerHeight - rect.top + GAP } : { left, top: rect.bottom + GAP });
  }, [open, width]);

  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      const target = event.target as Element;
      if (panel.current?.contains(target) || button.current?.contains(target)) return;
      // A picker opened from the panel floats in <body> too: choosing in it keeps the panel open.
      if (target.closest?.(".picker")) return;
      setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector(".picker")) return;
      setOpen(false);
      button.current?.focus();
    };
    const resize = () => setOpen(false);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key);
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("resize", resize);
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={open ? undefined : title}
        onClick={() => setOpen((was) => !was)}
      >
        {trigger}
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            role="dialog"
            aria-label={label}
            className={["popover", panelClassName].filter(Boolean).join(" ")}
            style={at ? { ...at, width } : { visibility: "hidden" }}
          >
            {typeof children === "function" ? children(() => setOpen(false)) : children}
          </div>,
          document.body,
        )}
    </>
  );
}
