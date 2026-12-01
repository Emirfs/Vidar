# How does a board get simulated?

A board is simulated with ngspice, the open-source SPICE simulator, built as WebAssembly
(`eecircuit-engine`, ngspice under BSD-3). It runs inside the board compiler's worker on the service
(`board-worker.ts`): started once, then one circuit at a time. Nothing is downloaded and no window is
needed, so the agent simulates exactly as the pane does.

## From board to netlist

SPICE wants a netlist: one line per part, naming the nodes its pins sit on. `buildNetlist` (`board-sim.ts`)
writes it from the board's compiled Circuit JSON.

**Nodes are nets.** Every pin tscircuit connected shares a connectivity key, and a named net gives the
key its name. So nodes read `vin`, `v5`, `net4`, and a net called GND (or VSS, AGND…) is SPICE's ground,
`0`. A board without a ground net is refused, saying so.

**Parts become models:**

| Part | How SPICE sees it |
| --- | --- |
| Resistors, capacitors, inductors | Their values, as tscircuit already normalised them (330 Ω is `330`, 10 µF `1e-05`). |
| LEDs | A diode model per colour, so a red one drops about 1.9 V and a blue one about 3 V. |
| Diodes, transistors, MOSFETs | Generic models. |
| Switches and buttons | 0.05 Ω when listed as closed, 1 GΩ otherwise; a button's pins 1–2 and 3–4 are joined inside. |
| Voltage sources and batteries | Sources. |
| Chips | Only the ones with a model. Common linear regulators (AMS1117-x.x, 78xx, MCP1700…) are a behavioural model: the output is the input minus the dropout, at most the rated voltage, and the output's current is drawn from the input. Other chips are left out, and the result says so. |
| Connectors | Pads. |

**Supplies.** A board's power usually comes in through a connector, which SPICE cannot see. So a
simulation names its **supplies**: a net and its volts, such as VIN at 9 V. For transient and AC analysis
it may also name a **signal** on a net: a step, a pulse or a sine.

**Analyses:**
- `.op`: the DC operating point;
- `.dc`: one supply swept;
- `.ac`: decades of frequency;
- `.tran`: time.

The netlist also asks ngspice to save every part's current (`@rr1[i]`, `@dd1[id]`).

## From ngspice back to the board

ngspice answers with vectors: `v(v5)`, `i(@rr1[i])`, `time`. `readResult` turns them back into the
board's words (`SimulationResult` in the protocol).

**Operating point:**
- each net's voltage;
- each part's current, positive into its first pin (pin1, anode, collector, drain);
- each part's power;
- what each supply gives.

**Sweeps over time, frequency or volts:** each net's voltage and each part's current as a signal over the
axis. AC also gives each signal's phase. A long run is thinned to about 600 points.

## Seeing it

The pane's **Simulation** tab (`PcbSimulation.tsx`) sets up a run:
- the analysis;
- supplies on the board's nets;
- a signal;
- the duration or frequencies;
- which switches are pressed.

It then shows the result. An operating point comes out as tables. Other analyses come out as a chart,
with a checkbox per net and part to plot it: these are the **probes**. Dashed lines are currents.

**Show the flow on the board** draws the result on the layout (`BoardCanvas` with `flow`):
- each net's copper is coloured by its voltage, from blue at the lowest to red at the highest;
- named nets and parts are labelled with their volts and milliamps;
- dashes run along each trace in the direction its current goes, faster for more current
  (`traceDirection`: current leaving a part runs along the trace away from it).

After a transient run, a slider picks the moment shown.

## The agent

`pcb_simulate` takes the same setup and answers in text (`describeResult`):
- an operating point as lists of volts, amps and watts;
- a sweep as each signal's range and its end value;
- plus a chart of the signals (`plotSvg`, rendered to PNG), so the model sees the shape of a transient
  too.

## Checks beside simulation

Every compile also runs tscircuit's design rule checks (`@tscircuit/checks`: clearances, overlaps, parts
and traces off the board, unrouted pins) and cockpit's own electrical rules (`board-checks.ts`):
- an LED with nothing in series to limit its current;
- a polarized capacitor in backwards;
- a supply net joined to ground.

Each problem says whether it is a design rule (DRC), an electrical rule (ERC) or a drawing matter.
