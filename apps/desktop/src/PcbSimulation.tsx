/**
 * The board pane's simulation tab (ADR 0027, phase 4): what to simulate (an analysis, the supplies on the
 * board's nets, a signal, which switches are pressed), ngspice's answer as tables or a chart of the
 * probed nets and parts, and a button that shows the operating point (or a moment of a transient run) on
 * the board as colours and moving current.
 */
import type { BoardSignal, BoardSupply, SimulationResult, SimulationSetup } from "@cockpit/protocol";
import { useMemo, useState } from "react";
import { msg, t } from "./i18n.tsx";
import { type Flow, siText } from "./PcbCanvas.tsx";
import type { BoardModel } from "./pcbView.ts";
import { useStore } from "./store.tsx";

const ANALYSES: readonly [SimulationSetup["analysis"], string][] = [
  ["op", msg("Operating point (DC)")],
  ["tran", msg("Over time (transient)")],
  ["ac", msg("Frequency response (AC)")],
  ["dc", msg("DC sweep")],
];

const COLORS = ["#2b6de0", "#e0542b", "#1f9d55", "#a24bd6", "#d69a00", "#0aa3a3", "#c2185b", "#5d6d7e"];
const GROUND = /^(gnd|agnd|dgnd|pgnd|vss|0|ground)$/i;

/** A number field that keeps what is typed until it reads as a number. */
function NumberField({
  label,
  value,
  onChange,
  unit,
}: {
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  unit: string;
}) {
  return (
    <label className="sim-field">
      <span>{label}</span>
      <input
        inputMode="decimal"
        defaultValue={value === undefined ? "" : String(value)}
        onChange={(event) => {
          const text = event.target.value.trim().replace(",", ".");
          const parsed = text === "" ? undefined : Number(text);
          if (parsed === undefined || Number.isFinite(parsed)) onChange(parsed);
        }}
      />
      <span className="muted">{unit}</span>
    </label>
  );
}

/** A chart of the probed signals over time, frequency or the sweep. */
function Chart({ result, shown }: { result: SimulationResult; shown: Set<string> }) {
  const xs = result.x?.values ?? [];
  const signals = result.signals.filter((s) => shown.has(`${s.kind}:${s.ref}`));
  const log = result.x?.unit === "Hz";
  const W = 640;
  const H = 300;
  const pad = { l: 64, r: 64, t: 12, b: 34 };
  const fx = (x: number) => (log ? Math.log10(Math.max(x, 1e-12)) : x);
  const x0 = fx(xs[0] ?? 0);
  const x1 = fx(xs.at(-1) ?? 1);
  const sx = (x: number) => pad.l + ((fx(x) - x0) / (x1 - x0 || 1)) * (W - pad.l - pad.r);
  const span = (kind: "voltage" | "current") => {
    const all = signals.filter((s) => s.kind === kind).flatMap((s) => s.values);
    if (all.length === 0) return undefined;
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    const m = (hi - lo || Math.abs(hi) || 1) * 0.08;
    return { lo: lo - m, hi: hi + m };
  };
  const spans = { voltage: span("voltage"), current: span("current") };
  const sy = (kind: "voltage" | "current", v: number) => {
    const r = spans[kind] ?? { lo: 0, hi: 1 };
    return pad.t + (H - pad.t - pad.b) * (1 - (v - r.lo) / (r.hi - r.lo));
  };
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  if (signals.length === 0) return <p className="muted">{t("Pick nets or parts below to plot them.")}</p>;
  return (
    <svg className="sim-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("Simulation chart")}>
      <rect x={pad.l} y={pad.t} width={W - pad.l - pad.r} height={H - pad.t - pad.b} className="sim-frame" />
      {ticks.map((f) => {
        const y = pad.t + (H - pad.t - pad.b) * f;
        const x = pad.l + (W - pad.l - pad.r) * f;
        const xValue = log
          ? 10 ** (x0 + (x1 - x0) * f)
          : (xs[0] ?? 0) + ((xs.at(-1) ?? 0) - (xs[0] ?? 0)) * f;
        return (
          <g key={f} className="sim-grid">
            <line className="sim-grid-line" x1={pad.l} x2={W - pad.r} y1={y} y2={y} />
            {spans.voltage && (
              <text className="sim-grid-text" x={pad.l - 6} y={y + 4} textAnchor="end">
                {siText(spans.voltage.hi - (spans.voltage.hi - spans.voltage.lo) * f, "V")}
              </text>
            )}
            {spans.current && (
              <text className="sim-grid-text" x={W - pad.r + 6} y={y + 4}>
                {siText(spans.current.hi - (spans.current.hi - spans.current.lo) * f, "A")}
              </text>
            )}
            <text className="sim-grid-text" x={x} y={H - 10} textAnchor="middle">
              {siText(xValue, result.x?.unit ?? "")}
            </text>
          </g>
        );
      })}
      {signals.map((s) => {
        const index = result.signals.indexOf(s);
        return (
          <polyline
            key={`${s.kind}:${s.ref}`}
            className="sim-line"
            data-current={s.kind === "current" || undefined}
            stroke={COLORS[index % COLORS.length]}
            points={s.values
              .map((v, i) => `${sx(xs[i] ?? 0).toFixed(1)},${sy(s.kind, v).toFixed(1)}`)
              .join(" ")}
          />
        );
      })}
    </svg>
  );
}

