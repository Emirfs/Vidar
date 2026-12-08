/**
 * The UI preview pane (ADR 0026). A web interface being worked on (a dev server, any address) shown beside
 * a conversation, through the service's preview proxy, which adds the bridge to its pages
 * (`apps/service/src/ui-bridge.ts`). The owner uses the page in the pane as in a browser; Pick chooses an
 * element and a note pins what should change there; Send to the agent sends the open pins to the
 * conversation. The conversation's agent uses the same page through the pane (`ui_call`), and the owner
 * watches its cursor move from element to element (phase 2).
 *
 * The pane's place, address and width are kept per conversation in this browser; UI pins are the service's.
 * The page runs in its own origin (the proxy's), so it cannot reach the app; pane and bridge talk only with
 * `postMessage`.
 */
import type {
  DevScripts,
  DevServerView,
  LivePage,
  PaneView,
  RunEvent,
  UiCall,
  UiElement,
  UiFlow,
  UiFlowStep,
  UiPin,
} from "@vidar/protocol";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { previewPage, serviceHttp } from "./Artifacts.tsx";
import { rememberedApprovals } from "./Composer.tsx";
import { captureBox } from "./desktop.ts";
import { msg, percent, plural, t } from "./i18n.tsx";
import {
  BackIcon,
  CheckIcon,
  CloseIcon,
  ExternalIcon,
  ForwardIcon,
  PickIcon,
  PreviewIcon,
  ReloadIcon,
} from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { FlowList, RecordingBar, useUiFlows } from "./PreviewFlows.tsx";
import {
  artifactAddress,
  artifactOf,
  elementName,
  fitDevice,
  hexOf,
  normalizeAddress,
  type PickedElement,
  type PreviewDevice,
  type PreviewWidth,
  pageOf,
  previewDevice,
  toProxy,
  toUpstream,
  tweaksOf,
  withStep,
} from "./previewPins.ts";
import { servedRemotely } from "./pwa.ts";
import { useStore } from "./store.tsx";

// --- Kept per conversation, in this device's localStorage ------------------------------------------------

interface PreviewSide {
  open: boolean;
  /** The last address shown (the upstream's, not the proxy's). */
  url?: string;
  /** The pane's share of the conversation's width, 0.25 to 0.85. */
  ratio: number;
  /** Enlarged: the pane takes all but a narrow column for the conversation. */
  wide: boolean;
  width: PreviewWidth;
}

const KEY = "vidar.preview.";
// Desktop by default: the page lays out as in the app's own window, not at the pane's narrower width.
const DEFAULT: PreviewSide = { open: false, ratio: 0.6, wide: false, width: "desktop" };
const MIN_RATIO = 0.25;
const MAX_RATIO = 0.85;
const clamp = (ratio: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));

const listeners = new Set<() => void>();
const cache = new Map<string, { raw: string | null; side: PreviewSide }>();

function read(conversation: string): PreviewSide {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY + conversation);
  } catch {
    // Storage blocked: the pane still works for this visit.
  }
  const cached = cache.get(conversation);
  if (cached && cached.raw === raw) return cached.side;
  let side = DEFAULT;
  try {
    const saved = JSON.parse(raw ?? "null") as Partial<PreviewSide> | null;
    if (saved)
      side = {
        open: saved.open === true,
        ...(typeof saved.url === "string" ? { url: saved.url } : {}),
        ratio: clamp(typeof saved.ratio === "number" ? saved.ratio : DEFAULT.ratio),
        wide: saved.wide === true,
        width:
          saved.width === "tablet" || saved.width === "phone" || saved.width === "desktop"
            ? saved.width
            : "full",
      };
  } catch {
    side = DEFAULT;
  }
  cache.set(conversation, { raw, side });
  return side;
}

function write(conversation: string, side: PreviewSide): void {
  const raw = JSON.stringify(side);
  try {
    localStorage.setItem(KEY + conversation, raw);
    cache.set(conversation, { raw, side });
  } catch {
    // Not remembered after a reload; kept for now.
    cache.set(conversation, { raw: null, side });
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another window of the app on this device changed it.
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith(KEY)) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

type Change = Partial<PreviewSide> | ((side: PreviewSide) => Partial<PreviewSide>);

function usePreviewSide(conversation: string): [PreviewSide, (change: Change) => void] {
  const side = useSyncExternalStore(subscribe, () => read(conversation));
  const change = useCallback(
    (next: Change) => {
      const current = read(conversation);
      write(conversation, { ...current, ...(typeof next === "function" ? next(current) : next) });
    },
    [conversation],
  );
  return [side, change];
}

/** Panes open now, by conversation: `openInPreview` sends them the address to go to. */
const navigators = new Map<string, (url: string) => void>();

/** Opens `url` in the conversation's preview pane, opening the pane first when it is hidden. */
export function openInPreview(conversation: string, url: string): void {
  write(conversation, { ...read(conversation), open: true, url });
  navigators.get(conversation)?.(url);
}

/** Shows an artifact's page in the conversation's preview pane, where its parts can be pinned. */
export async function showArtifactInPreview(
  request: (body: {
    type: "artifact_preview";
    html: string;
  }) => Promise<{ ok: boolean; createdId?: string; error?: string }>,
  conversation: string,
  artifact: Extract<RunEvent, { kind: "artifact" }>,
): Promise<string | undefined> {
  const ack = await request({ type: "artifact_preview", html: previewPage(artifact) });
  if (!ack.ok || !ack.createdId) return ack.error ?? "The preview could not be prepared.";
  openInPreview(conversation, artifactAddress(serviceHttp(), ack.createdId, artifact.artifactId));
  return undefined;
}

/** The conversation a pane shows, as the preview's key; other pages have no preview. */
function conversationOf(view: PaneView): string | undefined {
  if (view.page === "chat") return `chat:${view.chatId}`;
  if (view.page === "run") return `run:${view.runId}`;
  return undefined;
}

/** The pane header's switch for a chat's or run's preview pane. The computer owner's, on this computer. */
export function PreviewButton({ view }: { view: PaneView }) {
  const { workspace } = useStore();
  const conversation = conversationOf(view);
  const [side, change] = usePreviewSide(conversation ?? "");
  if (conversation === undefined || workspace?.team.me.role !== "owner") return null;
  return (
    <IconButton
      label={side.open ? t("Hide the UI preview") : t("Show a UI preview beside the conversation")}
      pressed={side.open}
      onClick={() => change({ open: !side.open })}
    >
      <PreviewIcon />
    </IconButton>
  );
}

// --- Beside the conversation ---------------------------------------------------------------------------------

type PreviewEvent = Extract<RunEvent, { kind: "preview" }>;

/**
 * A conversation with its preview pane beside the thread, the page leading (about three fifths of the
 * width). The divider resizes it, Enlarge leaves the conversation a narrow column, Hide (or the header's
 * preview button) folds it away. The agent opening a page (a `preview` event) opens the pane by itself;
 * events already there when the conversation loaded keep whatever the user chose.
 */
export function ChatPreview({
  conversation,
  events,
  loaded,
  children,
}: {
  /** `chat:<id>` or `run:<id>`. */
  conversation: string;
  events: readonly RunEvent[];
  loaded: boolean;
  children: ReactNode;
}) {
  const [side, change] = usePreviewSide(conversation);
  const split = useRef<HTMLDivElement>(null);
  const previews = events.filter((event): event is PreviewEvent => event.kind === "preview");
  const latest = previews.at(-1);
  const seen = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!loaded) return;
    if (seen.current === undefined) {
      seen.current = previews.length;
      return;
    }
    if (previews.length > seen.current && latest) change({ open: true, url: latest.url });
    seen.current = previews.length;
  }, [previews.length, latest, loaded, change]);

  // The artifact on show got a new version (the agent handled its pins): the pane shows the new one.
  const { request } = useStore();
  const shownArtifact = artifactOf(side.url);
  const versions = events.filter(
    (event): event is Extract<RunEvent, { kind: "artifact" }> =>
      event.kind === "artifact" && event.artifactId === shownArtifact,
  );
  const newest = versions.at(-1);
  const seenVersions = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!loaded || !shownArtifact) return;
    if (seenVersions.current === undefined) {
      seenVersions.current = versions.length;
      return;
    }
    if (versions.length > seenVersions.current && newest)
      void showArtifactInPreview(request, conversation, newest);
    seenVersions.current = versions.length;
  }, [versions.length, newest, loaded, shownArtifact, request, conversation]);

  const drag = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = split.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    // No text gets selected on the way, and the page's frame does not take the moves.
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    split.current?.setAttribute("data-dragging", "true");
    const move = (moved: PointerEvent) =>
      change({ ratio: clamp((box.right - moved.clientX) / box.width), wide: false });
    const up = () => {
      split.current?.removeAttribute("data-dragging");
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  return (
    <div
      ref={split}
      className="preview-split"
      data-open={side.open}
      data-wide={side.wide}
      style={{ "--preview-ratio": String(side.ratio) } as React.CSSProperties}
    >
      <div className="preview-chat">{children}</div>
      {side.open && (
        <>
          {/* biome-ignore lint/a11y/useSemanticElements: the ARIA splitter pattern; an <hr> cannot take focus or be dragged. */}
          <div
            className="preview-divider"
            role="separator"
            tabIndex={0}
            aria-label={t("Resize the UI preview")}
            aria-orientation="vertical"
            aria-valuemin={MIN_RATIO * 100}
            aria-valuemax={MAX_RATIO * 100}
            aria-valuenow={Math.round(side.ratio * 100)}
            onPointerDown={drag}
            onDoubleClick={() => change({ ratio: DEFAULT.ratio, wide: false })}
            onKeyDown={(event) => {
              const step = event.key === "ArrowLeft" ? 0.05 : event.key === "ArrowRight" ? -0.05 : 0;
              if (step === 0) return;
              event.preventDefault();
              change({ ratio: clamp(side.ratio + step), wide: false });
            }}
          />
          <section className="preview-area" aria-label={t("UI preview")}>
            <PreviewKind
              conversation={conversation}
              extra={
                <>
                  <button
                    type="button"
                    className="button button-secondary"
                    aria-pressed={side.wide}
                    title={
                      side.wide
                        ? t("Give the conversation its width back")
                        : t("Make the preview as large as it gets")
                    }
                    onClick={() => change({ wide: !side.wide })}
                  >
                    {side.wide ? t("Shrink") : t("Enlarge")}
                  </button>
                  <IconButton label={t("Hide the UI preview")} onClick={() => change({ open: false })}>
                    <CloseIcon />
                  </IconButton>
                </>
              }
            />
          </section>
        </>
      )}
    </div>
  );
}

