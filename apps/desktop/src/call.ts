/**
 * The app's side of a call with a chat's agent. The microphone runs through an AudioWorklet
 * (`public/call-worklet.js`); each block is measured for loudness, resampled to 16 kHz 16-bit PCM and,
 * while the user talks, streamed to the service in quarter-second pieces. Push to talk: talking is while
 * the button is held. Hands-free: a simple energy detector starts an utterance when the sound rises well
 * above the room's noise and ends it after a short silence. Answers arrive as spoken sentences and play
 * back to back; talking over them (barge-in) stops them at once. The words are made by the service on
 * the computer: whisper hears, Windows speaks.
 */
import { CALL_SAMPLE_RATE, type CallState } from "@cockpit/protocol";
import { t } from "./i18n.tsx";
import type { Ack, CallEventMessage, Request } from "./store.tsx";

export type CallMode = "hands-free" | "push";

export interface CallSnapshot {
  /** connecting: asking for the microphone and starting the call · ended: over, see `error`. */
  state: CallState | "connecting" | "ended";
  mode: CallMode;
  /** The user's words are being captured right now. */
  talking: boolean;
  /** An answer is being played. */
  playing: boolean;
  /** Microphone loudness, 0–1, for the meter. */
  level: number;
  /** What whisper heard of the last utterance (pieces while it is long, then all of it). */
  heard: string;
  error?: string;
}

