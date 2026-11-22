/**
 * Text to speech with the voices Windows already has (System.Speech through Windows PowerShell), and the
 * voice-note format messengers play: OGG/Opus, encoded by ffmpeg. The text travels to PowerShell in a UTF-8
 * JSON file, never on the command line, so no quoting can break it.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { mustRun, VoiceError } from "./command.ts";
import type { Toolbox } from "./tools.ts";

export interface SystemVoice {
  name: string;
  /** Language tag, e.g. `en-US`. */
  culture: string;
}

/** PowerShell reads `-EncodedCommand` as base64 of UTF-16LE. */
function encodeScript(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;

function powershell(toolbox: Toolbox): string[] {
  const command = toolbox.powershell();
  if (!command) throw new VoiceError("Reading aloud uses Windows' own voices and works on Windows only.");
  return command;
}

/** The voices installed for System.Speech (Settings › Time & language › Speech). */
export async function listVoices(toolbox: Toolbox): Promise<SystemVoice[]> {
  const script = [
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    "Add-Type -AssemblyName System.Speech",
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    '$s.GetInstalledVoices() | Where-Object Enabled | ForEach-Object { $_.VoiceInfo.Name + "`t" + $_.VoiceInfo.Culture.Name }',
    "$s.Dispose()",
  ].join("\n");
  const { stdout } = await mustRun(
    toolbox.run,
    [...powershell(toolbox), "-EncodedCommand", encodeScript(script)],
    "PowerShell",
    30_000,
  );
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name = line, culture = ""] = line.split("\t");
      return { name, culture };
    });
}

/** Speaks `text` into a WAV file's bytes, with `voice` or the system's default voice. */
export async function synthesize(toolbox: Toolbox, text: string, voice?: string): Promise<Uint8Array> {
  mkdirSync(toolbox.dir, { recursive: true });
  const scratch = mkdtempSync(join(toolbox.dir, "tts-"));
  try {
    const job = join(scratch, "job.json");
    const out = join(scratch, "speech.wav");
    await Bun.write(job, JSON.stringify({ text, voice: voice ?? "", out }));
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.Speech",
      `$job = Get-Content -Raw -Encoding UTF8 -LiteralPath ${quote(job)} | ConvertFrom-Json`,
      "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
      "try {",
      "  if ($job.voice) { $s.SelectVoice($job.voice) }",
      "  $s.SetOutputToWaveFile($job.out)",
      "  $s.Speak($job.text)",
      "} finally { $s.Dispose() }",
    ].join("\n");
    await mustRun(
      toolbox.run,
      [...powershell(toolbox), "-EncodedCommand", encodeScript(script)],
      "Windows speech",
      120_000,
    );
    return await Bun.file(out).bytes();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Encodes WAV bytes as an OGG/Opus voice note (mono, speech-tuned, about 4 KB per second). */
export async function toVoiceNote(toolbox: Toolbox, wav: Uint8Array): Promise<Uint8Array> {
  const ffmpeg = await toolbox.ffmpeg();
  mkdirSync(toolbox.dir, { recursive: true });
  const scratch = mkdtempSync(join(toolbox.dir, "ogg-"));
  try {
    const input = join(scratch, "speech.wav");
    const out = join(scratch, "voice.ogg");
    await Bun.write(input, wav);
    const encode = (codec: string[]) =>
      mustRun(
        toolbox.run,
        [
          ...ffmpeg,
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-i",
          input,
          "-ac",
          "1",
          "-ar",
          "48000",
          ...codec,
          out,
        ],
        "ffmpeg",
        120_000,
      );
    try {
      await encode(["-c:a", "libopus", "-b:a", "32k", "-application", "voip"]);
    } catch {
      // A build without libopus still has ffmpeg's own (experimental) Opus encoder.
      await encode(["-c:a", "opus", "-strict", "-2", "-b:a", "32k"]);
    }
    return await Bun.file(out).bytes();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