// --- The pane ------------------------------------------------------------------------------------------------

/**
 * The page framed through the preview proxy where it can be (this computer's app), else the live view of the
 * service's headless browser: the proxy listens on this computer only, so a phone sees pictures of the page.
 */
function PreviewKind(props: { conversation: string; extra: ReactNode }) {
  return servedRemotely || LIVE_IN_DEV ? <LivePane {...props} /> : <PreviewPane {...props} />;
}

/** `?live-preview` in the dev web app shows the phone's live view on this computer, to work on it. */
const LIVE_IN_DEV = import.meta.env.DEV && new URLSearchParams(window.location.search).has("live-preview");

interface Loaded {
  /** The address in the frame, on the proxy. */
  src: string;
  proxyOrigin: string;
  upstreamOrigin: string;
  /**
   * An artifact's page, served by the service itself and sandboxed: its bridge speaks from an opaque
   * origin ("null"), so the pane knows it by its window alone and writes to it with "*".
   */
  sandboxed: boolean;
}

/** Where the page is, as the bridge last said (the upstream's address). */
interface PageAt {
  url: string;
  title: string;
  /** The document's id: a new one for every page load, the same for in-page navigation. */
  doc: string;
}

interface BridgeEvent {
  vidarUi: 1;
  event?: "location" | "leaving" | "picked" | "pickEnd" | "pin" | "pinMissing" | "recorded";
  step?: UiFlowStep;
  reply?: string;
  ok?: boolean;
  result?: unknown;
  error?: string;
  url?: string;
  title?: string;
  doc?: string;
  element?: PickedElement;
  id?: string;
  ids?: string[];
}

interface PendingStep {
  call: UiCall;
  doc: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** Steps that only read: sent again to a page that loaded anew while they waited. */
const REPEATABLE = new Set<UiCall["op"]>(["snapshot", "read", "console", "wait"]);
/** How long navigation waits for the page to say where it is. */
const LOAD_WAIT_MS = 20_000;

const WIDTHS: { value: PreviewWidth; label: string }[] = [
  { value: "full", label: msg("Full width") },
  { value: "desktop", label: msg("Desktop") },
  { value: "tablet", label: msg("Tablet") },
  { value: "phone", label: msg("Phone") },
];

const STEP_LABELS: Partial<Record<UiCall["op"], string>> = {
  open: msg("Opening the page"),
  navigate: msg("Going to another page"),
  back: msg("Going back"),
  forward: msg("Going forward"),
  reload: msg("Reloading"),
  snapshot: msg("Reading the page"),
  read: msg("Reading the page"),
  console: msg("Reading the console"),
  wait: msg("Waiting for the page"),
  screenshot: msg("Taking a picture of the page"),
  layout: msg("Measuring the layout"),
  viewport: msg("Changing the page's width"),
};

const WORKING = msg("Working in the page");

/** Only one pane per conversation in a window answers the agent: the one opened last. */
const answering = new Map<string, symbol>();

/** The conversation's UI pins, kept current by `ui_pins` frames. */
function useUiPins(conversation: string): UiPin[] {
  const { request, onUi, connection } = useStore();
  const [pins, setPins] = useState<UiPin[]>([]);
  const connected = connection.state === "connected";
  useEffect(() => {
    if (!connected) return;
    let live = true;
    void request({ type: "ui_pin_list", conversation }).then((ack) => {
      if (live && ack.ok && ack.uiPins) setPins(ack.uiPins);
    });
    const off = onUi((message) => {
      if (message.type === "ui_pins" && message.conversation === conversation) setPins(message.pins);
    });
    return () => {
      live = false;
      off();
    };
  }, [conversation, connected, request, onUi]);
  return pins;
}

function PreviewPane({ conversation, extra }: { conversation: string; extra: ReactNode }) {
  const { request, onUi, connection, workspace } = useStore();
  const connected = connection.state === "connected";
  const [side, change] = usePreviewSide(conversation);
  const pins = useUiPins(conversation);
  const frame = useRef<HTMLIFrameElement>(null);
  const addressInput = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<Loaded>();
  const [address, setAddress] = useState(side.url ?? "");
  const [current, setCurrent] = useState<PageAt>();
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<PickedElement>();
  const [note, setNote] = useState("");
  const [listOpen, setListOpen] = useState(false);
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string>();
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [sending, setSending] = useState(false);
  /** What the agent is doing in the page now, for the person watching. */
  const [agentStep, setAgentStep] = useState<{ label: string; busy: boolean; flow?: boolean }>();
  /** The draft pin's element as it looked when picked (the desktop app's own picture of it). */
  const [before, setBefore] = useState<string>();
  /** What the owner tried on the draft pin's element (Tweak): property → value. */
  const [tried, setTried] = useState<Record<string, string>>({});
  /** The conversation's folder and its package.json scripts, for starting its dev server here. */
  const [dev, setDev] = useState<DevScripts>();
  const [logsOpen, setLogsOpen] = useState(false);
  const flows = useUiFlows(conversation);
  const [flowsOpen, setFlowsOpen] = useState(false);
  /** The flow being recorded: where it started and the steps so far. */
  const [recording, setRecording] = useState<{ start: string; steps: UiFlowStep[] }>();
  /** The flow being played (its id). */
  const [playing, setPlaying] = useState<string>();
  /** The page's width while the agent tries one (ui_responsive); the owner's choice otherwise. */
  const [forced, setForced] = useState<number>();
  /** The stage's size: a page wider than it is shown scaled down to fit. */
  const stageRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<{ width: number; height: number }>();
  /** The dev server started from this pane: its page opens by itself once it says its address. */
  const openWhenReady = useRef<string | undefined>(undefined);

  // The agent's calls run outside React's render: they read the latest values from refs.
  const loadedRef = useRef<Loaded | undefined>(undefined);
  const pageRef = useRef<PageAt | undefined>(undefined);
  const leaving = useRef(false);
  const waiters = useRef(new Set<(page: PageAt) => void>());
  const steps = useRef(new Map<string, PendingStep>());
  loadedRef.current = loaded;

  /** How much the frame is scaled down to fit the stage (1: not at all). */
  const scaleRef = useRef(1);

  const postTo = useCallback((message: Record<string, unknown>) => {
    const target = loadedRef.current;
    if (!target) return;
    frame.current?.contentWindow?.postMessage(
      { vidarUi: 1, ...message },
      target.sandboxed ? "*" : target.proxyOrigin,
    );
  }, []);

  /**
   * A picture of a box of the page (in the frame's coordinates) with a little around it, as the desktop app
   * sees it; undefined outside the desktop app.
   */
  const pictureOf = useCallback(
    async (box: { x: number; y: number; width: number; height: number }, maxWidth = 480) => {
      const outer = frame.current?.getBoundingClientRect();
      const stage = frame.current?.parentElement?.getBoundingClientRect();
      if (!outer || !stage) return undefined;
      const margin = 12;
      // A page shown scaled down to fit: its own pixels are smaller on the screen.
      const k = scaleRef.current;
      const left = Math.max(stage.left, outer.left + box.x * k - margin);
      const top = Math.max(stage.top, outer.top + box.y * k - margin);
      const right = Math.min(stage.right, outer.left + (box.x + box.width) * k + margin);
      const bottom = Math.min(stage.bottom, outer.top + (box.y + box.height) * k + margin);
      if (right - left < 2 || bottom - top < 2) return undefined;
      return captureBox({ left, top, width: right - left, height: bottom - top }, maxWidth, "image/jpeg");
    },
    [],
  );

  /** Shows an address in the frame through its origin's proxy. Resolves once the frame's address is set. */
  const show = useCallback(
    async (url: string): Promise<void> => {
      const ack = await request({ type: "preview_open", url });
      if (!ack.ok || !ack.createdId) throw new Error(ack.error ?? t("The page could not be opened."));
      const src = ack.createdId;
      const next = {
        src,
        proxyOrigin: new URL(src).origin,
        upstreamOrigin: new URL(url).origin,
        sandboxed: artifactOf(src) !== undefined,
      };
      if (loadedRef.current?.src !== src) {
        pageRef.current = undefined;
        leaving.current = true;
      }
      loadedRef.current = next;
      setLoaded(next);
      setAddress(url);
      change({ url });
    },
    [request, change],
  );

  const open = useCallback(
    async (typed: string) => {
      const url = normalizeAddress(typed);
      if (!url) {
        setError(t("Type an http or https address, such as localhost:5173."));
        return;
      }
      setError(undefined);
      setPicking(false);
      setDraft(undefined);
      try {
        await show(url);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    },
    [show],
  );

  // Other parts of the app (an artifact's Pin button) send the pane where to go.
  useEffect(() => {
    const go = (url: string) => void open(url);
    navigators.set(conversation, go);
    return () => {
      if (navigators.get(conversation) === go) navigators.delete(conversation);
    };
  }, [conversation, open]);

  // The page shown last comes back when the conversation is opened again.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !side.url) return;
    restored.current = true;
    void open(side.url);
  }, [side.url, open]);

