/**
 * Mouse-first ways to act, beside the keys: a context menu (right-click, or a "…" button) and
 * dragging a conversation onto a pane, like Tern and every tabbed editor.
 */
import { PaneView } from "@vidar/protocol";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Keys } from "./keys.tsx";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  /** Shown as keycaps on the right, so the menu also teaches the shortcut. */
  combo?: string;
  /** A count worth a badge, as on the sidebar item it stands for. */
  badge?: number;
  danger?: boolean;
  run: () => void;
}

/** `null` draws a separator. */
export type MenuEntry = MenuItem | null;

type ShowMenu = (at: { x: number; y: number }, entries: MenuEntry[]) => void;

const MenuContext = createContext<ShowMenu | undefined>(undefined);

export function MenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] }>();
  const show = useCallback<ShowMenu>((at, entries) => setMenu({ ...at, entries }), []);
  return (
    <MenuContext.Provider value={show}>
      {children}
      {menu && <Menu {...menu} onClose={() => setMenu(undefined)} />}
    </MenuContext.Provider>
  );
}

/** Handlers that open a menu: on right-click, or below a button. */
export function useMenu() {
  const show = useContext(MenuContext);
  if (!show) throw new Error("useMenu outside <MenuProvider>");
  return {
    onContextMenu: (entries: MenuEntry[]) => (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      show({ x: event.clientX, y: event.clientY }, entries);
    },
    below: (event: React.MouseEvent<HTMLElement>, entries: MenuEntry[]) => {
      event.stopPropagation();
      const box = event.currentTarget.getBoundingClientRect();
      show({ x: box.left, y: box.bottom + 4 }, entries);
    },
    /** Opens a menu at a point read earlier, e.g. once a request about a dropped card has answered. */
    at: (point: { x: number; y: number }, entries: MenuEntry[]) => show(point, entries),
  };
}

function Menu({
  x,
  y,
  entries,
  onClose,
}: {
  x: number;
  y: number;
  entries: MenuEntry[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x, y });

  // Keep the menu on screen: flip it left or up when it would overflow.
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    setAt({
      x: x + box.width > window.innerWidth - 8 ? Math.max(8, x - box.width) : x,
      y: y + box.height > window.innerHeight - 8 ? Math.max(8, y - box.height) : y,
    });
    ref.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [x, y]);

  useEffect(() => {
    const away = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    window.addEventListener("keydown", keys);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("keydown", keys);
    };
  }, [onClose]);

  const step = (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <div ref={ref} className="menu" role="menu" style={{ left: at.x, top: at.y }} onKeyDown={step}>
      {entries.map((entry, index) =>
        entry ? (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: entries are a fixed list per opening.
            key={index}
            type="button"
            role="menuitem"
            className="menu-item"
            data-danger={entry.danger ? "true" : undefined}
            onClick={() => {
              onClose();
              entry.run();
            }}
          >
            <span className="menu-icon">{entry.icon}</span>
            <span className="menu-label">{entry.label}</span>
            {entry.badge ? <span className="nav-badge nav-badge-quiet">{entry.badge}</span> : null}
            {entry.combo && <Keys combo={entry.combo} />}
          </button>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: separators have nothing else to key on.
          <hr key={index} className="menu-separator" />
        ),
      )}
    </div>
  );
}

const VIEW_TYPE = "application/x-vidar-view";

/** Makes an element carry a view when dragged: a conversation from the list onto a pane or the tab bar. */
export function dragViewProps(view: PaneView) {
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      event.dataTransfer.setData(VIEW_TYPE, JSON.stringify(view));
      event.dataTransfer.effectAllowed = "copy";
    },
  };
}

/** True while something Vidar can open is dragged over (its data is readable only on drop). */
export const carriesView = (event: React.DragEvent): boolean => event.dataTransfer.types.includes(VIEW_TYPE);

export function droppedView(event: React.DragEvent): PaneView | undefined {
  try {
    const parsed = PaneView.safeParse(JSON.parse(event.dataTransfer.getData(VIEW_TYPE)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
