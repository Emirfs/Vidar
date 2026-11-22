import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listVoices, synthesize, Toolbox, toVoiceNote, transcribe, VoiceError } from "./index.ts";

let dir: string;
let log: string;

/** A stub program: a Bun script that appends its arguments to `log` and does `body`. */
function stub(name: string, body: string): string[] {
  const path = join(dir, `${name}.ts`);
  writeFileSync(
    path,
    [
      `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";`,
      `const args = process.argv.slice(2);`,
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify([${JSON.stringify(name)}, ...args]) + "\\n");`,
      `const after = (flag: string) => args[args.indexOf(flag) + 1] ?? "";`,
      body,
    ].join("\n"),
  );
  return [process.execPath, path];
}

const calls = (): string[][] =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];

// ffmpeg: copies the input to the output with a marker, so the next step can tell it ran.
const ffmpegBody = `writeFileSync(args.at(-1) as string, "converted:" + readFileSync(after("-i"), "utf8"));`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-voice-"));
  log = join(dir, "calls.log");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a voice note goes through ffmpeg to 16 kHz WAV, then whisper, and comes back as clean text", async () => {
  const toolbox = new Toolbox({
    dir: join(dir, "voice"),
    ffmpeg: stub("ffmpeg", ffmpegBody),
    whisper: stub(
      "whisper",
      `if (readFileSync(after("-f"), "utf8") !== "converted:OggS fake") process.exit(3);
       writeFileSync(after("-of") + ".txt", " Hello [BLANK_AUDIO] from\\n the stub. \\n");`,
    ),
  });
  const model = toolbox.modelPath("base");
  await Bun.write(model, "model");

  const text = await transcribe(toolbox, {
    audio: new TextEncoder().encode("OggS fake"),
    extension: "ogg",
    model: "base",
  });
  expect(text).toBe("Hello from the stub.");

  const [ffmpeg, whisper] = calls();
  expect(ffmpeg?.slice(-7)).toEqual([
    "-ar",
    "16000",
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    expect.stringMatching(/speech\.wav$/),
  ]);
  expect(ffmpeg?.[ffmpeg.indexOf("-i") + 1]).toMatch(/input\.ogg$/);
  expect(whisper).toEqual(expect.arrayContaining(["-m", model, "-l", "auto", "-nt", "-otxt"]));
  // Scratch files are gone.
  expect([...new Bun.Glob("stt-*").scanSync({ cwd: join(dir, "voice"), onlyFiles: false })]).toEqual([]);
});

test("a failing program reports its last words", async () => {
  const toolbox = new Toolbox({
    dir: join(dir, "voice"),
    ffmpeg: stub(
      "ffmpeg",
      `console.error("first line\\nInvalid data found when processing input"); process.exit(1);`,
    ),
    whisper: stub("whisper", ""),
  });
  await Bun.write(toolbox.modelPath("tiny"), "model");
  const failure = transcribe(toolbox, { audio: new Uint8Array([1]), extension: "webm", model: "tiny" });
  await expect(failure).rejects.toBeInstanceOf(VoiceError);
  await expect(failure).rejects.toThrow("ffmpeg failed (exit 1): Invalid data found when processing input");
});

test("a missing model downloads once with progress, through a .part file", async () => {
  const body = new Uint8Array(64 * 1024).fill(7);
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      requests++;
      return new Response(body, { headers: { "content-length": String(body.length) } });
    },
  });
  try {
    const toolbox = new Toolbox({
      dir: join(dir, "voice"),
      modelUrl: (size) => `http://127.0.0.1:${server.port}/ggml-${size}.bin`,
    });
    const seen: (number | undefined)[] = [];
    const [first, second] = await Promise.all([
      toolbox.model("small", (fraction) => seen.push(fraction)),
      toolbox.model("small"),
    ]);
    expect(first).toBe(second as string);
    expect(requests).toBe(1);
    expect(readFileSync(first).length).toBe(body.length);
    expect(existsSync(`${first}.part`)).toBe(false);
    expect(seen.at(-1)).toBe(1);
    expect(toolbox.hasModel("small")).toBe(true);
  } finally {
    await server.stop(true);
  }
});

test("Windows voices are listed and text is spoken through a JSON job file, then encoded as OGG/Opus", async () => {
  const powershell = stub(
    "powershell",
    `const script = Buffer.from(after("-EncodedCommand"), "base64").toString("utf16le");
     if (script.includes("GetInstalledVoices")) {
       console.log("Microsoft Zira Desktop\\ten-US\\r\\nMicrosoft Tolga\\ttr-TR\\r\\n");
     } else {
       const path = /-LiteralPath '((?:[^']|'')+)'/.exec(script)?.[1]?.replaceAll("''", "'") ?? "";
       const job = JSON.parse(readFileSync(path, "utf8"));
       writeFileSync(job.out, "RIFF:" + job.voice + ":" + job.text);
     }`,
  );
  const toolbox = new Toolbox({
    dir: join(dir, "it's voice"),
    powershell,
    ffmpeg: stub("ffmpeg", ffmpegBody),
  });

  expect(await listVoices(toolbox)).toEqual([
    { name: "Microsoft Zira Desktop", culture: "en-US" },
    { name: "Microsoft Tolga", culture: "tr-TR" },
  ]);

  const text = `Quotes ' and " and $(Get-Date) stay text: "ğüşiöç"`;
  const wav = await synthesize(toolbox, text, "Microsoft Tolga");
  expect(new TextDecoder().decode(wav)).toBe(`RIFF:Microsoft Tolga:${text}`);

  const ogg = await toVoiceNote(toolbox, wav);
  expect(new TextDecoder().decode(ogg)).toBe(`converted:RIFF:Microsoft Tolga:${text}`);
  const encode = calls().find((call) => call[0] === "ffmpeg") ?? [];
  expect(encode).toEqual(expect.arrayContaining(["-c:a", "libopus", "-ar", "48000", "-ac", "1"]));
  expect(encode.at(-1)).toMatch(/voice\.ogg$/);
});

test("reading aloud off Windows says why it cannot", async () => {
  const toolbox = new Toolbox({ dir, platform: "linux" });
  await expect(synthesize(toolbox, "hi")).rejects.toThrow("works on Windows only");
});