  useEffect(() => {
    if (!connected) return;
    let live = true;
    void request({ type: "dev_server_scripts", conversation }).then((ack) => {
      if (live && ack.ok && ack.devScripts) setDev(ack.devScripts);
    });
    return () => {
      live = false;
    };
  }, [conversation, connected, request]);

  // The folder's dev server: the one running, else the one that ran last.
  const servers = (workspace?.devServers ?? []).filter((server) => server.folder === dev?.folder);
  const server = servers.findLast((s) => s.status === "starting" || s.status === "running") ?? servers.at(-1);

  useEffect(() => {
    if (!server?.url || openWhenReady.current !== server.id) return;
    openWhenReady.current = undefined;
    void open(server.url);
  }, [server?.id, server?.url, open]);

  const startDev = async (script: string) => {
    setError(undefined);
    const ack = await request({ type: "dev_server_start", conversation, script });
    if (!ack.ok || !ack.createdId) {
      setError(ack.error ?? t("The dev server could not be started."));
      return;
    }
    openWhenReady.current = ack.createdId;
  };

  const page = current ? pageOf(current.url) : undefined;
  const openPins = useMemo(() => pins.filter((pin) => pin.status === "open"), [pins]);
  const drawn = useMemo(
    () => pins.filter((pin) => pin.status !== "resolved" && pin.page === page),
    [pins, page],
  );

  // The bridge draws this page's open and sent pins; it is told again after every load.
  const pinsMessage = useMemo(
    () =>
      drawn.map((pin) => ({
        id: pin.id,
        n: pin.n,
        selector: pin.element.selector,
        note: pin.note,
        status: pin.status,
      })),
    [drawn],
  );
  const pinsRef = useRef(pinsMessage);
  pinsRef.current = pinsMessage;
  const pickingRef = useRef(picking);
  pickingRef.current = picking;
  const recordingRef = useRef(recording !== undefined);
  recordingRef.current = recording !== undefined;
  useEffect(() => postTo({ op: "pins", pins: pinsMessage }), [postTo, pinsMessage]);
  useEffect(() => postTo({ op: "pick", on: picking }), [postTo, picking]);
  const isRecording = recording !== undefined;
  useEffect(() => postTo({ op: "record", on: isRecording }), [postTo, isRecording]);

