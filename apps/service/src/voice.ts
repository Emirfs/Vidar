/**
 * Voice in the service: speech to text (voice notes from the gateways, the app's mic button) with a local
 * whisper.cpp, and text to speech (voice replies, the app's "Read aloud") with Windows' own voices. Both are
 * free and stay on this machine; what they need is found on PATH or downloaded into `<data>/voice` on first
 * use (`packages/voice`). The chosen model and voice are a JSON row in `gateways` (id `voice`).
 */
import { excerpt } from "@cockpit/gateways";
import type { VoiceView, WhisperModel } from "@cockpit/protocol";
import {
  listVoices,
  type SystemVoice,
  synthesize,
  Toolbox,
  type ToolboxOptions,
  toVoiceNote,
  transcribe,
  VoiceError,
} from "@cockpit/voice";
import type { ServiceDatabase } from "./db.ts";
import { errorText } from "./gateway.ts";
import { RequestError } from "./runs.ts";

const SETTINGS_ID = "voice";
/** The longest answer spoken as one voice note; the rest is left to the text. */
const SPEAK_CHARS = 2_000;
/** Progress frames at most this often while something downloads. */
const PROGRESS_INTERVAL_MS = 300;
/** What "Test" says and expects to hear back. */
export const TEST_SENTENCE = "cockpit can hear voice notes and answer with its own voice.";

interface VoiceSettings {
  model: WhisperModel;
  voice?: string;
}

/** A program that failed is the user's to fix (shown as the request's error), not a service bug. */
function asRequestError(error: unknown): never {
  throw error instanceof VoiceError ? new RequestError(error.message) : error;
}

/** Markdown read aloud sounds like punctuation; this keeps the words. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " (code) ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|>)\s+/gm, "")
    .replace(/[*_~|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The file extension ffmpeg should see for a MIME type. */
function extensionOf(mime: string): string {
  const subtype = mime.split(";")[0]?.split("/")[1]?.trim().toLowerCase() ?? "";
  return (
    { mpeg: "mp3", "x-wav": "wav", wave: "wav", mp4: "m4a", "x-m4a": "m4a" }[subtype] ?? (subtype || "bin")
  );
}

export class VoiceService {
  readonly #db: ServiceDatabase;
  readonly #toolbox: Toolbox;
  readonly #changed: () => void;
  #settings: VoiceSettings;
  #voices: SystemVoice[] = [];
  #ttsError: string | undefined;
  #download: { step: string; progress?: number } | undefined;
  #sttError: string | undefined;
  #lastProgress = 0;
  /** whisper runs one at a time: each uses every core. */
  #queue: Promise<unknown> = Promise.resolve();
  #stopped = false;

