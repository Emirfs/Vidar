/**
 * What each chat's or run's agent does in its turn right now (`LiveTurn`: what it runs, how far its plan is,
 * its last tool calls) and the start of its last answer (`LastAnswer`), for the cards on Home. Fed the same
 * events the conversation stores, the way the agent waker follows a bot's turn. Turns live in memory only:
 * one that was running when the service stopped is over. A last answer from before the start is read back
 * once from what is stored.
 */
import {
  isBusy,
  LAST_ANSWER_CHARS,
  type LastAnswer,
  type LiveTurn,
  type RunEvent,
  type RunStatus,
  TURN_STEPS,
  toolInputLine,
} from "@vidar/protocol";

/** Markdown marks that read as noise in one line: fences, headings, emphasis, list bullets, quotes. */
const MARKS = /```[^\n]*|^#{1,6}\s+|^\s*(?:[-*+]|\d+\.)\s+|^>\s?|\*\*|__|`/gm;
/** A link reads as its text. */
const LINK = /\[([^\]]*)\]\([^)]*\)/g;

/** An answer's start in one plain line of at most `LAST_ANSWER_CHARS`; empty for an answer with no text. */
export function answerLine(text: string): string {
  const line = text.replace(LINK, "$1").replace(MARKS, "").replace(/\s+/g, " ").trim();
  return line.length <= LAST_ANSWER_CHARS ? line : `${line.slice(0, LAST_ANSWER_CHARS - 1).trimEnd()}…`;
}

interface Tracked {
  turn: LiveTurn;
  /** The call id of each step, in the same order. */
  calls: string[];
}

export class TurnTracker {
  readonly #turns = new Map<string, Tracked>();
  /** null: known to have answered nothing yet. */
  readonly #answers = new Map<string, LastAnswer | null>();

  /** The agent's status changed: a busy one is in a turn (started now if it was not), one at rest is not. */
  status(id: string, status: RunStatus, at: string): boolean {
    if (!isBusy(status)) return this.end(id);
    if (this.#turns.has(id)) return false;
    this.#turns.set(id, { turn: { startedAt: at, steps: [] }, calls: [] });
    return true;
  }

  /** The turn is over (also when its agent went away without saying so). */
  end(id: string): boolean {
    return this.#turns.delete(id);
  }

  /**
   * An event of the turn: its plan, the agent's own tool calls and their results (a helper's are its own).
   * True when what the card shows changed.
   */
  event(id: string, event: RunEvent, at: string): boolean {
    const tracked = this.#turns.get(id);
    if (!tracked) return false;
    const { turn, calls } = tracked;
    switch (event.kind) {
      case "todo": {
        const current = event.items.find((item) => item.status === "in_progress")?.text;
        turn.plan = {
          done: event.items.filter((item) => item.status === "done").length,
          total: event.items.length,
          ...(current ? { current } : {}),
        };
        return true;
      }
      case "tool_call":
        if (event.agent) return false;
        turn.doing = event.step ? `${event.name} · ${event.step}` : event.name;
        turn.steps.push({ name: event.name, input: toolInputLine(event.input), at });
        calls.push(event.callId);
        if (turn.steps.length > TURN_STEPS) {
          turn.steps.shift();
          calls.shift();
        }
        return true;
      case "tool_result": {
        const step = turn.steps[calls.indexOf(event.callId)];
        if (!step) return false;
        step.ok = event.ok;
        step.ms = Math.max(0, Date.parse(at) - Date.parse(step.at));
        return true;
      }
      default:
        return false;
    }
  }

  /** The agent answered; true when the answer had text. */
  answer(id: string, text: string, at: string): boolean {
    const line = answerLine(text);
    if (!line) return false;
    this.#answers.set(id, { text: line, at });
    return true;
  }

  turn(id: string): LiveTurn | undefined {
    return this.#turns.get(id)?.turn;
  }

  /** The last answer; `stored` finds it among what is stored when none came since the service started. */
  lastAnswer(id: string, stored: () => { text: string; at: string } | undefined): LastAnswer | undefined {
    let answer = this.#answers.get(id);
    if (answer === undefined) {
      const found = stored();
      const text = found ? answerLine(found.text) : "";
      answer = found && text ? { text, at: found.at } : null;
      this.#answers.set(id, answer);
    }
    return answer ?? undefined;
  }

  /** The conversation is gone. */
  forget(id: string): void {
    this.#turns.delete(id);
    this.#answers.delete(id);
  }
}