  // The stage's size, for a page wider than it (Desktop, or a width the agent tries).
  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setStage({ width: element.clientWidth, height: element.clientHeight }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  /** Resolves with the next place the page reports, or undefined after `ms`. */
  const nextPage = useCallback(
    (ms: number) =>
      new Promise<PageAt | undefined>((resolve) => {
        const waiter = (at: PageAt) => {
          window.clearTimeout(timer);
          waiters.current.delete(waiter);
          resolve(at);
        };
        const timer = window.setTimeout(() => {
          waiters.current.delete(waiter);
          resolve(undefined);
        }, ms);
        waiters.current.add(waiter);
      }),
    [],
  );

  // What the bridge says: where the page is, picks, pins, and answers to the agent's steps.
  useEffect(() => {
    if (!loaded) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.origin !== loaded.proxyOrigin && !(loaded.sandboxed && event.origin === "null")) return;
      const data = event.data as BridgeEvent | undefined;
      if (data?.vidarUi !== 1) return;
      if (data.reply !== undefined) {
        const step = steps.current.get(data.reply);
        if (!step) return;
        steps.current.delete(data.reply);
        // The agent is told the upstream's address, not the proxy's.
        const result = data.result as { url?: unknown } | undefined;
        if (data.ok)
          step.resolve(
            result && typeof result.url === "string"
              ? { ...result, url: toUpstream(result.url, loaded.proxyOrigin, loaded.upstreamOrigin) }
              : data.result,
          );
        else step.reject(new Error(data.error ?? t("The page refused the step.")));
        return;
      }
      switch (data.event) {
        case "location": {
          if (!data.url) return;
          const at: PageAt = {
            url: toUpstream(data.url, loaded.proxyOrigin, loaded.upstreamOrigin),
            title: data.title ?? "",
            doc: data.doc ?? "",
          };
          const fresh = pageRef.current?.doc !== at.doc;
          pageRef.current = at;
          leaving.current = false;
          setCurrent(at);
          if (document.activeElement !== addressInput.current) setAddress(at.url);
          change({ url: at.url });
          if (fresh) {
            setMissing(new Set());
            // A new document: it needs the pins and Pick again, and the steps left waiting on the old one.
            postTo({ op: "pins", pins: pinsRef.current });
            postTo({ op: "pick", on: pickingRef.current });
            postTo({ op: "record", on: recordingRef.current });
            for (const [id, step] of steps.current) {
              if (step.doc === at.doc) continue;
              if (REPEATABLE.has(step.call.op)) {
                step.doc = at.doc;
                postTo({ op: "agent", id, call: step.call });
              } else {
                steps.current.delete(id);
                step.resolve({ note: "The page loaded anew during this step." });
              }
            }
          }
          for (const waiter of [...waiters.current]) waiter(at);
          return;
        }
        case "leaving":
          leaving.current = true;
          return;
        case "picked":
          setPicking(false);
          if (data.element) {
            const picked = data.element;
            setDraft(picked);
            setNote("");
            setTried({});
            setBefore(undefined);
            // Once the pick's outline is gone: the element as it is now, before anything is tried on it.
            window.setTimeout(() => {
              void pictureOf(picked.rect).then((image) => image && setBefore(image));
            }, 150);
          }
          return;
        case "pickEnd":
          setPicking(false);
          return;
        case "pin":
          if (data.id) {
            setSelected(data.id);
            setListOpen(true);
          }
          return;
        case "pinMissing":
          setMissing(new Set(data.ids ?? []));
          return;
        case "recorded": {
          const recorded = data.step;
          if (recorded) setRecording((now) => (now ? { ...now, steps: withStep(now.steps, recorded) } : now));
          return;
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [loaded, postTo, change, pictureOf]);

  /** One of the agent's steps inside the page, run by the bridge. */
  const step = useCallback(
    async (call: UiCall): Promise<unknown> => {
      if (leaving.current || !pageRef.current) await nextPage(LOAD_WAIT_MS);
      const at = pageRef.current;
      if (!loadedRef.current || !at) throw new Error("No page is open in the preview yet; use ui_open.");
      return new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        steps.current.set(id, { call, doc: at.doc, resolve, reject });
        postTo({ op: "agent", id, call });
      });
    },
    [nextPage, postTo],
  );

  /** Does `action`, then answers with where the page ended up. */
  const go = useCallback(
    async (action: () => void | Promise<void>, ms = LOAD_WAIT_MS) => {
      const arrived = nextPage(ms);
      await action();
      const at = await arrived;
      if (at) return { url: at.url, title: at.title };
      const now = pageRef.current;
      return {
        ...(now ? { url: now.url, title: now.title } : {}),
        note: "The page did not say where it is in time; it may still be loading.",
      };
    },
    [nextPage],
  );

  /** One call of the agent's: the pane moves between pages itself; the rest happen inside the page. */
  const handle = useCallback(
    async (call: UiCall): Promise<unknown> => {
      const target = loadedRef.current;
      switch (call.op) {
        case "open": {
          const url = normalizeAddress(call.url ?? "");
          if (!url) throw new Error("Not an http or https address.");
          const now = pageRef.current;
          if (now && !leaving.current && now.url === url) return { url: now.url, title: now.title };
          if (target && now && new URL(url).origin === target.upstreamOrigin)
            return go(() =>
              postTo({ op: "navigate", url: toProxy(url, target.proxyOrigin, target.upstreamOrigin) }),
            );
          return go(() => show(url));
        }
        case "navigate": {
          const url = call.url ?? "";
          if (!target || !pageRef.current) {
            const absolute = normalizeAddress(url);
            if (!absolute) throw new Error("No page is open yet: give a whole address.");
            return go(() => show(absolute));
          }
          if (/^https?:\/\//i.test(url) && new URL(url).origin !== target.upstreamOrigin)
            return go(() => show(url));
          return go(() =>
            postTo({ op: "navigate", url: toProxy(url, target.proxyOrigin, target.upstreamOrigin) }),
          );
        }
        case "screenshot": {
          if (call.selector) {
            const where = (await step({ op: "box", selector: call.selector })) as {
              x: number;
              y: number;
              width: number;
              height: number;
            };
            const image = await pictureOf(where, call.maxWidth ?? 480);
            const now = pageRef.current;
            if (!image || !now) return { fallback: true, url: now?.url ?? "" };
            return { url: now.url, title: now.title, image };
          }
          const at = pageRef.current;
          const box = frame.current?.getBoundingClientRect();
          const stage = frame.current?.parentElement?.getBoundingClientRect();
          if (!target || !at || !box || !stage)
            throw new Error("No page is open in the preview yet; use ui_open.");
          // The part of the page the user sees: a phone-width frame may be wider than the stage.
          const left = Math.max(box.left, stage.left);
          const top = Math.max(box.top, stage.top);
          const seen = {
            left,
            top,
            width: Math.min(box.right, stage.right) - left,
            height: Math.min(box.bottom, stage.bottom) - top,
          };
          // Let the cursor's last glide and any repaint settle first.
          await new Promise((resolve) => window.setTimeout(resolve, 120));
          const image = await captureBox(seen, call.maxWidth ?? 1280);
          if (image) return { url: at.url, title: at.title, image };
          // Not the desktop app: the service pictures the same address at the same size.
          return {
            fallback: true,
            url: at.url,
            width: Math.round(box.width),
            height: Math.round(box.height),
          };
        }
        case "viewport": {
          if (!target || !pageRef.current)
            throw new Error("No page is open in the preview yet; use ui_open.");
          setForced(call.width);
          // Two frames for the frame's new width, then a moment for the page to lay itself out again.
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          await new Promise((resolve) => window.setTimeout(resolve, 300));
          const now = pageRef.current;
          return { url: now?.url ?? "", title: now?.title ?? "", width: call.width ?? null };
        }
        case "back":
        case "forward":
        case "reload":
          if (!target || !pageRef.current)
            throw new Error("No page is open in the preview yet; use ui_open.");
          return go(() => postTo({ op: call.op }), call.op === "reload" ? LOAD_WAIT_MS : 8_000);
        default:
          return step(call);
      }
    },
    [go, postTo, show, step, pictureOf],
  );

  // This pane takes the agent's calls for the conversation while it is open.
  const handleRef = useRef(handle);
  handleRef.current = handle;
  useEffect(() => {
    if (!connected) return;
    const me = Symbol(conversation);
    // The window the user turns to takes the calls: with the same conversation in two windows (the layout is
    // shared), the agent works where it is watched.
    const claim = () => {
      answering.set(conversation, me);
      void request({ type: "ui_attach", conversation });
    };
    const onVisible = () => {
      if (!document.hidden) claim();
    };
    claim();
    window.addEventListener("focus", claim);
    document.addEventListener("visibilitychange", onVisible);
    let idle = 0;
    const off = onUi((message) => {
      if (message.type !== "ui_call" || message.conversation !== conversation) return;
      if (answering.get(conversation) !== me) return;
      const { callId, call } = message;
      window.clearTimeout(idle);
      setAgentStep({
        label: call.label || t(STEP_LABELS[call.op] ?? WORKING),
        busy: true,
        flow: call.actor === "flow",
      });
      void handleRef
        .current(call)
        .then(
          (result) => request({ type: "ui_result", callId, ok: true, result }),
          (failure: unknown) =>
            request({
              type: "ui_result",
              callId,
              ok: false,
              error: failure instanceof Error ? failure.message : String(failure),
            }),
        )
        .finally(() => {
          setAgentStep((now) => (now ? { ...now, busy: false } : now));
          idle = window.setTimeout(() => setAgentStep(undefined), 4000);
        });
    });
    return () => {
      off();
      window.removeEventListener("focus", claim);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(idle);
      if (answering.get(conversation) === me) answering.delete(conversation);
      void request({ type: "ui_detach", conversation });
    };
  }, [conversation, connected, request, onUi]);

  // Steps still waiting when the pane goes away (or the page is replaced) end with an error.
  useEffect(
    () => () => {
      for (const pending of steps.current.values()) pending.reject(new Error("The preview pane closed."));
      steps.current.clear();
    },
    [],
  );

  /** Drops the draft pin, and what was tried on its element with it. */
  const dropDraft = () => {
    if (draft && Object.keys(tried).length > 0) postTo({ op: "untweak", selector: draft.selector });
    setDraft(undefined);
    setTried({});
  };

  const addPin = async () => {
    if (!draft || !note.trim() || !current) return;
    const tweaks = tweaksOf(draft, tried);
    const ack = await request({
      type: "ui_pin_add",
      conversation,
      note: note.trim(),
      page: pageOf(current.url),
      element: draft,
      ...(tweaks.length > 0 ? { tweaks } : {}),
      ...(before ? { before } : {}),
    });
    if (!ack.ok) {
      setError(ack.error ?? t("The pin could not be saved."));
      return;
    }
    setDraft(undefined);
    setNote("");
    setListOpen(true);
    if (ack.createdId) setSelected(ack.createdId);
  };

  const startRecording = () => {
    if (!current) return;
    dropDraft();
    setPicking(false);
    setRecording({ start: current.url, steps: [] });
  };

  const saveFlow = async (name: string) => {
    if (!recording || recording.steps.length === 0) return;
    const ack = await request({
      type: "ui_flow_save",
      conversation,
      name,
      start: recording.start,
      steps: recording.steps,
    });
    if (!ack.ok) {
      setError(ack.error ?? t("The flow could not be saved."));
      return;
    }
    setRecording(undefined);
    setFlowsOpen(true);
    setStatus(t("Saved the flow “{name}”.", { name }));
  };

  const playFlow = async (flow: UiFlow) => {
    if (playing) return;
    setPlaying(flow.id);
    setError(undefined);
    const ack = await request({ type: "ui_flow_run", conversation, flowId: flow.id });
    setPlaying(undefined);
    if (!ack.ok) setError(ack.error ?? t("The flow could not be played."));
  };

  const sendPins = async () => {
    if (openPins.length === 0 || sending) return;
    setSending(true);
    setError(undefined);
    const count = openPins.length;
    const ack = await request({
      type: "ui_pin_send",
      conversation,
      controls: { approvals: rememberedApprovals() },
    });
    setSending(false);
    if (!ack.ok) {
      setError(ack.error ?? t("The pins could not be sent."));
      return;
    }
    setStatus(plural(count, "Sent 1 pin to the conversation.", "Sent {count} pins to the conversation."));
  };

  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [status]);

  // Like an emulator: the page lays out at the device's own viewport and the whole device is scaled to fit.
  const device = previewDevice(side.width, forced);
  const fit = device ? fitDevice(device, stage) : undefined;
  const scale = fit?.scale ?? 1;
  scaleRef.current = scale;

  return (
    <div className="preview-pane">
      <header className="preview-toolbar">
        <IconButton label={t("Back")} disabled={!loaded} onClick={() => postTo({ op: "back" })}>
          <BackIcon />
        </IconButton>
        <IconButton label={t("Forward")} disabled={!loaded} onClick={() => postTo({ op: "forward" })}>
          <ForwardIcon />
        </IconButton>
        <IconButton
          label={t("Reload")}
          disabled={!loaded}
          onClick={() => {
            // A page that never loaded has no bridge to ask: load the frame again.
            if (current) postTo({ op: "reload" });
            else if (loaded && frame.current) frame.current.src = loaded.src;
          }}
        >
          <ReloadIcon />
        </IconButton>
        <form
          className="preview-address"
          onSubmit={(event) => {
            event.preventDefault();
            const url = normalizeAddress(address);
            if (recording && url)
              setRecording({ ...recording, steps: withStep(recording.steps, { op: "navigate", url }) });
            void open(address);
            addressInput.current?.blur();
          }}
        >
          <input
            ref={addressInput}
            aria-label={t("Address")}
            placeholder="localhost:5173"
            spellCheck={false}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setAddress(current?.url ?? side.url ?? "");
                event.currentTarget.blur();
              }
            }}
          />
        </form>
        <div className="segmented preview-widths" role="radiogroup" aria-label={t("Width")}>
          {WIDTHS.map((width) => (
            <label key={width.value} className="segment">
              <input
                type="radio"
                name={`preview-width-${conversation}`}
                checked={side.width === width.value && forced === undefined}
                onChange={() => change({ width: width.value })}
              />
              {t(width.label)}
            </label>
          ))}
        </div>
        <button
          type="button"
          className={`button ${picking ? "button-primary" : "button-secondary"} preview-pick`}
          aria-pressed={picking}
          disabled={!current}
          title={t("Click an element of the page to pin a note to it (Esc stops)")}
          onClick={() => {
            dropDraft();
            setPicking((on) => !on);
          }}
        >
          <PickIcon />
          {picking ? t("Picking…") : t("Pick")}
        </button>
        <button
          type="button"
          className="button button-secondary"
          aria-expanded={listOpen}
          onClick={() => {
            setListOpen((on) => !on);
            setFlowsOpen(false);
          }}
        >
          {t("Pins")}
          {openPins.length > 0 ? ` (${openPins.length})` : ""}
        </button>
        <button
          type="button"
          className={`button ${recording ? "button-primary" : "button-secondary"}`}
          aria-expanded={flowsOpen}
          title={t("Recorded ways to a state of the page, played again with one click")}
          onClick={() => {
            setFlowsOpen((on) => !on);
            setListOpen(false);
          }}
        >
          {t("Flows")}
          {flows.length > 0 ? ` (${flows.length})` : ""}
        </button>
        <IconButton
          label={t("Open in the browser")}
          disabled={!current}
          onClick={() => current && void request({ type: "open_external", url: current.url })}
        >
          <ExternalIcon />
        </IconButton>
        {extra}
      </header>
      {server && (
        <DevServerBar
          server={server}
          showing={current !== undefined && server.url !== undefined && sameOrigin(current.url, server.url)}
          logsOpen={logsOpen}
          onOpen={() => server.url && void open(server.url)}
          onLogs={() => setLogsOpen((on) => !on)}
          onStop={() => void request({ type: "dev_server_stop", serverId: server.id })}
          onStart={() => void startDev(server.script)}
        />
      )}
      {recording && (
        <RecordingBar
          steps={recording.steps.length}
          onSave={(name) => void saveFlow(name)}
          onDiscard={() => setRecording(undefined)}
        />
      )}
      {error && <p className="inline-error preview-error">{error}</p>}
      <div className="preview-body">
        <div ref={stageRef} className="preview-stage" data-device={loaded ? device?.kind : undefined}>
          {loaded ? (
            <DeviceFrame device={device} fit={fit} title={current?.title || current?.url || ""}>
              <iframe
                ref={frame}
                key={loaded.src}
                className="preview-frame"
                title={current?.title || t("UI preview")}
                src={loaded.src}
                allow="clipboard-read; clipboard-write; fullscreen"
                {...(loaded.sandboxed ? { sandbox: "allow-scripts allow-modals allow-downloads" } : {})}
                onLoad={() => postTo({ op: "hello" })}
              />
            </DeviceFrame>
          ) : (
            <form
              className="preview-empty"
              onSubmit={(event) => {
                event.preventDefault();
                void open(address);
              }}
            >
              <PreviewIcon />
              <h2>{t("Open the interface you are working on")}</h2>
              <p className="muted">
                {t(
                  "Start its dev server, then type its address. You can use the page here, pick the places that should change and send them to the agent.",
                )}
              </p>
              <div className="preview-empty-row">
                <input
                  aria-label={t("Address")}
                  placeholder="http://localhost:5173"
                  spellCheck={false}
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                />
                <button type="submit" className="button button-primary">
                  {t("Open")}
                </button>
              </div>
              {dev && dev.scripts.length > 0 && (
                <div className="preview-empty-dev">
                  <p className="muted">
                    {server?.status === "starting"
                      ? t("Starting {script}; the page opens when it says its address.", {
                          script: server.script,
                        })
                      : t("Or start this project's dev server:")}
                  </p>
                  <div className="preview-empty-scripts">
                    {dev.scripts.slice(0, 4).map((script) => (
                      <button
                        key={script.name}
                        type="button"
                        className="button button-secondary"
                        title={`${dev.manager} run ${script.name}: ${script.command}`}
                        disabled={server?.status === "starting"}
                        onClick={() => void startDev(script.name)}
                      >
                        {t("Start {name}", { name: script.name })}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </form>
          )}
          {picking && <p className="preview-hint">{t("Click an element to pin a note. Esc stops.")}</p>}
          {status && (
            <p className="preview-hint" role="status">
              {status}
            </p>
          )}
          {agentStep && (
            <p className="preview-agent" role="status" data-busy={agentStep.busy}>
              <span className="preview-agent-dot" aria-hidden="true" />
              <span className="preview-agent-who">{agentStep.flow ? t("Flow") : t("Agent")}</span>
              <span className="preview-agent-label">{agentStep.label}</span>
            </p>
          )}
          {draft && (
            <form
              className="preview-draft"
              onSubmit={(event) => {
                event.preventDefault();
                void addPin();
              }}
            >
              <div className="preview-draft-head">
                <strong>{t("New pin")}</strong>
                <code title={draft.selector}>{elementName(draft)}</code>
                {draft.component?.name && <span className="muted">{draft.component.name}</span>}
              </div>
              {draft.text && <p className="preview-draft-text muted">“{draft.text}”</p>}
              <textarea
                rows={3}
                // biome-ignore lint/a11y/noAutofocus: the note is the only thing to do after a pick.
                autoFocus
                placeholder={t("What should change here?")}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    void addPin();
                  }
                  if (event.key === "Escape") dropDraft();
                }}
              />
              <TweakFields
                element={draft}
                tried={tried}
                onTry={(property, value) => {
                  setTried((now) => ({ ...now, [property]: value }));
                  postTo(
                    property === "text"
                      ? { op: "tweak", selector: draft.selector, text: value }
                      : { op: "tweak", selector: draft.selector, property, value },
                  );
                }}
              />
              <div className="preview-draft-actions">
                <button type="button" className="button button-secondary" onClick={dropDraft}>
                  {t("Cancel")}
                </button>
                <button type="submit" className="button button-primary" disabled={!note.trim()}>
                  {t("Pin it")}
                </button>
              </div>
            </form>
          )}
        </div>
        {logsOpen && server && (
          <aside className="preview-side" aria-label={t("Dev server output")}>
            <DevLogs serverId={server.id} onClose={() => setLogsOpen(false)} />
          </aside>
        )}
        {flowsOpen && !logsOpen && (
          <aside className="preview-side" aria-label={t("Flows")}>
            <SideHead title={t("Flows")} count={flows.length} onClose={() => setFlowsOpen(false)} />
            <FlowList
              flows={flows}
              recording={recording}
              playing={playing}
              canRecord={current !== undefined}
              onRecord={startRecording}
              onPlay={(flow) => void playFlow(flow)}
              onDelete={(flow) => void request({ type: "ui_flow_delete", flowId: flow.id })}
            />
          </aside>
        )}
        {listOpen && !logsOpen && !flowsOpen && (
          <aside className="preview-side" aria-label={t("Pins")}>
            <SideHead title={t("Pins")} count={pins.length} onClose={() => setListOpen(false)} />
            <PinList
              pins={pins}
              page={page}
              missing={missing}
              selected={selected}
              sending={sending}
              onShow={(pin) => {
                setSelected(pin.id);
                if (pin.page === page) postTo({ op: "focus", id: pin.id });
                else if (loaded && /^https?:/.test(pin.page))
                  postTo({ op: "navigate", url: loaded.proxyOrigin + new URL(pin.page).pathname });
              }}
              onEdit={(pin, text) => void request({ type: "ui_pin_set", pinId: pin.id, note: text })}
              onDelete={(pin) => void request({ type: "ui_pin_delete", pinId: pin.id })}
              onClear={() => void request({ type: "ui_pin_clear", conversation })}
              onSend={() => void sendPins()}
            />
          </aside>
        )}
      </div>
    </div>
  );
}

