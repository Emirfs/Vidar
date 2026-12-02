/**
 * Calls: talking with a chat's agent. The client streams microphone audio (16 kHz mono PCM) while the user
 * speaks and marks the end of each utterance; the service writes it down with whisper (long utterances in
 * chunks, so the first part is ready while the user still talks), hands the text to the chat like a typed
 * message, and speaks the answer back sentence by sentence as it is written, in order, with Windows'
 * voice. Approvals and questions are read out and answered by voice ("allow", "deny", an option) or by a
 * tap in the app. Talking over the answer (barge-in) stops the rest of it. All of it runs on this machine.
 */
import {
  CALL_SAMPLE_RATE,
  type CallEvent,
  type CallState,
  type ChatMessage,
  type ChatStatus,
  type PendingApproval,
  type PendingQuestion,
  type RunStatus,
} from "@vidar/protocol";
import type { ChatManager } from "./chats.ts";
import { errorText } from "./gateway.ts";
import { RequestError } from "./runs.ts";
import { speakable } from "./voice.ts";

/** An utterance is transcribed in pieces of this much audio while the user keeps talking. */
const CHUNK_SECONDS = 12;
const CHUNK_BYTES = CHUNK_SECONDS * CALL_SAMPLE_RATE * 2;
/** The longest utterance: after this many pieces it ends by itself. */
const MAX_CHUNKS = 10;
/** Sentences shorter than this are spoken together with the next one. */
const MIN_SPOKEN_CHARS = 24;

export interface CallDeps {
  chats: Pick<ChatManager, "live" | "send" | "stop" | "answer" | "reply">;
  /** Speech to text of a WAV recording; "" when nothing was said. */
  transcribe(wav: Uint8Array): Promise<string>;
  /** Text to speech of one sentence. */
  speak(text: string): Promise<{ mime: string; bytes: Uint8Array }>;
}

/** Wraps 16-bit mono PCM in a WAV header, which is all whisper's input needs. */
export function wavFromPcm(pcm: Uint8Array, sampleRate = CALL_SAMPLE_RATE): Uint8Array {
  const wav = new Uint8Array(44 + pcm.length);
  const view = new DataView(wav.buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) wav[offset + i] = value.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + pcm.length, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, pcm.length, true);
  wav.set(pcm, 44);
  return wav;
}