  constructor(db: ServiceDatabase, options: ToolboxOptions, changed: () => void) {
    this.#db = db;
    this.#toolbox = new Toolbox(options);
    // Downloads and voice listing finish in the background, possibly after the service stopped.
    this.#changed = () => {
      if (!this.#stopped) changed();
    };
    const stored = (db.getGatewayConfig(SETTINGS_ID) ?? {}) as Record<string, unknown>;
    const model = stored.model;
    this.#settings = {
      model: model === "tiny" || model === "small" || model === "medium" ? model : "base",
      ...(typeof stored.voice === "string" && stored.voice ? { voice: stored.voice } : {}),
    };
  }

  stop(): void {
    this.#stopped = true;
  }

  /** Lists Windows' voices in the background; nothing else runs until voice is used. */
  start(): void {
    if (!this.#toolbox.powershell()) return;
    listVoices(this.#toolbox).then(
      (voices) => {
        this.#voices = voices;
        this.#ttsError = undefined;
        this.#changed();
      },
      (error: unknown) => {
        this.#ttsError = errorText(error);
        this.#changed();
      },
    );
  }

  canTranscribe(): boolean {
    const toolbox = this.#toolbox;
    return Boolean(toolbox.findFfmpeg() && toolbox.findWhisper() && toolbox.hasModel(this.#settings.model));
  }

  view(): VoiceView {
    const download = this.#download;
    return {
      model: this.#settings.model,
      speechToText: download
        ? {
            state: "downloading",
            step: download.step,
            ...(download.progress === undefined ? {} : { progress: download.progress }),
          }
        : this.#sttError
          ? { state: "error", error: this.#sttError }
          : { state: this.canTranscribe() ? "ready" : "not_downloaded" },
      textToSpeech: {
        available: this.#toolbox.powershell() !== undefined,
        voices: this.#voices,
        ...(this.#settings.voice ? { voice: this.#settings.voice } : {}),
        ...(this.#ttsError ? { error: this.#ttsError } : {}),
      },
    };
  }

  set(change: { model?: WhisperModel; voice?: string }): void {
    if (change.voice && this.#voices.length > 0 && !this.#voices.some((v) => v.name === change.voice))
      throw new RequestError(`Windows has no voice called "${change.voice}".`);
    if (change.model) this.#settings.model = change.model;
    if (change.voice !== undefined) {
      if (change.voice) this.#settings.voice = change.voice;
      else delete this.#settings.voice;
    }
    this.#sttError = undefined;
    this.#db.setGatewayConfig(SETTINGS_ID, this.#settings);
    this.#changed();
  }

  /** Downloads what speech to text misses: ffmpeg, whisper.cpp, the chosen model. */
  async prepare(): Promise<void> {
    await this.#prepared();
  }

  /** Speech to text: audio of any format ffmpeg reads, in `mime`. Returns "" when nothing was said. */
  transcribe(audio: Uint8Array, mime: string): Promise<string> {
    const job = this.#queue.then(async () => {
      await this.#prepared();
      return transcribe(this.#toolbox, {
        audio,
        extension: extensionOf(mime),
        model: this.#settings.model,
      }).catch(asRequestError);
    });
    this.#queue = job.catch(() => {});
    return job;
  }

  /** Read aloud: OGG/Opus when ffmpeg is here, else the WAV Windows wrote. */
  async speak(text: string): Promise<{ mime: string; bytes: Uint8Array }> {
    const wav = await this.#synthesize(text);
    if (!this.#toolbox.findFfmpeg()) return { mime: "audio/wav", bytes: wav };
    return { mime: "audio/ogg", bytes: await toVoiceNote(this.#toolbox, wav).catch(asRequestError) };
  }

  /** Speech as the WAV Windows wrote, without ffmpeg: what calls play, sentence by sentence. */
  async wav(text: string): Promise<{ mime: string; bytes: Uint8Array }> {
    return { mime: "audio/wav", bytes: await this.#synthesize(text) };
  }

  /** A voice note for a messenger (OGG/Opus); downloads ffmpeg if it is missing. */
  async voiceNote(text: string): Promise<Uint8Array> {
    const wav = await this.#synthesize(text);
    await this.#toolbox.ffmpeg(this.#progress("ffmpeg"));
    this.#done();
    return toVoiceNote(this.#toolbox, wav).catch(asRequestError);
  }

  /** Speaks the test sentence and transcribes it again: the whole round trip on this machine. */
  async test(): Promise<string> {
    const wav = await this.#synthesize(TEST_SENTENCE);
    return this.transcribe(wav, "audio/wav");
  }

  async #synthesize(text: string): Promise<Uint8Array> {
    const words = excerpt(speakable(text), SPEAK_CHARS);
    if (!words) throw new RequestError("There is nothing to read aloud.");
    try {
      return await synthesize(this.#toolbox, words, this.#settings.voice);
    } catch (error) {
      throw new RequestError(errorText(error));
    }
  }

  async #prepared(): Promise<void> {
    if (this.canTranscribe()) return;
    try {
      this.#sttError = undefined;
      await this.#toolbox.ffmpeg(this.#progress("ffmpeg"));
      await this.#toolbox.whisper(this.#progress("whisper"));
      await this.#toolbox.model(this.#settings.model, this.#progress("model"));
    } catch (error) {
      this.#sttError = errorText(error);
      throw new RequestError(this.#sttError);
    } finally {
      this.#done();
    }
  }

  #progress(step: string): (fraction: number | undefined) => void {
    return (fraction) => {
      const now = Date.now();
      const stepChanged = this.#download?.step !== step;
      this.#download = { step, ...(fraction === undefined ? {} : { progress: fraction }) };
      if (stepChanged || now - this.#lastProgress >= PROGRESS_INTERVAL_MS) {
        this.#lastProgress = now;
        this.#changed();
      }
    };
  }

  #done(): void {
    if (this.#download === undefined) return;
    this.#download = undefined;
    this.#changed();
  }
}
