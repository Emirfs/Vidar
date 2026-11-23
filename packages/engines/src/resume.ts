import type { RunStart } from "./types.ts";

/** How much of an earlier conversation is retold to an engine that cannot load it itself. */
const TRANSCRIPT_CHARS = 24_000;

/**
 * The prompt for an engine's first turn. A run resumed without a session of its own (it started before
 * cockpit kept sessions, ADR 0018) gets the conversation so far retold in front of the new message, newest
 * part kept when it is long, so the agent does not start from nothing.
 */
export function promptWithTranscript(run: RunStart): string {
  const resume = run.resume;
  if (resume === undefined || resume.session !== undefined || resume.transcript.length === 0)
    return run.prompt;
  let told = resume.transcript
    .map((message) => `${message.role === "user" ? "User" : "Agent"}: ${message.text.trim()}`)
    .join("\n\n");
  if (told.length > TRANSCRIPT_CHARS) told = `…\n${told.slice(-TRANSCRIPT_CHARS)}`;
  return [
    "[This conversation began in an earlier session that cannot be reloaded. What was said so far:]",
    "",
    told,
    "",
    "[The user's new message:]",
    "",
    run.prompt,
  ].join("\n");
}
