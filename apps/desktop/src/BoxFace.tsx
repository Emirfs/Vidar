/**
 * A box's face: the same face its bot and its chat wear (`Face`, with the antenna every teammate has), in
 * the box's colour, its mood read from the board (`boxMood`): awake while online, busy while its bot or a
 * firmware update works, failed while a fault is active, offline while the board is silent. A soft ring
 * goes out each time the board says something. Styled in `styles/faces.css`.
 */
import type { DeviceSummary } from "@vidar/protocol";
import { type BoxMood, boxMood } from "./boxBoard.ts";
import { useDeviceHue } from "./DeviceIdentity.tsx";
import { Face, type FaceSize, type Mood } from "./Face.tsx";
import { useStore } from "./store.tsx";

const MOOD: Record<BoxMood, Mood> = { on: "awake", work: "busy", fault: "failed", off: "offline" };

export function BoxFace({
  hue,
  mood,
  seed,
  size = "medium",
  beat,
}: {
  hue: number;
  mood: BoxMood;
  /** The box's id: its blink and its antenna's tip are picked by it. */
  seed: string;
  size?: FaceSize;
  /** Changes each time the board says something: the ring goes out once per change. */
  beat?: string;
}) {
  return (
    <span className="box-face" aria-hidden="true">
      <Face hue={hue} mood={MOOD[mood]} seed={seed} size={size} />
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
  size?: FaceSize;
  mood?: BoxMood;
}) {
  const hue = useDeviceHue(device.id);
  const beat = useBeat(device.id);
  return <BoxFace hue={hue} mood={mood ?? boxMood(device)} seed={device.id} size={size} beat={beat} />;
}