/**
 * The page inside a device, as an emulator shows it: the desktop app's window with its title bar, or a tablet's
 * or phone's bezel, at the device's viewport and scaled down whole to fit. The pane's own width has no frame.
 */
function DeviceFrame({
  device,
  fit,
  title,
  children,
}: {
  device: PreviewDevice | undefined;
  fit: { width: number; height: number; scale: number } | undefined;
  title: string;
  children: ReactNode;
}) {
  if (!device || !fit) return children;
  const { scale } = fit;
  return (
    <figure className="preview-device-wrap">
      {/* The slot takes the scaled size, so the stage centres what it shows. */}
      <div className="preview-device-slot" style={{ width: fit.width * scale, height: fit.height * scale }}>
        <div
          className="preview-device"
          data-kind={device.kind}
          style={{ width: fit.width, height: fit.height, transform: `scale(${scale})` }}
        >
          {device.kind === "desktop" && (
            <div className="preview-device-bar" aria-hidden="true">
              <span className="preview-device-title">{title}</span>
              <span className="preview-device-controls">
                <i data-control="minimize" />
                <i data-control="maximize" />
                <i data-control="close" />
              </span>
            </div>
          )}
          <div className="preview-device-screen" style={{ width: device.width, height: device.height }}>
            {children}
          </div>
        </div>
      </div>
      <figcaption className="preview-device-caption num">
        {device.width} × {device.height}
        {scale < 1 ? ` · ${percent(Math.round(scale * 100))}` : ""}
      </figcaption>
    </figure>
  );
}

