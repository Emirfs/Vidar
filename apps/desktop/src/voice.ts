/**
 * The app's side of voice: recording from the microphone for speech to text, and playing what the service
 * spoke. Both the words and the voice are made by the service on this machine (whisper.cpp and Windows'
 * voices); the app only records and plays.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "./i18n.tsx";
import { type Ack, useStore } from "./store.tsx";

/** A recording longer than this stops by itself. */
const MAX_RECORDING_MS = 2 * 60_000;

function base64(blob: Blob): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
  return promise;
}

export type RecorderState = "idle" | "recording" | "transcribing";

/** A microphone recording on its way to text. */
export interface Recorder {
  state: RecorderState;
  error?: string;
  start(): Promise<void>;
  stop(): void;
}

/** Records from the microphone until `stop`, then hands the service's transcript to `onText`. */
export function useRecorder(onText: (text: string) => void): Recorder {
  const { request } = useStore();
  const [state, setState] = useState<RecorderState>("idle");
  const [error, setError] = useState<string>();
  const recorder = useRef<MediaRecorder | undefined>(undefined);
  const deliver = useRef(onText);
  deliver.current = onText;

  const start = useCallback(async () => {
    setError(undefined);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (cause) {
      setError(
        cause instanceof Error
          ? t("The microphone is not available: {error}", { error: cause.message })
          : t("No microphone."),
      );
      return;
    }
    const media = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    const timer = window.setTimeout(() => media.stop(), MAX_RECORDING_MS);
    media.ondataavailable = (event) => chunks.push(event.data);
    media.onstop = async () => {
      window.clearTimeout(timer);
      for (const track of stream.getTracks()) track.stop();
      recorder.current = undefined;
      const blob = new Blob(chunks, { type: media.mimeType || "audio/webm" });
      if (blob.size === 0) {
        setState("idle");
        return;
      }
      setState("transcribing");
      const ack = await request({ type: "voice_transcribe", audio: await base64(blob), mime: blob.type });
      setState("idle");
      if (!ack.ok) setError(ack.error ?? t("Speech to text failed."));
      else if (ack.text) deliver.current(ack.text);
      else setError(t("No words were heard."));
    };
    recorder.current = media;
    media.start();
    setState("recording");
  }, [request]);

  const stop = useCallback(() => recorder.current?.stop(), []);

  // A recording left running when the composer goes away is stopped and dropped.
  useEffect(
    () => () => {
      const media = recorder.current;
      if (!media) return;
      media.onstop = () => {
        for (const track of media.stream.getTracks()) track.stop();
      };
      media.stop();
    },
    [],
  );

  return { state, error, start, stop };
}

/** One clip plays at a time across the app. */
let current: { audio: HTMLAudioElement; url: string; done: () => void } | undefined;

function stopCurrent(): void {
  if (!current) return;
  current.audio.pause();
  URL.revokeObjectURL(current.url);
  const { done } = current;
  current = undefined;
  done();
}

/** Plays the audio of a `voice_speak` ack; `done` runs when it ends or another clip takes over. */
export function playAudio(audio: NonNullable<Ack["audio"]>, done: () => void = () => {}): void {
  stopCurrent();
  const bytes = Uint8Array.from(atob(audio.data), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: audio.mime }));
  const element = new Audio(url);
  current = { audio: element, url, done };
  element.onended = () => {
    if (current?.audio === element) stopCurrent();
  };
  void element.play().catch(() => {
    if (current?.audio === element) stopCurrent();
  });
}

/** What is being read aloud. */
export interface Speaker {
  /** Key of the text being read right now. */
  playing?: string;
  /** Key of the text the service is speaking into audio. */
  loading?: string;
  error?: string;
  /** Reads `text` aloud; the same key again stops it. */
  speak(key: string, text: string): Promise<void>;
}

/** Reads texts aloud with the service's voice; `playing` is the key of what is being read. */
export function useSpeaker(): Speaker {
  const { request } = useStore();
  const [playing, setPlaying] = useState<string>();
  const [loading, setLoading] = useState<string>();
  const [error, setError] = useState<string>();

  const speak = useCallback(
    async (key: string, text: string) => {
      if (playing === key) {
        stopCurrent();
        return;
      }
      setError(undefined);
      setLoading(key);
      const ack = await request({ type: "voice_speak", text });
      setLoading(undefined);
      if (!ack.ok || !ack.audio) {
        setError(ack.error ?? t("Reading aloud failed."));
        return;
      }
      setPlaying(key);
      playAudio(ack.audio, () => setPlaying((now) => (now === key ? undefined : now)));
    },
    [request, playing],
  );

  useEffect(() => () => stopCurrent(), []);

  // One object while nothing changes: the thread's memoized rows take it as a prop.
  return useMemo(() => ({ playing, loading, error, speak }), [playing, loading, error, speak]);
}