export function SimulationPanel({
  designId,
  model,
  onFlow,
}: {
  designId: string;
  model: BoardModel;
  /** Shows a moment of the result on the board, or nothing. */
  onFlow: (flow: Flow | undefined) => void;
}) {
  const { request } = useStore();
  const nets = useMemo(
    () => [...new Set([...model.nets.keys(), ...model.pads.flatMap((p) => (p.net ? [p.net] : []))])].sort(),
    [model],
  );
  const power = nets.filter((n) => !GROUND.test(n) && !/^Net\d+$/.test(n));
  const switches = model.parts.filter((p) => /switch|button/.test(p.ftype)).map((p) => p.name);
  const [analysis, setAnalysis] = useState<SimulationSetup["analysis"]>("op");
  /** The net the board's power most likely comes in on: VIN, VCC or a battery, else the first named one. */
  const input = power.find((n) => /in|vcc|bat/i.test(n)) ?? power[0];
  const [supplies, setSupplies] = useState<BoardSupply[]>(() => (input ? [{ net: input, voltage: 9 }] : []));
  const [signal, setSignal] = useState<BoardSignal>({ net: input ?? "", kind: "step", amplitude: 9 });
  const [stop, setStop] = useState<number | undefined>(0.002);
  const [from, setFrom] = useState<number | undefined>(10);
  const [to, setTo] = useState<number | undefined>(1e6);
  const [sweep, setSweep] = useState({ start: 0, end: 12, increment: 0.25 });
  const [closed, setClosed] = useState<string[]>([]);
  const [result, setResult] = useState<SimulationResult>();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const [shown, setShown] = useState<Set<string>>(new Set());
  const [moment, setMoment] = useState(1);
  const [showNetlist, setShowNetlist] = useState(false);

  const usesSignal = analysis === "tran" || analysis === "ac";
  const setup = (): SimulationSetup => ({
    analysis,
    ...(analysis === "tran" && signal.net
      ? { supplies: supplies.filter((s) => s.net !== signal.net), signal }
      : analysis === "ac" && signal.net
        ? { supplies: supplies.filter((s) => s.net !== signal.net), signal }
        : { supplies }),
    ...(analysis === "tran" && stop ? { stop } : {}),
    ...(analysis === "ac" ? { ...(from ? { from } : {}), ...(to ? { to } : {}) } : {}),
    ...(analysis === "dc" && supplies[0] ? { sweep: { net: supplies[0].net, ...sweep } } : {}),
    ...(closed.length > 0 ? { closed } : {}),
  });

  const run = () => {
    setRunning(true);
    setError(undefined);
    onFlow(undefined);
    void request({ type: "board_simulate", designId, setup: setup() }).then((ack) => {
      setRunning(false);
      if (!ack.ok || !ack.boardSimulation) return setError(ack.error ?? t("The simulation did not run."));
      const next = ack.boardSimulation;
      setResult(next);
      setMoment(1);
      // Named nets' voltages are plotted at first; currents on demand.
      setShown(
        new Set(
          next.signals
            .filter((s) => s.kind === "voltage" && !/^Net\d+$/.test(s.ref))
            .map((s) => `voltage:${s.ref}`),
        ),
      );
    });
  };

  /** The result at one moment, as the board shows it. */
  const flowAt = (fraction: number): Flow | undefined => {
    if (!result) return undefined;
    if (result.analysis === "op") return { voltages: result.voltages, currents: result.currents };
    if (result.analysis !== "tran") return undefined;
    const index = Math.round(fraction * Math.max(0, (result.x?.values.length ?? 1) - 1));
    const voltages: Record<string, number> = { GND: 0 };
    const currents: Record<string, number> = {};
    for (const s of result.signals) {
      const value = s.values[index];
      if (value === undefined) continue;
      if (s.kind === "voltage") voltages[s.ref] = value;
      else if (!s.ref.startsWith("supply ")) currents[s.ref] = value;
    }
    return { voltages, currents };
  };

  return (
    <div className="sim-panel">
      <form
        className="sim-setup"
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <label className="sim-field">
          <span>{t("Analysis")}</span>
          <select
            value={analysis}
            onChange={(event) => setAnalysis(event.target.value as SimulationSetup["analysis"])}
          >
            {ANALYSES.map(([id, label]) => (
              <option key={id} value={id}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="sim-group">
          <legend>{t("Supplies")}</legend>
          {supplies.map((supply, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a supply row is its place in the list while it is edited.
            <div key={index} className="sim-row">
              <select
                aria-label={t("Net")}
                value={supply.net}
                onChange={(event) =>
                  setSupplies(supplies.map((s, i) => (i === index ? { ...s, net: event.target.value } : s)))
                }
              >
                {power.map((net) => (
                  <option key={net}>{net}</option>
                ))}
              </select>
              <NumberField
                label=""
                unit="V"
                value={supply.voltage}
                onChange={(voltage) =>
                  voltage !== undefined &&
                  setSupplies(supplies.map((s, i) => (i === index ? { ...s, voltage } : s)))
                }
              />
              <button
                type="button"
                className="button button-secondary"
                onClick={() => setSupplies(supplies.filter((_, i) => i !== index))}
              >
                {t("Remove")}
              </button>
            </div>
          ))}
          {power.length > 0 && (
            <button
              type="button"
              className="button button-secondary"
              onClick={() => setSupplies([...supplies, { net: power[0] as string, voltage: 5 }])}
            >
              {t("Add a supply")}
            </button>
          )}
        </fieldset>
        {usesSignal && (
          <fieldset className="sim-group">
            <legend>{t("Signal")}</legend>
            <div className="sim-row">
              <select
                aria-label={t("Net")}
                value={signal.net}
                onChange={(event) => setSignal({ ...signal, net: event.target.value })}
              >
                {power.map((net) => (
                  <option key={net}>{net}</option>
                ))}
              </select>
              <select
                aria-label={t("Shape")}
                value={signal.kind}
                onChange={(event) =>
                  setSignal({ ...signal, kind: event.target.value as BoardSignal["kind"] })
                }
              >
                <option value="step">{t("Step")}</option>
                <option value="pulse">{t("Pulse")}</option>
                <option value="sine">{t("Sine")}</option>
              </select>
            </div>
            <div className="sim-row">
              <NumberField
                label={t("Size")}
                unit="V"
                value={signal.amplitude}
                onChange={(amplitude) => amplitude !== undefined && setSignal({ ...signal, amplitude })}
              />
              <NumberField
                label={t("Offset")}
                unit="V"
                value={signal.offset}
                onChange={(offset) => {
                  const { offset: _old, ...rest } = signal;
                  setSignal(offset === undefined ? rest : { ...rest, offset });
                }}
              />
              {signal.kind !== "step" && (
                <NumberField
                  label={t("Frequency")}
                  unit="Hz"
                  value={signal.frequency}
                  onChange={(frequency) => {
                    const { frequency: _old, ...rest } = signal;
                    setSignal(frequency === undefined ? rest : { ...rest, frequency });
                  }}
                />
              )}
            </div>
          </fieldset>
        )}
        {analysis === "tran" && (
          <NumberField label={t("Duration")} unit="s" value={stop} onChange={setStop} />
        )}
        {analysis === "ac" && (
          <div className="sim-row">
            <NumberField label={t("From")} unit="Hz" value={from} onChange={setFrom} />
            <NumberField label={t("To")} unit="Hz" value={to} onChange={setTo} />
          </div>
        )}
        {analysis === "dc" && (
          <div className="sim-row">
            <NumberField
              label={t("From")}
              unit="V"
              value={sweep.start}
              onChange={(start) => start !== undefined && setSweep({ ...sweep, start })}
            />
            <NumberField
              label={t("To")}
              unit="V"
              value={sweep.end}
              onChange={(end) => end !== undefined && setSweep({ ...sweep, end })}
            />
            <NumberField
              label={t("Step")}
              unit="V"
              value={sweep.increment}
              onChange={(increment) => increment && setSweep({ ...sweep, increment })}
            />
          </div>
        )}
        {switches.length > 0 && (
          <fieldset className="sim-group">
            <legend>{t("Pressed switches")}</legend>
            {switches.map((ref) => (
              <label key={ref} className="cad-share">
                <input
                  type="checkbox"
                  checked={closed.includes(ref)}
                  onChange={(event) =>
                    setClosed(event.target.checked ? [...closed, ref] : closed.filter((r) => r !== ref))
                  }
                />
                {ref}
              </label>
            ))}
          </fieldset>
        )}
        <button type="submit" className="button button-primary" disabled={running}>
          {running ? t("Simulating…") : t("Simulate")}
        </button>
      </form>
      {error && <p className="inline-error">{error}</p>}
      {result && (
        <section className="sim-result" aria-label={t("Simulation result")}>
          <header className="sim-result-head">
            <strong>{t("Result")}</strong>
            <span className="muted">{t("{ms} ms", { ms: result.ms })}</span>
            {(result.analysis === "op" || result.analysis === "tran") && (
              <button type="button" className="button button-primary" onClick={() => onFlow(flowAt(moment))}>
                {t("Show the flow on the board")}
              </button>
            )}
          </header>
          {result.analysis === "tran" && (
            <label className="sim-field">
              <span>{t("Moment")}</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={moment}
                onChange={(event) => {
                  const fraction = Number(event.target.value);
                  setMoment(fraction);
                  onFlow(flowAt(fraction));
                }}
              />
              <span className="muted">{siText((result.x?.values.at(-1) ?? 0) * moment, "s")}</span>
            </label>
          )}
          {result.analysis === "op" ? (
            <div className="sim-tables">
              <table>
                <thead>
                  <tr>
                    <th>{t("Net")}</th>
                    <th>{t("Voltage")}</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(result.voltages)
                    .filter(([net]) => !/^Net\d+$/.test(net))
                    .map(([net, volts]) => (
                      <tr key={net}>
                        <td>{net}</td>
                        <td>{siText(volts, "V")}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
              <table>
                <thead>
                  <tr>
                    <th>{t("Part")}</th>
                    <th>{t("Current")}</th>
                    <th>{t("Power")}</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(result.currents).map(([ref, amps]) => (
                    <tr key={ref}>
                      <td>{ref}</td>
                      <td>{siText(amps, "A")}</td>
                      <td>{siText(result.power[ref] ?? 0, "W")}</td>
                    </tr>
                  ))}
                  {Object.entries(result.supplied).map(([net, amps]) => (
                    <tr key={`supply:${net}`}>
                      <td>{t("Supply {net}", { net })}</td>
                      <td>{siText(amps, "A")}</td>
                      <td>{siText(amps * (result.voltages[net] ?? 0), "W")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <>
              <Chart result={result} shown={shown} />
              <div className="sim-probes">
                {result.signals.map((s, index) => {
                  const key = `${s.kind}:${s.ref}`;
                  return (
                    <label key={key} className="sim-probe" style={{ color: COLORS[index % COLORS.length] }}>
                      <input
                        type="checkbox"
                        checked={shown.has(key)}
                        onChange={(event) => {
                          const next = new Set(shown);
                          if (event.target.checked) next.add(key);
                          else next.delete(key);
                          setShown(next);
                        }}
                      />
                      {s.kind === "voltage" ? `V(${s.ref})` : `I(${s.ref})`}
                    </label>
                  );
                })}
              </div>
            </>
          )}
          {result.notes.length > 0 && (
            <ul className="sim-notes muted">
              {result.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
          <button type="button" className="pcb-link" onClick={() => setShowNetlist((open) => !open)}>
            {showNetlist ? t("Hide the SPICE netlist") : t("Show the SPICE netlist")}
          </button>
          {showNetlist && <pre className="sim-netlist">{result.netlist}</pre>}
        </section>
      )}
    </div>
  );
}