/** Sent while talking, every this many samples (a quarter second). */
const SEND_SAMPLES = CALL_SAMPLE_RATE / 4;
/** Hands-free: how long a pause ends an utterance, and how much sound before the start is kept. */
const END_SILENCE_MS = 800;
const PREROLL_BLOCKS = 8;
/** Hands-free: blocks in a row above the threshold before talking counts as started. */
const START_BLOCKS = 2;
/** The quietest sound counted as speech, whatever the room's noise. */
const MIN_THRESHOLD = 0.012;
/** While an answer plays, its echo must not count as the user talking over it. */
const PLAYING_FACTOR = 2.5;
/** The level meter updates at most this often. */
const LEVEL_EVERY_MS = 100;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export class CallClient {
  readonly chatId: string;
  readonly #request: (request: Request) => Promise<Ack>;
  readonly #context: AudioContext;
  readonly #listeners = new Set<() => void>();
  #unsubscribe: (() => void) | undefined;
  #callId: string | undefined;
  #snapshot: CallSnapshot;
  #stream: MediaStream | undefined;
  #nodes: AudioNode[] = [];
  #closed = false;

  // Capture
  #pending: Int16Array[] = [];
  #pendingSamples = 0;
  #preroll: Float32Array[] = [];
  #noise = MIN_THRESHOLD / 3;
  #loudBlocks = 0;
  #quietMs = 0;
  #resampleAt = 0;
  #lastLevel = 0;
  /** Push to talk: the button is held. */
  #held = false;

  // Playback
  #sources = new Set<AudioBufferSourceNode>();
  #nextStart = 0;
  #decoding: Promise<void> = Promise.resolve();
  /** Bumped by barge-in: audio decoded for an older answer is dropped. */
  #generation = 0;

  /**
   * Call from the click that starts the call: browsers let audio play only after a user gesture.
   * `onCallEvent` is the store's subscription to this window's call events.
   */
  constructor(
    chatId: string,
    request: (request: Request) => Promise<Ack>,
    onCallEvent: (listener: (message: CallEventMessage) => void) => () => void,
  ) {
    this.chatId = chatId;
    this.#request = request;
    this.#context = new AudioContext();
    void this.#context.resume();
    this.#snapshot = {
      state: "connecting",
      mode: "hands-free",
      talking: false,
      playing: false,
      level: 0,
      heard: "",
    };
    this.#unsubscribe = onCallEvent((message) => this.#event(message));
    void this.#start();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly snapshot = (): CallSnapshot => this.#snapshot;

  setMode(mode: CallMode): void {
    if (this.#snapshot.talking) this.#stopTalking();
    this.#update({ mode });
  }

  /** Push to talk: the button went down. */
  press(): void {
    if (this.#snapshot.mode !== "push" || this.#closed) return;
    this.#held = true;
    this.#startTalking();
  }

  /** Push to talk: the button came up. */
  release(): void {
    if (!this.#held) return;
    this.#held = false;
    this.#stopTalking();
  }

  /** Stops the answer being played (also what talking over it does). */
  interrupt(): void {
    if (!this.#snapshot.playing) return;
    this.#stopPlayback();
    if (this.#callId) void this.#request({ type: "call_barge", callId: this.#callId });
  }

  end(): void {
    if (this.#callId && !this.#closed) void this.#request({ type: "call_end", callId: this.#callId });
    this.#close();
  }

  async #start(): Promise<void> {
    if (!window.isSecureContext) {
      this.#fail(
        t("The microphone works only on an HTTPS page: open cockpit through Tailscale or the tunnel."),
      );
      return;
    }
    try {
      this.#stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      await this.#context.audioWorklet.addModule("/call-worklet.js");
    } catch (error) {
      this.#fail(
        t("The microphone is not available: {error}", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return;
    }
    if (this.#closed) {
      this.#close();
      return;
    }
    const source = this.#context.createMediaStreamSource(this.#stream);
    const capture = new AudioWorkletNode(this.#context, "cockpit-capture");
    // The worklet only runs when connected towards the output; a silent gain keeps the mic off the speakers.
    const silent = this.#context.createGain();
    silent.gain.value = 0;
    source.connect(capture).connect(silent).connect(this.#context.destination);
    capture.port.onmessage = (event: MessageEvent<Float32Array>) => this.#block(event.data);
    this.#nodes = [source, capture, silent];

    const ack = await this.#request({ type: "call_start", chatId: this.chatId });
    if (!ack.ok || !ack.createdId) {
      this.#fail(ack.error ?? t("The call could not start."));
      return;
    }
    if (this.#closed) {
      void this.#request({ type: "call_end", callId: ack.createdId });
      return;
    }
    this.#callId = ack.createdId;
  }

  #event({ callId, event }: CallEventMessage): void {
    if (callId !== this.#callId) return;
    switch (event.kind) {
      case "state":
        this.#update({ state: event.state });
        return;
      case "heard":
        this.#update({
          heard: event.final ? event.text : `${this.#snapshot.heard} ${event.text}`.trim(),
          ...(event.final && !event.text ? { error: t("No words were heard.") } : { error: undefined }),
        });
        return;
      case "audio":
        this.#play(event.data);
        return;
      case "error":
        this.#update({ error: event.message });
        return;
      case "ended":
        // Ended by the service (another call, the chat deleted, the service stopping): say why.
        this.#callId = undefined;
        this.#update({ error: event.reason });
        this.#close();
        return;
    }
  }

  /** One block of microphone samples at the context's rate. */
  #block(samples: Float32Array): void {
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const rms = Math.sqrt(sum / samples.length);
    const blockMs = (samples.length / this.#context.sampleRate) * 1000;
    const now = performance.now();
    if (now - this.#lastLevel >= LEVEL_EVERY_MS) {
      this.#lastLevel = now;
      this.#update({ level: Math.min(1, rms * 8) });
    }

    if (this.#snapshot.mode === "hands-free" && this.#callId) {
      const threshold =
        Math.max(this.#noise * 3, MIN_THRESHOLD) * (this.#snapshot.playing ? PLAYING_FACTOR : 1);
      const loud = rms > threshold;
      if (!this.#snapshot.talking) {
        // The room's noise, learned while nobody talks.
        if (!loud) this.#noise = this.#noise * 0.95 + rms * 0.05;
        this.#preroll.push(samples);
        if (this.#preroll.length > PREROLL_BLOCKS) this.#preroll.shift();
        this.#loudBlocks = loud ? this.#loudBlocks + 1 : 0;
        if (this.#loudBlocks >= START_BLOCKS) {
          const preroll = this.#preroll;
          this.#preroll = [];
          this.#startTalking();
          for (const block of preroll) this.#capture(block);
        }
        return;
      }
      this.#quietMs = loud ? 0 : this.#quietMs + blockMs;
      this.#capture(samples);
      if (this.#quietMs >= END_SILENCE_MS) this.#stopTalking();
      return;
    }
    if (this.#snapshot.talking) this.#capture(samples);
  }

  #startTalking(): void {
    if (this.#snapshot.talking || !this.#callId) return;
    this.interrupt();
    this.#quietMs = 0;
    this.#loudBlocks = 0;
    this.#resampleAt = 0;
    this.#update({ talking: true, heard: "", error: undefined });
  }

  #stopTalking(): void {
    if (!this.#snapshot.talking) return;
    this.#update({ talking: false });
    this.#send(true);
  }

  /** Resamples a block to 16 kHz (averaging each output sample's span) and queues it as 16-bit PCM. */
  #capture(samples: Float32Array): void {
    const step = this.#context.sampleRate / CALL_SAMPLE_RATE;
    const out: number[] = [];
    let at = this.#resampleAt;
    while (at + step <= samples.length) {
      const from = Math.max(0, Math.floor(at));
      const to = Math.max(from + 1, Math.floor(at + step));
      let sum = 0;
      for (let i = from; i < to; i++) sum += samples[i] ?? 0;
      out.push(sum / (to - from));
      at += step;
    }
    this.#resampleAt = at - samples.length;
    const pcm = Int16Array.from(out, (value) => Math.max(-32768, Math.min(32767, Math.round(value * 32767))));
    this.#pending.push(pcm);
    this.#pendingSamples += pcm.length;
    if (this.#pendingSamples >= SEND_SAMPLES) this.#send(false);
  }

  #send(final: boolean): void {
    const callId = this.#callId;
    if (!callId) return;
    const pcm = new Int16Array(this.#pendingSamples);
    let offset = 0;
    for (const part of this.#pending) {
      pcm.set(part, offset);
      offset += part.length;
    }
    this.#pending = [];
    this.#pendingSamples = 0;
    // PCM is little-endian on the wire; so is every browser's memory.
    const audio = toBase64(new Uint8Array(pcm.buffer));
    void this.#request({ type: "call_audio", callId, audio, final }).then((ack) => {
      if (!ack.ok) this.#update({ error: ack.error ?? t("The call lost the audio.") });
    });
  }

  /** Plays a spoken sentence after the ones before it. */
  #play(data: string): void {
    const generation = this.#generation;
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    this.#decoding = this.#decoding.then(async () => {
      let buffer: AudioBuffer;
      try {
        buffer = await this.#context.decodeAudioData(bytes.buffer);
      } catch {
        this.#update({ error: t("An answer's audio could not be played.") });
        return;
      }
      if (generation !== this.#generation || this.#closed) return;
      const source = this.#context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.#context.destination);
      const start = Math.max(this.#context.currentTime, this.#nextStart);
      source.start(start);
      this.#nextStart = start + buffer.duration;
      this.#sources.add(source);
      source.onended = () => {
        this.#sources.delete(source);
        if (this.#sources.size === 0) this.#update({ playing: false });
      };
      this.#update({ playing: true });
    });
  }

  #stopPlayback(): void {
    this.#generation++;
    for (const source of this.#sources) {
      source.onended = null;
      source.stop();
    }
    this.#sources.clear();
    this.#nextStart = 0;
    this.#update({ playing: false });
  }

  #fail(error: string): void {
    this.#update({ error });
    this.#close();
  }

  #close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stopPlayback();
    for (const track of this.#stream?.getTracks() ?? []) track.stop();
    for (const node of this.#nodes) node.disconnect();
    void this.#context.close();
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#update({ state: "ended", talking: false, level: 0 });
  }

  #update(change: Partial<CallSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...change };
    for (const listener of this.#listeners) listener();
  }
}
