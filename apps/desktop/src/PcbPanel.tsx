/**
 * The board pane (ADR 0027): one circuit board, as its schematic, its layout and in 3D. Every change is a
 * list of board operations sent to the service (`board_edit`), which applies them to the latest revision,
 * compiles the board with tscircuit and answers with the new view; the agent's steps arrive the same way,
 * as new revisions, and the pane lights what changed and moves the agent's cursor there.
 */
import {
  BOARD_PARTS,
  type BoardElement,
  type BoardExportFormat,
  type BoardIssue,
  type BoardOp,
  type BoardPropValue,
  type BoardView,
  type DesignDetail,
  type DesignSummary,
  type LibraryPart,
} from "@cockpit/protocol";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CommentList, useDesignComments } from "./CadComments.tsx";
import { type AgentStep, HistoryList, StepsStrip } from "./CadPanel.tsx";
import { msg, t } from "./i18n.tsx";
import { PartPhoto } from "./PartsPage.tsx";
import {
  BoardCanvas,
  type BoardPick,
  type Flash,
  type Flow,
  pinSelector,
  SchematicCanvas,
} from "./PcbCanvas.tsx";
import { SimulationPanel } from "./PcbSimulation.tsx";
import { boardModel, type CommentTarget, changedBetween, commentSpots, type Pt } from "./pcbView.ts";
import { useStore } from "./store.tsx";
import "./pcb.css";

const Board3D = lazy(() => import("./Pcb3D.tsx"));

type Tab = "schematic" | "pcb" | "3d" | "sim";
const TAB_KEY = "cockpit.board.tab";

const TABS: readonly [Tab, string][] = [
  ["schematic", msg("Schematic")],
  ["pcb", msg("Layout")],
  ["3d", msg("3D")],
  ["sim", msg("Simulation")],
];

/** The palette's names, in the words people read (the parts themselves come from the protocol). */
const PART_LABEL: Record<string, string> = {
  resistor: msg("Resistor"),
  capacitor: msg("Capacitor"),
  electrolytic: msg("Electrolytic capacitor"),
  inductor: msg("Inductor"),
  led: msg("LED"),
  diode: msg("Diode"),
  npn: msg("NPN transistor"),
  nmos: msg("N-channel MOSFET"),
  regulator: msg("Voltage regulator (3 pins)"),
  chip8: msg("8-pin chip (SOIC)"),
  header2: msg("2-pin header"),
  header4: msg("4-pin header"),
  button: msg("Push button"),
  testpoint: msg("Test point"),
  hole: msg("Mounting hole"),
};

/** Props a person does not type in the inspector: where the part is, which the drawing sets. */
const PLACEMENT = new Set(["name", "pcbX", "pcbY", "pcbRotation", "schX", "schY", "schRotation", "layer"]);

const readTab = (): Tab => {
  try {
    const kept = localStorage.getItem(TAB_KEY);
    return kept === "schematic" || kept === "3d" || kept === "sim" ? kept : "pcb";
  } catch {
    return "pcb";
  }
};

const show = (value: BoardPropValue): string =>
  typeof value === "string" ? value : value === null ? "" : JSON.stringify(value);