/** The head of a panel beside the page: its name, how many it holds and a button that hides it. */
function SideHead({ title, count, onClose }: { title: string; count: number; onClose: () => void }) {
  return (
    <header className="preview-side-head">
      <h2>{title}</h2>
      {count > 0 && <span className="preview-side-count num">{count}</span>}
      <IconButton label={t("Hide {panel}", { panel: title })} onClick={onClose}>
        <CloseIcon />
      </IconButton>
    </header>
  );
}

const STATUS_LABEL: Record<UiPin["status"], string> = {
  open: msg("Not sent yet"),
  sent: msg("Sent; waiting for the agent"),
  resolved: msg("Done"),
};

function PinList({
  pins,
  page,
  missing,
  selected,
  sending,
  onShow,
  onEdit,
  onDelete,
  onClear,
  onSend,
}: {
  pins: readonly UiPin[];
  page: string | undefined;
  missing: ReadonlySet<string>;
  selected: string | undefined;
  sending: boolean;
  onShow: (pin: UiPin) => void;
  onEdit: (pin: UiPin, note: string) => void;
  onDelete: (pin: UiPin) => void;
  onClear: () => void;
  onSend: () => void;
}) {
  const open = pins.filter((pin) => pin.status === "open").length;
  const done = pins.filter((pin) => pin.status === "resolved").length;
  return (
    <div className="preview-pins">
      {pins.length === 0 ? (
        <p className="muted preview-pins-empty">
          {t("No pins yet. Press Pick, click an element and write what should change.")}
        </p>
      ) : (
        <ol className="preview-pin-list">
          {pins.map((pin) => {
            const elsewhere = pin.page !== page;
            return (
              <li
                key={pin.id}
                className="preview-pin"
                data-selected={pin.id === selected}
                data-status={pin.status}
              >
                <div className="preview-pin-head">
                  <button
                    type="button"
                    className="preview-pin-n"
                    title={elsewhere ? t("Go to its page") : t("Show it on the page")}
                    onClick={() => onShow(pin)}
                  >
                    {pin.status === "resolved" ? <CheckIcon /> : pin.n}
                  </button>
                  <span className="preview-pin-status" data-status={pin.status}>
                    {t(STATUS_LABEL[pin.status])}
                  </span>
                  <code className="preview-pin-element" title={pin.element.selector}>
                    {elementName(pin.element)}
                  </code>
                  <IconButton label={t("Delete pin {n}", { n: pin.n })} onClick={() => onDelete(pin)}>
                    <CloseIcon />
                  </IconButton>
                </div>
                <div className="preview-pin-body">
                  {pin.status === "open" ? (
                    <textarea
                      key={pin.note}
                      className="preview-pin-note"
                      aria-label={t("Note of pin {n}", { n: pin.n })}
                      defaultValue={pin.note}
                      rows={2}
                      onBlur={(event) => {
                        const text = event.target.value.trim();
                        if (text && text !== pin.note) onEdit(pin, text);
                      }}
                    />
                  ) : (
                    <p className="preview-pin-text">{pin.note}</p>
                  )}
                  {pin.resolution && <p className="preview-pin-resolution">{pin.resolution}</p>}
                  {(pin.before || pin.after) && (
                    <div className="preview-pin-pictures">
                      {pin.before && (
                        <figure>
                          <img src={pin.before} alt={t("Pin {n} before", { n: pin.n })} />
                          <figcaption>{t("Before")}</figcaption>
                        </figure>
                      )}
                      {pin.after && (
                        <figure>
                          <img src={pin.after} alt={t("Pin {n} after", { n: pin.n })} />
                          <figcaption>{t("After")}</figcaption>
                        </figure>
                      )}
                    </div>
                  )}
                  {(elsewhere || missing.has(pin.id)) && (
                    <span className="preview-pin-meta muted">
                      {elsewhere
                        ? pin.page.startsWith("artifact:")
                          ? pin.page
                          : `${new URL(pin.page).host}${new URL(pin.page).pathname}`
                        : t("not on the page now")}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <div className="preview-pins-foot">
        <button
          type="button"
          className="button button-primary"
          disabled={open === 0 || sending}
          title={t("Send the open pins to the conversation, so the agent changes those places")}
          onClick={onSend}
        >
          {sending
            ? t("Sending…")
            : open > 0
              ? plural(open, "Send 1 pin to the agent", "Send {count} pins to the agent")
              : t("Send to the agent")}
        </button>
        {done > 0 && (
          <button type="button" className="button button-secondary" onClick={onClear}>
            {plural(done, "Clear 1 done pin", "Clear {count} done pins")}
          </button>
        )}
      </div>
    </div>
  );
}

const sameOrigin = (a: string, b: string): boolean => {
  try {
    const [x, y] = [new URL(a), new URL(b)];
    // localhost and 127.0.0.1 are the same server.
    const host = (url: URL) => (url.hostname === "127.0.0.1" ? "localhost" : url.hostname);
    return host(x) === host(y) && x.port === y.port && x.protocol === y.protocol;
  } catch {
    return false;
  }
};

/** The folder's dev server above the page: what runs, where, and Open, Output, Stop or Start again. */
function DevServerBar({
  server,
  showing,
  logsOpen,
  onOpen,
  onLogs,
  onStop,
  onStart,
}: {
  server: DevServerView;
  showing: boolean;
  logsOpen: boolean;
  onOpen: () => void;
  onLogs: () => void;
  onStop: () => void;
  onStart: () => void;
}) {
  const live = server.status === "starting" || server.status === "running";
  return (
    <div className="preview-dev" data-status={server.status}>
      <span className="preview-dev-dot" aria-hidden="true" />
      <strong>{server.script}</strong>
      <span className="preview-dev-state">
        {server.status === "starting"
          ? t("starting…")
          : server.status === "running"
            ? (server.url ?? t("running"))
            : server.status === "failed"
              ? t("failed: {line}", { line: server.lastLine ?? "" })
              : t("stopped")}
      </span>
      <span className="preview-dev-spacer" />
      {server.url && server.status === "running" && !showing && (
        <button type="button" className="button button-secondary" onClick={onOpen}>
          {t("Open")}
        </button>
      )}
      <button type="button" className="button button-secondary" aria-expanded={logsOpen} onClick={onLogs}>
        {t("Output")}
      </button>
      {live ? (
        <button type="button" className="button button-secondary" title={server.command} onClick={onStop}>
          {t("Stop")}
        </button>
      ) : (
        <button type="button" className="button button-secondary" title={server.command} onClick={onStart}>
          {t("Start again")}
        </button>
      )}
    </div>
  );
}

/** A dev server's last output lines, read again every moment while shown. */
function DevLogs({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { request } = useStore();
  const [lines, setLines] = useState<string[]>([]);
  const end = useRef<HTMLPreElement>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      void request({ type: "dev_server_logs", serverId }).then((ack) => {
        if (live && ack.ok && ack.devLogs) setLines(ack.devLogs);
      });
    read();
    const timer = window.setInterval(read, 1500);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [serverId, request]);
  const text = lines.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls to the end whenever the text grows.
  useEffect(() => {
    end.current?.scrollTo({ top: end.current.scrollHeight });
  }, [text]);
  return (
    <div className="preview-logs">
      <div className="preview-logs-head">
        <strong>{t("Dev server output")}</strong>
        <IconButton label={t("Close")} onClick={onClose}>
          <CloseIcon />
        </IconButton>
      </div>
      <pre ref={end} className="preview-logs-text">
        {text || t("No output yet.")}
      </pre>
    </div>
  );
}

// --- The live view (phase 4): the phone's pane ----------------------------------------------------------------

/** How often the live view takes a new picture while nobody touches it: the agent may be at work. */
const LIVE_REFRESH_MS = 2000;

/**
 * The pane on a device that cannot reach the preview proxy (a paired phone): the conversation's page runs in
 * the service's headless browser, the same tab the agent uses with no window open, and the pane shows a
 * picture of it, new every few seconds. A tap is a click there, the text bar types into the focused field,
 * and in Pin mode a tap pins a note to the element under the finger.
 */
function LivePane({ conversation, extra }: { conversation: string; extra: ReactNode }) {
  const { request, connection } = useStore();
  const connected = connection.state === "connected";
  const [side, change] = usePreviewSide(conversation);
  const pins = useUiPins(conversation);
  const stage = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<LivePage>();
  const [address, setAddress] = useState(side.url ?? "");
  const [mode, setMode] = useState<"use" | "pin">("use");
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<UiElement>();
  const [note, setNote] = useState("");
  const [listOpen, setListOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [sending, setSending] = useState(false);
  /** The person's taps and keys, one after another; none is dropped. */
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);

  /** The stage's size in CSS pixels: the headless tab is made as large, so the picture fits as it is. */
  const size = useCallback(() => {
    const box = stage.current?.getBoundingClientRect();
    return {
      width: Math.max(240, Math.min(2000, Math.round(box?.width ?? 390))),
      height: Math.max(240, Math.min(3000, Math.round(box?.height ?? 700))),
    };
  }, []);

  const show = useCallback(
    (ack: { ok: boolean; livePage?: LivePage; error?: string }) => {
      if (ack.ok && ack.livePage) {
        setLive(ack.livePage);
        setError(undefined);
        if (document.activeElement?.getAttribute("aria-label") !== t("Address")) setAddress(ack.livePage.url);
        change({ url: ack.livePage.url });
      } else setError(ack.error ?? t("The page could not be opened."));
    },
    [change],
  );

  /** Runs one thing at a time, in order: a tap waits for the picture of the one before. */
  const once = useCallback((work: () => Promise<void>): Promise<void> => {
    pending.current += 1;
    const next = queue.current
      .then(work)
      .catch(() => undefined)
      .finally(() => {
        pending.current -= 1;
      });
    queue.current = next;
    return next;
  }, []);

  const refresh = useCallback(
    (url?: string) =>
      once(async () => {
        const ack = await request({ type: "preview_live", conversation, ...size(), ...(url ? { url } : {}) });
        // Nothing open in the service's browser yet: the address this pane showed last.
        if (!ack.ok && !url && side.url) {
          show(await request({ type: "preview_live", conversation, ...size(), url: side.url }));
          return;
        }
        if (ack.ok || url) show(ack);
      }),
    [request, conversation, once, show, side.url, size],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: first picture when the pane opens or reconnects.
  useEffect(() => {
    if (connected) void refresh();
  }, [connected]);

  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(() => {
      // A new picture only while nothing else waits: the person's input goes first.
      if (!document.hidden && !draft && pending.current === 0) void refresh();
    }, LIVE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [connected, draft, refresh]);

  const input = (body: {
    action: "tap" | "type" | "key" | "scroll" | "back" | "forward" | "reload" | "navigate";
    x?: number;
    y?: number;
    text?: string;
    key?: string;
    dy?: number;
    url?: string;
  }) => once(async () => show(await request({ type: "preview_input", conversation, ...body })));

  /** Where a tap on the picture falls on the page. */
  const pointOf = (event: React.MouseEvent<HTMLImageElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const scale = (live?.width ?? box.width) / box.width;
    return { x: (event.clientX - box.left) * scale, y: (event.clientY - box.top) * scale };
  };

  const tap = (event: React.MouseEvent<HTMLImageElement>) => {
    const point = pointOf(event);
    if (mode === "use") {
      void input({ action: "tap", ...point });
      return;
    }
    void once(async () => {
      const ack = await request({ type: "preview_describe", conversation, ...point });
      if (ack.ok && ack.liveElement) {
        setDraft(ack.liveElement);
        setNote("");
      } else setError(ack.error ?? t("Nothing to pin there."));
    });
  };

  const addPin = async () => {
    if (!draft || !note.trim() || !live) return;
    const ack = await request({
      type: "ui_pin_add",
      conversation,
      note: note.trim(),
      page: pageOf(live.url),
      element: draft,
    });
    if (!ack.ok) {
      setError(ack.error ?? t("The pin could not be saved."));
      return;
    }
    setDraft(undefined);
    setNote("");
    setMode("use");
    setListOpen(true);
  };

  const openPins = pins.filter((pin) => pin.status === "open");
  const sendPins = async () => {
    if (openPins.length === 0 || sending) return;
    setSending(true);
    const count = openPins.length;
    const ack = await request({
      type: "ui_pin_send",
      conversation,
      controls: { approvals: rememberedApprovals() },
    });
    setSending(false);
    if (!ack.ok) setError(ack.error ?? t("The pins could not be sent."));
    else
      setStatus(plural(count, "Sent 1 pin to the conversation.", "Sent {count} pins to the conversation."));
  };

  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [status]);

  return (
    <div className="preview-pane preview-live">
      <header className="preview-toolbar">
        <IconButton label={t("Back")} disabled={!live} onClick={() => void input({ action: "back" })}>
          <BackIcon />
        </IconButton>
        <IconButton label={t("Reload")} disabled={!live} onClick={() => void input({ action: "reload" })}>
          <ReloadIcon />
        </IconButton>
        <form
          className="preview-address"
          onSubmit={(event) => {
            event.preventDefault();
            const url = normalizeAddress(address);
            if (!url) setError(t("Type an http or https address, such as localhost:5173."));
            else void refresh(url);
            (document.activeElement as HTMLElement | null)?.blur();
          }}
        >
          <input
            aria-label={t("Address")}
            placeholder="localhost:5173"
            spellCheck={false}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </form>
        <div className="segmented preview-widths" role="radiogroup" aria-label={t("What a tap does")}>
          {(["use", "pin"] as const).map((choice) => (
            <label key={choice} className="segment">
              <input
                type="radio"
                name={`preview-mode-${conversation}`}
                checked={mode === choice}
                onChange={() => setMode(choice)}
              />
              {choice === "use" ? t("Use") : t("Pin")}
            </label>
          ))}
        </div>
        <button
          type="button"
          className="button button-secondary"
          aria-expanded={listOpen}
          onClick={() => setListOpen((on) => !on)}
        >
          {t("Pins")}
          {openPins.length > 0 ? ` (${openPins.length})` : ""}
        </button>
        {extra}
      </header>
      {error && <p className="inline-error preview-error">{error}</p>}
      <div className="preview-body">
        <div ref={stage} className="preview-stage preview-live-stage">
          {live ? (
            // biome-ignore lint/a11y/useKeyWithClickEvents: a picture of a page; its keys go through the text bar.
            <img
              className="preview-live-image"
              src={live.image}
              alt={live.title || t("UI preview")}
              data-mode={mode}
              onClick={tap}
            />
          ) : (
            <p className="muted preview-live-empty">
              {t(
                "Type the address of the page to open. It runs on the computer; you see it here and can use it.",
              )}
            </p>
          )}
          {mode === "pin" && !draft && <p className="preview-hint">{t("Tap an element to pin a note.")}</p>}
          {status && (
            <p className="preview-hint" role="status">
              {status}
            </p>
          )}
          {draft && (
            <form
              className="preview-draft"
              onSubmit={(event) => {
                event.preventDefault();
                void addPin();
              }}
            >
              <div className="preview-draft-head">
                <strong>{t("New pin")}</strong>
                <code title={draft.selector}>{elementName(draft)}</code>
              </div>
              {draft.text && <p className="preview-draft-text muted">“{draft.text}”</p>}
              <textarea
                rows={3}
                // biome-ignore lint/a11y/noAutofocus: the note is the only thing to do after a pick.
                autoFocus
                placeholder={t("What should change here?")}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
              <div className="preview-draft-actions">
                <button type="button" className="button button-secondary" onClick={() => setDraft(undefined)}>
                  {t("Cancel")}
                </button>
                <button type="submit" className="button button-primary" disabled={!note.trim()}>
                  {t("Pin it")}
                </button>
              </div>
            </form>
          )}
        </div>
        {listOpen && (
          <aside className="preview-side" aria-label={t("Pins")}>
            <SideHead title={t("Pins")} count={pins.length} onClose={() => setListOpen(false)} />
            <PinList
              pins={pins}
              page={live ? pageOf(live.url) : undefined}
              missing={new Set()}
              selected={undefined}
              sending={sending}
              onShow={() => {}}
              onEdit={(pin, value) => void request({ type: "ui_pin_set", pinId: pin.id, note: value })}
              onDelete={(pin) => void request({ type: "ui_pin_delete", pinId: pin.id })}
              onClear={() => void request({ type: "ui_pin_clear", conversation })}
              onSend={() => void sendPins()}
            />
          </aside>
        )}
      </div>
      <form
        className="preview-live-keys"
        onSubmit={(event) => {
          event.preventDefault();
          if (!text) return;
          const typed = text;
          setText("");
          void input({ action: "type", text: typed });
        }}
      >
        <input
          aria-label={t("Text to type into the page")}
          placeholder={t("Type into the focused field…")}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="button button-secondary" disabled={!live || !text}>
          {t("Type it")}
        </button>
        <button
          type="button"
          className="button button-secondary"
          disabled={!live}
          onClick={() => void input({ action: "key", key: "Enter" })}
        >
          {t("Enter")}
        </button>
        <button
          type="button"
          className="button button-secondary"
          disabled={!live}
          onClick={() => void input({ action: "scroll", x: 10, y: 10, dy: 500 })}
        >
          {t("Scroll down")}
        </button>
      </form>
    </div>
  );
}

// --- Tweak: trying a change on the element before pinning it -----------------------------------------------------

/** The properties Tweak offers, in the order shown. */
const TWEAKS: { property: string; label: string }[] = [
  { property: "color", label: msg("Text colour") },
  { property: "background-color", label: msg("Background") },
  { property: "font-size", label: msg("Font size") },
  { property: "font-weight", label: msg("Font weight") },
  { property: "padding", label: msg("Inner space") },
  { property: "margin", label: msg("Outer space") },
  { property: "border-radius", label: msg("Corner radius") },
  { property: "gap", label: msg("Gap") },
  { property: "width", label: msg("Width") },
  { property: "height", label: msg("Height") },
];

/**
 * The element's text, colours, sizes and spaces, each changed in the page as it is typed: the owner sees the
 * change before pinning it, and the pin carries the exact values.
 */
function TweakFields({
  element,
  tried,
  onTry,
}: {
  element: UiElement;
  tried: Record<string, string>;
  onTry: (property: string, value: string) => void;
}) {
  const computed = element.computed ?? {};
  const changed = tweaksOf(element, tried).length;
  return (
    <details className="preview-tweak">
      <summary>
        {t("Try a change here")}
        {changed > 0 ? ` (${changed})` : ""}
      </summary>
      <div className="preview-tweak-grid">
        {element.textOnly && (
          <label className="preview-tweak-row preview-tweak-text">
            <span>{t("Text")}</span>
            <input
              value={tried.text ?? element.text}
              onChange={(event) => onTry("text", event.target.value)}
            />
          </label>
        )}
        {TWEAKS.filter((tweak) => computed[tweak.property] !== undefined).map((tweak) => {
          const value = tried[tweak.property] ?? computed[tweak.property] ?? "";
          const hex = tweak.property.endsWith("color") ? hexOf(value) : undefined;
          return (
            <label key={tweak.property} className="preview-tweak-row">
              <span>{t(tweak.label)}</span>
              {hex !== undefined && (
                <input
                  type="color"
                  aria-label={t(tweak.label)}
                  value={hex}
                  onChange={(event) => onTry(tweak.property, event.target.value)}
                />
              )}
              <input
                spellCheck={false}
                value={value}
                onChange={(event) => onTry(tweak.property, event.target.value)}
              />
            </label>
          );
        })}
      </div>
    </details>
  );
}
