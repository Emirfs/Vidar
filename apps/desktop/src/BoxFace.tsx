/**
 * A box's face: a small device in the box's colour with a screen, an LED and an antenna. The eyes on its
 * screen carry its state: awake and looking around now and then while it is online, glancing over the work
 * while its bot (or a firmware update) works, worried with a red screen and LED while a fault is active, and
 * asleep while it is offline (eyes closed, LED dark, the antenna drooping, a "z" drifting up). A soft ring
 * goes out each time the board says something. Styled in `styles/faces.css`, beside the bots' `Face`.
 */
import type { DeviceSummary } from "@vidar/protocol";
import { type CSSProperties, useMemo } from "react";
import { type BoxMood, boxMood } from "./boxBoard.ts";
import { useDeviceHue } from "./DeviceIdentity.tsx";
import { blinkBeat } from "./Face.tsx";
import { useStore } from "./store.tsx";

export type BoxFaceSize = "xs" | "small" | "medium" | "large";

export function BoxFace({
  hue,
  mood,
  seed,
  size = "medium",
  beat,
}: {
  hue: number;
  mood: BoxMood;
  /** The box's id: its blink is timed by it, so faces side by side never blink together. */
  seed: string;
  size?: BoxFaceSize;
  /** Changes each time the board says something: the ring goes out once per change. */
  beat?: string;
}) {
  const style = useMemo(() => ({ ...blinkBeat(seed), "--face-hue": hue }) as CSSProperties, [seed, hue]);
  return (
    <span className="box-face" data-size={size} data-mood={mood} style={style} aria-hidden="true">
      <i className="box-face-antenna" />
      <span className="box-face-screen">
        <span className="box-face-eyes">
          <i />
          <i />
        </span>
      </span>
      <i className="box-face-led" />
      {mood === "off" && <i className="box-face-z">z</i>}
      {beat && <span key={beat} className="box-face-ping" />}
    </span>
  );
}

/**
 * A key that changes each time the board says something (an event, a heartbeat, a serial line): empty until
 * it has said anything in this window.
 */
function useBeat(deviceId: string): string {
  const { deviceEvents, deviceSerial } = useStore();
  const event = deviceEvents.get(deviceId)?.at(-1);
  const line = deviceSerial.get(deviceId)?.at(-1);
  return event || line ? `${event?.at ?? ""}|${line?.at ?? ""}|${line?.text.length ?? 0}` : "";
}

/** A device's own face: its colour, its mood (or `mood` while something else is shown), its heartbeat. */
export function DeviceFace({
  device,
  size,
  mood,
}: {
  device: DeviceSummary;
  size?: BoxFaceSize;
  mood?: BoxMood;
}) {
  const hue = useDeviceHue(device.id);
  const beat = useBeat(device.id);
  return <BoxFace hue={hue} mood={mood ?? boxMood(device)} seed={device.id} size={size} beat={beat} />;
}