/** What a person typed, as the prop's value: numbers and true/false stay numbers and booleans. */
function typed(text: string, before: BoardPropValue | undefined): BoardPropValue {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (typeof before === "number" && Number.isFinite(Number(trimmed))) return Number(trimmed);
  if (typeof before === "boolean") return trimmed === "true";
  if (typeof before === "object" && before !== null) {
    try {
      return JSON.parse(trimmed) as BoardPropValue;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function Inspector({
  view,
  pick,
  editable,
  onEdit,
  onWire,
  onPick,
}: {
  view: BoardView;
  pick: BoardPick;
  editable: boolean;
  onEdit: (ops: BoardOp[], summary: string) => void;
  onWire: (from: { part: string; pin: string }) => void;
  onPick: (pick: BoardPick) => void;
}) {
  const model = useMemo(() => boardModel(view.circuit), [view.circuit]);
  if (pick.kind === "part") {
    const element = view.source.elements.find((e) => e.props.name === pick.name);
    const part = model.parts.find((p) => p.name === pick.name);
    if (!element)
      return <p className="muted">{t("{name} is no longer on the board.", { name: pick.name })}</p>;
    const pins = model.pads.filter((p) => p.part === pick.name);
    return (
      <div className="pcb-inspector">
        <h3>
          {pick.name}
          <span className="muted"> · {element.type}</span>
        </h3>
        {typeof element.props.part === "string" && <LibraryLink partId={element.props.part} />}
        <PropsForm element={element} editable={editable} onEdit={onEdit} />
        {editable && part && (
          <div className="pcb-actions">
            <button
              type="button"
              className="button button-secondary"
              onClick={() =>
                onEdit(
                  [
                    {
                      op: "move",
                      target: pick.name,
                      view: "pcb",
                      x: part.x,
                      y: part.y,
                      rotation: (part.rotation + 90) % 360,
                    },
                  ],
                  t("Turned {name}", { name: pick.name }),
                )
              }
            >
              {t("Turn 90°")}
            </button>
            <button
              type="button"
              className="button button-secondary"
              onClick={() =>
                onEdit(
                  [
                    {
                      op: "move",
                      target: pick.name,
                      view: "pcb",
                      x: part.x,
                      y: part.y,
                      layer: part.layer === "top" ? "bottom" : "top",
                    },
                  ],
                  t("Moved {name} to the other side", { name: pick.name }),
                )
              }
            >
              {part.layer === "top" ? t("To the bottom side") : t("To the top side")}
            </button>
            <button
              type="button"
              className="button button-danger"
              onClick={() =>
                onEdit([{ op: "remove", target: pick.name }], t("Removed {name}", { name: pick.name }))
              }
            >
              {t("Remove")}
            </button>
          </div>
        )}
        {pins.length > 0 && (
          <>
            <h4>{t("Its pins")}</h4>
            <ul className="pcb-pins">
              {pins.map((pad) => (
                <li key={pad.id}>
                  <button
                    type="button"
                    className="pcb-link"
                    onClick={() =>
                      pad.pin &&
                      onPick({
                        kind: "pin",
                        part: pick.name,
                        pin: pad.pin,
                        ...(pad.net ? { net: pad.net } : {}),
                      })
                    }
                  >
                    {pad.pin}
                  </button>
                  <span className="muted">{pad.net ?? t("not connected")}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    );
  }
  if (pick.kind === "pin") {
    const pins = pick.net ? (model.nets.get(pick.net) ?? []) : [];
    return (
      <div className="pcb-inspector">
        <h3>
          {pick.part}.{pick.pin}
        </h3>
        <p className="muted">{pick.net ? t("On net {net}", { net: pick.net }) : t("Not connected yet.")}</p>
        {editable && (
          <button type="button" className="button button-primary" onClick={() => onWire(pick)}>
            {t("Connect from here")}
          </button>
        )}
        {pins.length > 0 && <NetPins pins={pins} onPick={onPick} />}
      </div>
    );
  }
  const net = pick.kind === "net" ? pick.name : pick.net;
  return (
    <div className="pcb-inspector">
      <h3>{net ? t("Net {net}", { net }) : t("Trace")}</h3>
      {net && <NetPins pins={model.nets.get(net) ?? []} onPick={onPick} />}
    </div>
  );
}

function NetPins({ pins, onPick }: { pins: string[]; onPick: (pick: BoardPick) => void }) {
  return (
    <>
      <h4>{t("Pins on this net")}</h4>
      <ul className="pcb-pins">
        {pins.map((pin) => {
          const [part = "", name = ""] = pin.split(".");
          return (
            <li key={pin}>
              <button type="button" className="pcb-link" onClick={() => onPick({ kind: "part", name: part })}>
                {part}
              </button>
              <span className="muted">{name}</span>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** The library part a board part is: its photo, maker, package and datasheet. */
function LibraryLink({ partId }: { partId: string }) {
  const { request } = useStore();
  const [part, setPart] = useState<LibraryPart>();
  useEffect(() => {
    let current = true;
    void request({ type: "part_list" }).then((ack) => {
      if (current && ack.ok) setPart(ack.parts?.find((p) => p.id === partId));
    });
    return () => {
      current = false;
    };
  }, [partId, request]);
  if (!part) return <p className="muted">{t("A part from the library that is no longer there.")}</p>;
  return (
    <div className="pcb-library-part">
      <PartPhoto part={part} size={64} />
      <div>
        <strong>{part.name}</strong>
        <span className="muted">{[part.manufacturer, part.package].filter(Boolean).join(" · ")}</span>
        {part.datasheet && (
          <a href={part.datasheet} target="_blank" rel="noreferrer">
            {t("Datasheet")}
          </a>
        )}
      </div>
    </div>
  );
}

/** The part's own props, each one typed in and saved when the field is left. */
function PropsForm({
  element,
  editable,
  onEdit,
}: {
  element: BoardElement;
  editable: boolean;
  onEdit: (ops: BoardOp[], summary: string) => void;
}) {
  const name = String(element.props.name ?? "");
  const [adding, setAdding] = useState({ key: "", value: "" });
  const entries = Object.entries(element.props).filter(([key]) => !PLACEMENT.has(key));
  const save = (key: string, text: string) => {
    const before = element.props[key];
    const value = typed(text, before);
    if (show(value ?? "") === show(before ?? "")) return;
    onEdit([{ op: "set", target: name, props: { [key]: value } }], t("Set {key} of {name}", { key, name }));
  };
  return (
    <form className="pcb-props" onSubmit={(event) => event.preventDefault()}>
      <label>
        <span>{t("Name")}</span>
        <input
          key={`name:${name}`}
          defaultValue={name}
          disabled={!editable}
          onBlur={(event) => {
            const next = event.target.value.trim();
            if (next && next !== name)
              onEdit([{ op: "set", target: name, props: { name: next } }], t("Renamed {name}", { name }));
          }}
        />
      </label>
      {entries.map(([key, value]) => (
        <label key={key}>
          <span>{key}</span>
          <input
            key={`${key}:${show(value)}`}
            defaultValue={show(value)}
            disabled={!editable}
            onBlur={(event) => save(key, event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
        </label>
      ))}
      {editable && (
        <div className="pcb-prop-add">
          <input
            placeholder={t("prop")}
            aria-label={t("New prop's name")}
            value={adding.key}
            onChange={(event) => setAdding({ ...adding, key: event.target.value })}
          />
          <input
            placeholder={t("value")}
            aria-label={t("New prop's value")}
            value={adding.value}
            onChange={(event) => setAdding({ ...adding, value: event.target.value })}
          />
          <button
            type="button"
            className="button button-secondary"
            disabled={!adding.key.trim()}
            onClick={() => {
              save(adding.key.trim(), adding.value);
              setAdding({ key: "", value: "" });
            }}
          >
            {t("Add")}
          </button>
        </div>
      )}
    </form>
  );
}

/** The palette: a part from the list goes on the board, placed by tscircuit until someone moves it. */
function AddPart({
  onAdd,
  disabled,
}: {
  onAdd: (element: BoardElement, label: string) => void;
  disabled: boolean;
}) {
  const { request } = useStore();
  const [library, setLibrary] = useState<LibraryPart[]>([]);
  // The library's parts come first: real parts with their footprint and model.
  useEffect(() => {
    let current = true;
    void request({ type: "part_list" }).then((ack) => {
      if (current && ack.ok) setLibrary(ack.parts ?? []);
    });
    return () => {
      current = false;
    };
  }, [request]);
  return (
    <select
      className="cad-export"
      aria-label={t("Add a part")}
      value=""
      disabled={disabled}
      onFocus={() =>
        void request({ type: "part_list" }).then((ack) => {
          if (ack.ok) setLibrary(ack.parts ?? []);
        })
      }
      onChange={(event) => {
        const value = event.target.value;
        const real = library.find((p) => `library:${p.id}` === value);
        if (real) return onAdd({ type: real.element.type, props: { part: real.id } }, real.name);
        const part = BOARD_PARTS.find((p) => p.id === value);
        if (part) onAdd(part.element, t(PART_LABEL[part.id] ?? part.id));
      }}
    >
      <option value="">{t("Add a part")}</option>
      {library.length > 0 && (
        <optgroup label={t("Parts library")}>
          {library.map((part) => (
            <option key={part.id} value={`library:${part.id}`}>
              {part.name}
              {part.package ? ` · ${part.package}` : ""}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label={t("Common parts")}>
        {BOARD_PARTS.map((part) => (
          <option key={part.id} value={part.id}>
            {t(PART_LABEL[part.id] ?? part.id)}
          </option>
        ))}
      </optgroup>
    </select>
  );
}

const EXPORTS: readonly [BoardExportFormat, string][] = [
  ["gerber", msg("Gerber and drill files (zip)")],
  ["bom", msg("Bill of materials (CSV)")],
  ["pnp", msg("Pick-and-place (CSV)")],
  ["kicad", msg("KiCad project")],
  ["step", msg("STEP (3D)")],
  ["glb", msg("GLB (3D)")],
];

/** Writes the board's files on the service's computer, in Boards/<name> in the home folder. */
function BoardExport({ designId, disabled }: { designId: string; disabled: boolean }) {
  const { request } = useStore();
  const [state, setState] = useState<{ busy?: boolean; path?: string; error?: string }>({});
  return (
    <>
      <select
        className="cad-export"
        aria-label={t("Export")}
        value=""
        disabled={disabled || state.busy}
        onChange={(event) => {
          const format = event.target.value as BoardExportFormat;
          if (!format) return;
          setState({ busy: true });
          void request({ type: "board_export", designId, format }).then((ack) =>
            setState(
              ack.ok && ack.createdId
                ? { path: ack.createdId }
                : { error: ack.error ?? t("The board could not be exported.") },
            ),
          );
        }}
      >
        <option value="">{state.busy ? t("Exporting…") : t("Export")}</option>
        {EXPORTS.map(([format, label]) => (
          <option key={format} value={format}>
            {t(label)}
          </option>
        ))}
      </select>
      {state.path && (
        <button
          type="button"
          className="cad-export-note muted"
          title={t("Copy the path")}
          onClick={() => void navigator.clipboard.writeText(state.path ?? "")}
        >
          {t("Saved to {path}", { path: state.path })}
        </button>
      )}
      {state.error && <span className="inline-error cad-export-note">{state.error}</span>}
    </>
  );
}

const CATEGORY: Record<NonNullable<BoardIssue["category"]>, string> = {
  drc: "DRC",
  erc: "ERC",
  schematic: msg("Schematic"),
  other: "",
};

function Issues({
  view,
  onPick,
  owner,
}: {
  view: BoardView;
  onPick: (pick: BoardPick) => void;
  owner: boolean;
}) {
  const { request } = useStore();
  const [kicad, setKicad] = useState<{ busy?: boolean; issues?: BoardIssue[]; error?: string }>({});
  const issues = [...view.issues, ...(kicad.issues ?? [])].sort((a, b) =>
    a.level === b.level ? 0 : a.level === "error" ? -1 : 1,
  );
  const check = owner && (
    <div className="pcb-actions">
      <button
        type="button"
        className="button button-secondary"
        disabled={kicad.busy}
        title={t("Exports the board as a KiCad project and runs KiCad's own DRC and ERC on it")}
        onClick={() => {
          setKicad({ busy: true });
          void request({ type: "board_kicad_check", designId: view.designId }).then((ack) =>
            setKicad(
              ack.ok
                ? { issues: ack.kicadIssues ?? [] }
                : { error: ack.error ?? t("KiCad could not check the board.") },
            ),
          );
        }}
      >
        {kicad.busy ? t("KiCad is checking…") : t("Check with KiCad")}
      </button>
      {kicad.issues?.length === 0 && <span className="muted">{t("KiCad found nothing.")}</span>}
      {kicad.error && <span className="inline-error">{kicad.error}</span>}
    </div>
  );
  if (issues.length === 0)
    return (
      <>
        <p className="muted">{t("No problems found.")}</p>
        {check}
      </>
    );
  return (
    <>
      {check}
      <ul className="pcb-issues">
        {issues.map((issue, i) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: the same message may come twice.
            key={i}
            data-level={issue.level}
          >
            <button
              type="button"
              className="pcb-link"
              disabled={!issue.refs?.[0]}
              onClick={() => issue.refs?.[0] && onPick({ kind: "part", name: issue.refs[0] })}
            >
              {issue.category && CATEGORY[issue.category] ? (
                <span className="pcb-issue-kind">{t(CATEGORY[issue.category])}</span>
              ) : null}
              {issue.message}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** One board and its live session. */
export function BoardPane({ summary, extra }: { summary: DesignSummary; extra?: ReactNode }) {
  const { request, workspace } = useStore();
  const designId = summary.id;
  const [view, setView] = useState<BoardView>();
  const [detail, setDetail] = useState<DesignDetail>();
  const [tab, setTab] = useState<Tab>(readTab);
  const [pick, setPick] = useState<BoardPick>();
  const [wiring, setWiring] = useState(false);
  const [wireFrom, setWireFrom] = useState<{ part: string; pin: string }>();
  const [netName, setNetName] = useState("GND");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [side, setSide] = useState<"inspector" | "history" | "issues" | "comments">("inspector");
  /** Comment mode: the next click on the drawing starts a comment pinned to what it hit. */
  const [commenting, setCommenting] = useState(false);
  const [draft, setDraft] = useState<{
    point: Pt;
    view: "schematic" | "pcb";
    target: CommentTarget;
    text: string;
  }>();
  const [selectedComment, setSelectedComment] = useState<string>();
  const { comments } = useDesignComments(summary);
  const clicked = useRef<Pt>({ x: 0, y: 0 });
  const [flash, setFlash] = useState<Flash>();
  /** A simulation shown on the board, until it is turned off or the board changes. */
  const [flow, setFlow] = useState<Flow>();
  const [stepsOpen, setStepsOpen] = useState(true);
  const [name, setName] = useState(summary.name);
  const viewer = workspace?.team.me.role === "viewer";
  const mine = summary.ownerUserId === workspace?.team.me.userId;
  const editable = !viewer;
  const model = useMemo(() => (view ? boardModel(view.circuit) : undefined), [view]);
  const shown = useRef<{ revision: number; model?: ReturnType<typeof boardModel> }>({ revision: -1 });

  useEffect(() => setName(summary.name), [summary.name]);
  // A simulation belongs to the revision it ran on; a newer board turns its flow off.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the revision is the reason.
  useEffect(() => setFlow(undefined), [summary.revision]);

  /** Shows a newer view; an agent's revision lights what it changed and moves the cursor there. */
  const present = useCallback((next: BoardView, latest?: DesignDetail) => {
    const before = shown.current;
    if (next.revision < before.revision) return;
    const nextModel = boardModel(next.circuit);
    const byAgent = latest?.revisions.find((r) => r.revision === next.revision)?.source === "agent";
    if (byAgent && before.model && next.revision > before.revision) {
      const changed = changedBetween(before.model, nextModel);
      if (changed.parts.length > 0 || changed.traces.length > 0)
        setFlash({ ...changed, ...(changed.focus ? { cursor: changed.focus } : {}), key: next.revision });
    }
    shown.current = { revision: next.revision, model: nextModel };
    setView(next);
  }, []);

  // The latest revision, whenever the board moves on: a hand edit elsewhere, or the agent's step.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a newer revision is the reason to read again.
  useEffect(() => {
    let current = true;
    void Promise.all([
      request({ type: "board_view", designId }),
      request({ type: "design_read", designId }),
    ]).then(([viewAck, detailAck]) => {
      if (!current) return;
      if (detailAck.ok && detailAck.design) setDetail(detailAck.design);
      if (viewAck.ok && viewAck.boardView) present(viewAck.boardView, detailAck.design);
      else setError(viewAck.error ?? t("The board could not be opened."));
    });
    return () => {
      current = false;
    };
  }, [designId, summary.revision, request, present]);

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(
      () => setFlash((f) => (f?.key === flash.key ? { ...f, parts: [], traces: [] } : f)),
      1_800,
    );
    return () => clearTimeout(timer);
  }, [flash]);

  const edit = useCallback(
    async (ops: BoardOp[], summaryText: string) => {
      if (!view) return;
      setBusy(true);
      setError(undefined);
      const ack = await request({
        type: "board_edit",
        designId,
        ops,
        baseRevision: view.revision,
        summary: summaryText,
      });
      setBusy(false);
      if (ack.design) setDetail(ack.design);
      if (ack.boardView) present(ack.boardView);
      if (!ack.ok) setError(ack.error ?? t("The change could not be made."));
      else if (ack.designConflict)
        setError(t("The board changed somewhere else; here is the newer one. Try again."));
    },
    [designId, request, view, present],
  );

  const choose = (next: BoardPick | undefined) => {
    if (commenting) {
      const target: CommentTarget =
        next?.kind === "part"
          ? { kind: "part", ref: next.name }
          : next?.kind === "pin"
            ? { kind: "pin", ref: `${next.part}.${next.pin}` }
            : next?.kind === "trace"
              ? { kind: "trace", ref: next.id }
              : next?.kind === "net"
                ? { kind: "net", ref: next.name }
                : { kind: "board", ref: "" };
      setDraft({ point: clicked.current, view: tab === "schematic" ? "schematic" : "pcb", target, text: "" });
      setSide("comments");
      return;
    }
    if (wiring && next?.kind === "pin") {
      if (!wireFrom) {
        setWireFrom({ part: next.part, pin: next.pin });
        return;
      }
      if (wireFrom.part === next.part && wireFrom.pin === next.pin) return;
      void edit(
        [
          {
            op: "connect",
            from: pinSelector(wireFrom.part, wireFrom.pin),
            to: pinSelector(next.part, next.pin),
          },
        ],
        t("Connected {from} to {to}", {
          from: `${wireFrom.part}.${wireFrom.pin}`,
          to: `${next.part}.${next.pin}`,
        }),
      );
      setWireFrom(undefined);
      return;
    }
    setPick(next);
    if (next) setSide("inspector");
  };

  /**
   * A part let go somewhere else. tscircuit places every part that has no place of its own, so the others
   * are pinned where they are first: moving one part by hand moves only that part.
   */
  const onMove = (part: string, x: number, y: number) => {
    if (!view || !model) return;
    const where = tab === "schematic" ? "schematic" : "pcb";
    const [xKey, yKey] = where === "pcb" ? ["pcbX", "pcbY"] : ["schX", "schY"];
    const placed = new Set(
      view.source.elements
        .filter((e) => e.props[xKey] !== undefined && e.props[yKey] !== undefined)
        .map((e) => String(e.props.name)),
    );
    const others =
      where === "pcb"
        ? model.parts.map((p) => ({ name: p.name, x: p.x, y: p.y }))
        : model.schematic.parts.map((p) => ({ name: p.name, x: p.x, y: p.y }));
    const pins: BoardOp[] = others
      .filter((p) => p.name !== part && !placed.has(p.name))
      .map((p) => ({ op: "move", target: p.name, view: where, x: p.x, y: p.y }));
    void edit([...pins, { op: "move", target: part, view: where, x, y }], t("Moved {name}", { name: part }));
  };

  // Delete removes the picked part, R turns it; Escape stops wiring.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable))
        return;
      if (event.key === "Escape") {
        setWiring(false);
        setWireFrom(undefined);
        return;
      }
      if (!editable || pick?.kind !== "part") return;
      const part = model?.parts.find((p) => p.name === pick.name);
      if (event.key === "Delete")
        void edit([{ op: "remove", target: pick.name }], t("Removed {name}", { name: pick.name }));
      if ((event.key === "r" || event.key === "R") && part)
        void edit(
          [
            {
              op: "move",
              target: pick.name,
              view: "pcb",
              x: part.x,
              y: part.y,
              rotation: (part.rotation + 90) % 360,
            },
          ],
          t("Turned {name}", { name: pick.name }),
        );
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [editable, pick, model, edit]);

  const steps: AgentStep[] = (detail?.revisions ?? [])
    .filter((r) => r.source === "agent")
    .slice(0, 30)
    .reverse()
    .map((r) => ({ id: String(r.revision), label: r.summary, state: "done", at: Date.parse(r.at) }));
  const errors = view?.issues.filter((i) => i.level === "error").length ?? 0;
  const warnings = (view?.issues.length ?? 0) - errors;

  const rename = () => {
    const next = name.trim();
    if (!next || next === summary.name) return setName(summary.name);
    void request({ type: "design_set", designId, name: next }).then((ack) => {
      if (!ack.ok) setError(ack.error ?? t("The name could not be changed."));
    });
  };

  const restore = (revision: number) =>
    void request({ type: "design_restore", designId, revision }).then((ack) => {
      if (!ack.ok) setError(ack.error ?? t("That revision could not be brought back."));
      else if (ack.design) setDetail(ack.design);
    });

  const canvasProps = model && {
    model,
    picked: pick,
    onPick: choose,
    onMove,
    wiring,
    ...(wireFrom ? { wireFrom } : {}),
    ...(flash ? { flash } : {}),
    // While commenting a click only picks: nothing is dragged.
    editable: editable && !commenting,
    pins: tab === "3d" || tab === "sim" ? [] : commentSpots(comments, model, tab),
    ...(selectedComment ? { selectedComment } : {}),
    onComment: (id: string) => {
      setSelectedComment(id);
      setSide("comments");
    },
    ...(commenting
      ? {
          onPoint: (at: Pt) => {
            clicked.current = at;
          },
        }
      : {}),
  };

  const saveDraft = () => {
    if (!draft?.text.trim()) return;
    void request({
      type: "design_comment_add",
      designId,
      anchor: { point: [draft.point.x, draft.point.y, 0], view: draft.view, target: draft.target },
      text: draft.text.trim(),
    }).then((ack) => {
      if (!ack.ok) return setError(ack.error ?? t("The comment could not be saved."));
      setDraft(undefined);
      setCommenting(false);
      if (ack.createdId) setSelectedComment(ack.createdId);
    });
  };

  return (
    <div className="cad-pane pcb-pane">
      <header className="cad-toolbar">
        <input
          className="cad-name"
          aria-label={t("Board name")}
          value={name}
          disabled={viewer}
          onChange={(event) => setName(event.target.value)}
          onBlur={rename}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") setName(summary.name);
          }}
        />
        <span className={`cad-save cad-save-${busy ? "saving" : view ? "saved" : "loading"}`}>
          {busy ? t("Saving…") : view ? t("Saved") : t("Opening…")}
          {summary.revision > 0 ? ` · ${t("revision {n}", { n: summary.revision })}` : ""}
          {view ? ` · ${t("{ms} ms", { ms: view.ms })}` : ""}
        </span>
        <div className="pcb-tabs" role="tablist" aria-label={t("Views")}>
          {TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className="pcb-tab"
              onClick={() => {
                setTab(id);
                try {
                  localStorage.setItem(TAB_KEY, id);
                } catch {
                  // The tab is remembered only where storage works.
                }
              }}
            >
              {t(label)}
            </button>
          ))}
        </div>
        <span className="cad-spacer" />
        {editable && (
          <>
            <AddPart
              disabled={!view || busy}
              onAdd={(element, label) =>
                void edit([{ op: "add", element }], t("Added {part}", { part: label }))
              }
            />
            <button
              type="button"
              className={`button ${wiring ? "button-primary" : "button-secondary"}`}
              aria-pressed={wiring}
              title={t("Click two pins to connect them; Escape stops")}
              onClick={() => {
                setWiring((on) => !on);
                setWireFrom(undefined);
              }}
            >
              {wiring ? t("Done wiring") : t("Wire")}
            </button>
          </>
        )}
        {!viewer && (
          <button
            type="button"
            className={`button ${commenting ? "button-primary" : "button-secondary"}`}
            aria-pressed={commenting}
            title={t("Click a part, pin, trace or the board to pin a comment there")}
            onClick={() => {
              setCommenting((on) => !on);
              setWiring(false);
              setDraft(undefined);
            }}
          >
            {commenting ? t("Done commenting") : t("Comment")}
          </button>
        )}
        <button
          type="button"
          className="button button-secondary"
          aria-expanded={side === "comments"}
          onClick={() => setSide((s) => (s === "comments" ? "inspector" : "comments"))}
        >
          {t("Comments")}
          {summary.openComments > 0 ? ` (${summary.openComments})` : ""}
        </button>
        <button
          type="button"
          className="button button-secondary"
          aria-expanded={side === "issues"}
          onClick={() => setSide((s) => (s === "issues" ? "inspector" : "issues"))}
        >
          {errors > 0
            ? t("Problems ({n})", { n: errors })
            : warnings > 0
              ? t("Warnings ({n})", { n: warnings })
              : t("No problems")}
        </button>
        {workspace?.team.me.role === "owner" && <BoardExport designId={designId} disabled={!view} />}
        {mine && (
          <label className="cad-share">
            <input
              type="checkbox"
              checked={summary.sharing === "team"}
              onChange={(event) =>
                void request({
                  type: "design_set",
                  designId,
                  sharing: event.target.checked ? "team" : "private",
                }).then((ack) => {
                  if (!ack.ok) setError(ack.error ?? t("Sharing could not be changed."));
                })
              }
            />
            {t("Shared with the team")}
          </label>
        )}
        <button
          type="button"
          className="button button-secondary"
          aria-expanded={side === "history"}
          onClick={() => setSide((s) => (s === "history" ? "inspector" : "history"))}
        >
          {t("History")}
        </button>
        {extra}
      </header>
      {wiring && (
        <div className="pcb-wirebar">
          {wireFrom ? (
            <>
              <span>
                {t("From {pin}: click the other pin, or connect it to a net:", {
                  pin: `${wireFrom.part}.${wireFrom.pin}`,
                })}
              </span>
              <input
                aria-label={t("Net name")}
                value={netName}
                onChange={(event) => setNetName(event.target.value.replace(/[^A-Za-z0-9_+\-.]/g, ""))}
              />
              <button
                type="button"
                className="button button-secondary"
                disabled={!netName}
                onClick={() => {
                  void edit(
                    [{ op: "connect", from: pinSelector(wireFrom.part, wireFrom.pin), to: `net.${netName}` }],
                    t("Connected {from} to {to}", { from: `${wireFrom.part}.${wireFrom.pin}`, to: netName }),
                  );
                  setWireFrom(undefined);
                }}
              >
                {t("Connect to net")}
              </button>
            </>
          ) : (
            <span>{t("Click the pin the connection starts from.")}</span>
          )}
        </div>
      )}
      {error && <p className="inline-error cad-error">{error}</p>}
      <div className="cad-body">
        <div className="cad-stage pcb-stage">
          {!view || !canvasProps ? (
            <p className="muted pcb-empty">{t("Opening the board…")}</p>
          ) : tab === "pcb" ? (
            <>
              <BoardCanvas {...canvasProps} {...(flow ? { flow } : {})} />
              {flow && (
                <button
                  type="button"
                  className="button button-secondary pcb-flow-off"
                  onClick={() => setFlow(undefined)}
                >
                  {t("Hide the flow")}
                </button>
              )}
            </>
          ) : tab === "sim" ? (
            <div className="pcb-sim-scroll">
              <SimulationPanel
                designId={designId}
                model={canvasProps.model}
                onFlow={(next) => {
                  setFlow(next);
                  if (next) setTab("pcb");
                }}
              />
            </div>
          ) : tab === "schematic" ? (
            <SchematicCanvas {...canvasProps} svg={view.schematicSvg} />
          ) : (
            <Suspense fallback={<p className="muted pcb-empty">{t("Building the 3D view…")}</p>}>
              <Board3D designId={designId} revision={view.revision} />
            </Suspense>
          )}
          {view && view.source.elements.length === 0 && (tab === "pcb" || tab === "schematic") && (
            <p className="pcb-hint muted">
              {t("An empty board. Add a part from the list above, or ask the agent to draw the circuit.")}
            </p>
          )}
          <StepsStrip steps={steps} open={stepsOpen} onToggle={() => setStepsOpen((open) => !open)} />
        </div>
        {side === "history" && (
          <aside className="cad-side" aria-label={t("Revisions")}>
            <HistoryList design={detail} onRestore={restore} />
          </aside>
        )}
        {side === "comments" && (
          <aside className="cad-side" aria-label={t("Comments")}>
            {draft && (
              <form
                className="pcb-draft"
                onSubmit={(event) => {
                  event.preventDefault();
                  saveDraft();
                }}
              >
                <strong>
                  {draft.target.kind === "board"
                    ? t("A comment on the board")
                    : t("A comment on {what}", { what: draft.target.ref })}
                </strong>
                <textarea
                  // biome-ignore lint/a11y/noAutofocus: the comment was just asked for by a click.
                  autoFocus
                  rows={3}
                  aria-label={t("Comment")}
                  placeholder={t("What should change here?")}
                  value={draft.text}
                  onChange={(event) => setDraft({ ...draft, text: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) saveDraft();
                    if (event.key === "Escape") setDraft(undefined);
                  }}
                />
                <div className="pcb-actions">
                  <button type="submit" className="button button-primary" disabled={!draft.text.trim()}>
                    {t("Pin the comment")}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary"
                    onClick={() => setDraft(undefined)}
                  >
                    {t("Cancel")}
                  </button>
                </div>
              </form>
            )}
            <CommentList
              summary={summary}
              comments={comments}
              selected={selectedComment}
              onSelect={setSelectedComment}
            />
          </aside>
        )}
        {side === "issues" && view && (
          <aside className="cad-side" aria-label={t("Problems")}>
            <Issues view={view} onPick={choose} owner={workspace?.team.me.role === "owner"} />
          </aside>
        )}
        {side === "inspector" && view && pick && (
          <aside className="cad-side" aria-label={t("Inspector")}>
            <Inspector
              view={view}
              pick={pick}
              editable={editable}
              onEdit={(ops, text) => void edit(ops, text)}
              onWire={(from) => {
                setWiring(true);
                setWireFrom(from);
              }}
              onPick={choose}
            />
          </aside>
        )}
      </div>
    </div>
  );
}