/** "allow" or "deny" said in a few words; undefined for anything else. */
export function spokenDecision(text: string): boolean | undefined {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .trim();
  if (/^(allow|allowed|yes|yeah|yep|approve|approved|ok|okay|go ahead|do it|sure)\b/.test(words)) return true;
  if (/^(deny|denied|no|nope|reject|don't|do not|stop|cancel)\b/.test(words)) return false;
  return undefined;
}

/** The option of a question the user said, matched loosely. */
function spokenOption(question: PendingQuestion, text: string): string | undefined {
  const said = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .trim();
  return question.options.find((option) => {
    const name = option
      .toLowerCase()
      .replace(/[^\p{L}\p{N} ]+/gu, " ")
      .trim();
    return name !== "" && (said === name || said.includes(name));
  });
}

/**
 * Where sentences of `text` end: after `.`, `!`, `?` or `…` followed by space, or at a line break; never
 * inside an open code block, which is spoken (as "code") only once it is closed.
 */
function sentenceEnds(text: string): number[] {
  return [...text.matchAll(/[.!?…](?=\s)|\n/g)]
    .map((match) => match.index + match[0].length)
    .filter((at) => (text.slice(0, at).match(/```/g)?.length ?? 0) % 2 === 0);
}

/** Splits text into sentences to speak, joining short ones to the next. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  let current = "";
  let start = 0;
  for (const end of [...sentenceEnds(text), text.length]) {
    current += text.slice(start, end);
    start = end;
    if (current.trim().length >= MIN_SPOKEN_CHARS) {
      out.push(current.trim());
      current = "";
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

class CallSession {
  /** Microphone audio of the utterance in progress, not yet handed to whisper. */
  #audio: Uint8Array[] = [];
  #audioBytes = 0;
  /** Transcripts of the current utterance's pieces, in order. */
  #pieces: Promise<string>[] = [];
  /** Utterances are handled one after another. */
  #work: Promise<void> = Promise.resolve();
  /** Bumped by barge-in and by every new utterance: speech made for an older one is dropped. */
  #generation = 0;
  /** After barge-in the rest of the answer is not spoken, until the user says something new. */
  #muted = false;
  /** The answer being written, as streamed, and how much of it went to speech. */
  #answer = "";
  #spoken = 0;
  #speech: Promise<void> = Promise.resolve();
  #speaking = 0;
  #audioSeq = 0;
  #speechFailed = false;
  /** An utterance waiting for the turn it interrupted to end. */
  #queued: string | undefined;
  #state: CallState | undefined;
  ended = false;

  constructor(
    readonly id: string,
    readonly chatId: string,
    readonly owner: object,
    private readonly deps: CallDeps,
    private readonly emit: (event: CallEvent) => void,
  ) {
    this.#settle();
  }

  audio(pcm: Uint8Array, final: boolean): void {
    if (pcm.length > 0) {
      this.#audio.push(pcm);
      this.#audioBytes += pcm.length;
    }
    const last = final || this.#pieces.length + 1 >= MAX_CHUNKS;
    if (this.#audioBytes >= CHUNK_BYTES || (last && this.#audioBytes > 0)) {
      const wav = wavFromPcm(Buffer.concat(this.#audio));
      this.#audio = [];
      this.#audioBytes = 0;
      const piece = this.deps.transcribe(wav).catch((error: unknown) => {
        this.#error(errorText(error));
        return "";
      });
      this.#pieces.push(piece);
      if (!last)
        void piece.then((text) => {
          if (text && !this.ended) this.emit({ kind: "heard", text, final: false });
        });
    }
    if (!last) return;
    const pieces = this.#pieces;
    this.#pieces = [];
    if (pieces.length === 0) return;
    this.#setState("transcribing");
    this.#work = this.#work.then(async () => {
      const text = (await Promise.all(pieces)).filter(Boolean).join(" ").trim();
      if (this.ended) return;
      this.emit({ kind: "heard", text, final: true });
      if (!text) {
        this.#settle();
        return;
      }
      try {
        await this.#said(text);
      } catch (error) {
        this.#error(error instanceof RequestError ? error.message : errorText(error));
        this.#settle();
      }
    });
  }

  /** The user talks over the answer: what is not spoken yet is dropped. */
  barge(): void {
    this.#generation++;
    this.#muted = true;
    this.#spoken = this.#answer.length;
    this.#settle();
  }

  end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    this.#generation++;
    this.emit({ kind: "ended", reason });
  }

  delta(text: string): void {
    this.#answer += text;
    this.#speakAnswer(false);
  }

  message(message: ChatMessage): void {
    if (message.role === "assistant") {
      if (!this.#answer) this.#answer = message.text;
      this.#speakAnswer(true);
      this.#answer = "";
      this.#spoken = 0;
      return;
    }
    if (message.role === "error") {
      this.#error(message.text);
      return;
    }
    const event = message.event;
    if (event?.kind === "approval") {
      this.#muted = false;
      // Only the first line is spoken; a caller must hear when the action goes on beyond it.
      const [first = "", ...rest] = event.summary.split("\n");
      const more = rest.some((line) => line.trim() !== "") ? " There is more on the card." : "";
      this.#say(`The agent asks: ${first}.${more} Say allow or deny.`);
    } else if (event?.kind === "question") {
      this.#muted = false;
      const options = event.options.length > 0 ? ` You can say: ${event.options.join(", ")}.` : "";
      const place = event.set ? `Question ${event.set.index + 1} of ${event.set.count}: ` : "";
      this.#say(`${place}${event.question}${options}`);
    }
  }

  status(status: RunStatus): void {
    if (status === "waiting") this.#setState("waiting");
    else if (status === "working" || status === "starting") this.#setState("thinking");
    else {
      const queued = this.#queued;
      this.#queued = undefined;
      if (queued === undefined) this.#settle();
      else
        this.#work = this.#work.then(() =>
          this.#send(queued).catch((error: unknown) => {
            this.#error(errorText(error));
            this.#settle();
          }),
        );
    }
  }

  /** Handles what the user said, like a typed message, an answer to an approval or to a question. */
  async #said(text: string): Promise<void> {
    this.#generation++;
    this.#muted = false;
    this.#spoken = this.#answer.length;
    const { chats } = this.deps;
    const live = chats.live(this.chatId);
    const approval: PendingApproval | undefined = live.approvals[0];
    if (approval) {
      const allow = spokenDecision(text);
      if (allow === undefined) {
        this.#say("Say allow or deny.");
        this.#setState("waiting");
        return;
      }
      chats.answer(this.chatId, approval.approvalId, { allow });
      this.#setState("thinking");
      return;
    }
    const question = live.questions[0];
    if (question) {
      const answer = spokenOption(question, text) ?? (question.allowText ? text : undefined);
      if (answer === undefined) {
        this.#say(`Say one of: ${question.options.join(", ")}.`);
        this.#setState("waiting");
        return;
      }
      chats.reply(this.chatId, question.questionId, answer);
      this.#setState("thinking");
      return;
    }
    if (live.status === "working") {
      // Talking while the agent works stops its turn; what was said goes in once it has stopped.
      this.#queued = text;
      await chats.stop(this.chatId);
      if (chats.live(this.chatId).status === "idle" && this.#queued === text) {
        this.#queued = undefined;
        await this.#send(text);
      }
      return;
    }
    await this.#send(text);
  }

  async #send(text: string): Promise<void> {
    if (this.ended) return;
    this.#answer = "";
    this.#spoken = 0;
    await this.deps.chats.send({ chatId: this.chatId, text });
    this.#setState("thinking");
  }

  /** Speaks the finished sentences of the answer so far, or all of it once `final`. */
  #speakAnswer(final: boolean): void {
    if (this.#muted) {
      this.#spoken = this.#answer.length;
      return;
    }
    const rest = this.#answer.slice(this.#spoken);
    const end = final ? rest.length : (sentenceEnds(rest).at(-1) ?? 0);
    if (end <= 0) return;
    this.#spoken += end;
    for (const sentence of sentences(rest.slice(0, end))) this.#say(sentence);
  }

  /** Queues one sentence of speech; sentences are spoken and sent in order. */
  #say(text: string): void {
    const words = speakable(text);
    if (!words || this.ended) return;
    const generation = this.#generation;
    this.#speaking++;
    this.#speech = this.#speech
      .then(async () => {
        if (generation !== this.#generation || this.ended) return;
        const audio = await this.deps.speak(words);
        if (generation !== this.#generation || this.ended) return;
        this.emit({
          kind: "audio",
          seq: ++this.#audioSeq,
          mime: audio.mime,
          data: Buffer.from(audio.bytes).toString("base64"),
          text: words,
        });
        this.#setState("speaking");
      })
      .catch((error: unknown) => {
        // Without a voice the call still works as text; say so once.
        if (this.#speechFailed) return;
        this.#speechFailed = true;
        this.#error(`Speaking failed: ${errorText(error)}`);
      })
      .finally(() => {
        this.#speaking--;
        if (this.#speaking === 0) this.#settle();
      });
  }

  /** Back to what the chat is doing once speech and transcription are done. */
  #settle(): void {
    if (this.ended || this.#speaking > 0) return;
    let status: ChatStatus;
    try {
      status = this.deps.chats.live(this.chatId).status;
    } catch {
      return; // the chat was deleted; the call ends with it
    }
    this.#setState(status === "idle" ? "listening" : status === "waiting" ? "waiting" : "thinking");
  }

  #setState(state: CallState): void {
    if (this.#state === state || this.ended) return;
    this.#state = state;
    this.emit({ kind: "state", state });
  }

  #error(message: string): void {
    if (!this.ended) this.emit({ kind: "error", message });
  }
}

/** Every call in progress; each belongs to the connection that started it. */
export class CallManager {
  readonly #calls = new Map<string, CallSession>();

  constructor(private readonly deps: CallDeps) {}

  /** Starts a call on a chat for `owner` (a connection), ending the one it had. Returns the call id. */
  start(chatId: string, owner: object, send: (callId: string, event: CallEvent) => void): string {
    this.deps.chats.live(chatId);
    for (const call of this.#calls.values()) if (call.owner === owner) this.#end(call, "A new call started.");
    const id = crypto.randomUUID();
    const call = new CallSession(id, chatId, owner, this.deps, (event) => send(id, event));
    this.#calls.set(id, call);
    return id;
  }

  audio(callId: string, owner: object, pcm: Uint8Array, final: boolean): void {
    if (pcm.length % 2 !== 0) throw new RequestError("Call audio must be 16-bit samples.");
    this.#call(callId, owner).audio(pcm, final);
  }

  barge(callId: string, owner: object): void {
    this.#call(callId, owner).barge();
  }

  end(callId: string, owner: object): void {
    this.#end(this.#call(callId, owner), "Call ended.");
  }

  /** A connection went away: its calls end with it. */
  closed(owner: object): void {
    for (const call of this.#calls.values()) if (call.owner === owner) this.#end(call, "Disconnected.");
  }

  chatDelta(chatId: string, text: string): void {
    for (const call of this.#calls.values()) if (call.chatId === chatId) call.delta(text);
  }

  chatMessage(chatId: string, message: ChatMessage): void {
    for (const call of this.#calls.values()) if (call.chatId === chatId) call.message(message);
  }

  chatStatus(chatId: string, status: RunStatus): void {
    for (const call of this.#calls.values()) if (call.chatId === chatId) call.status(status);
  }

  chatDeleted(chatId: string): void {
    for (const call of this.#calls.values())
      if (call.chatId === chatId) this.#end(call, "The chat was deleted.");
  }

  stopAll(): void {
    for (const call of this.#calls.values()) this.#end(call, "The service stopped.");
  }

  #call(callId: string, owner: object): CallSession {
    const call = this.#calls.get(callId);
    if (!call || call.owner !== owner) throw new RequestError("This call has ended.");
    return call;
  }

  #end(call: CallSession, reason: string): void {
    this.#calls.delete(call.id);
    call.end(reason);
  }
}
