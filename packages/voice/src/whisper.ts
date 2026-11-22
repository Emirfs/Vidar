/**
 * Speech to text on this machine with whisper.cpp. Any audio (an OGG/Opus voice note, a WebM recording from
 * the app) is first turned by ffmpeg into what whisper reads best: 16 kHz mono 16-bit WAV. whisper-cli then
 * writes the text, without timestamps, into a file next to it.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { mustRun } from "./command.ts";
import type { Progress, Toolbox, WhisperModelSize } from "./tools.ts";

/** Longest a transcription may take before it is given up. */
const TRANSCRIBE_TIMEOUT_MS = 5 * 60_000;

/** whisper marks silence and noise in brackets, e.g. `[BLANK_AUDIO]` or `(music)`; those are not words. */
const NON_SPEECH = /\[[A-Z_ ]+\]|\((?:music|silence|noise|applause|inaudible)\)/gi;

export interface TranscribeOptions {
  audio: Uint8Array;
  /** File extension that tells ffmpeg what the bytes are: `ogg`, `webm`, `wav`, … */
  extension: string;
  model: WhisperModelSize;
  /** Called while a missing program or model downloads. */
  progress?: (step: string, fraction: number | undefined) => void;
}

/** Turns speech into text. Returns "" when nothing was said. */
export async function transcribe(toolbox: Toolbox, options: TranscribeOptions): Promise<string> {
  const step =
    (name: string): Progress =>
    (fraction) =>
      options.progress?.(name, fraction);
  const ffmpeg = await toolbox.ffmpeg(step("ffmpeg"));
  const whisper = await toolbox.whisper(step("whisper"));
  const model = await toolbox.model(options.model, step("model"));
  mkdirSync(toolbox.dir, { recursive: true });
  const scratch = mkdtempSync(join(toolbox.dir, "stt-"));
  try {
    const input = join(scratch, `input.${options.extension.replace(/[^a-z0-9]/gi, "") || "bin"}`);
    const wav = join(scratch, "speech.wav");
    const out = join(scratch, "text");
    await Bun.write(input, options.audio);
    await mustRun(
      toolbox.run,
      [
        ...ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        input,
        "-ar",
        "16000",
        "-ac",
        "1",
        "-c:a",
        "pcm_s16le",
        wav,
      ],
      "ffmpeg",
      60_000,
    );
    await mustRun(
      toolbox.run,
      [...whisper, "-m", model, "-f", wav, "-l", "auto", "-nt", "-np", "-otxt", "-of", out],
      "whisper",
      TRANSCRIBE_TIMEOUT_MS,
    );
    const text = await Bun.file(`${out}.txt`).text();
    return text.replace(NON_SPEECH, " ").replace(/\s+/g, " ").trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
