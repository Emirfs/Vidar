/**
 * Sample data for a test Vidar (ADR 0042 §3A): a fresh data folder gets a project with a few files, chats
 * with history, cards in every column of the board and a memory card, so the tester bot's journeys have
 * something to walk through. It goes through the service's own WebSocket, the way the app does, so the
 * data is what a person would make. Only an empty workspace is seeded.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROTOCOL_VERSION, type TaskStatus } from "@vidar/protocol";
import { connect } from "./testing.ts";

const MODEL = "fake/echo-1";

const CARDS: { title: string; status: TaskStatus; priority: "low" | "normal" | "high" }[] = [
  { title: "Write the onboarding guide", status: "backlog", priority: "low" },
  { title: "Add a login page", status: "todo", priority: "high" },
  { title: "Fix the settings dialog on small screens", status: "todo", priority: "normal" },
  { title: "Speed up the search", status: "in_progress", priority: "normal" },
  { title: "Review the export feature", status: "review", priority: "normal" },
  { title: "Set up the project", status: "done", priority: "low" },
];

const CHATS = [
  "What does this project do?",
  "Plan a login page for the sample app.",
  "Summarise what changed in src/app.ts.",
];

/** Seeds the service on `port` when it has no chats and no cards yet; true when it seeded. */
export async function seedIfEmpty(port: number, dataDir: string): Promise<boolean> {
  const client = await connect(port);
  try {
    client.send({ type: "hello", protocolVersion: PROTOCOL_VERSION, client: "web" });
    const { state } = await client.next("state");
    if (state.tasks.length > 0 || state.chats.length > 0) return false;

    const project = join(dataDir, "sample-project");
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(join(project, "README.md"), "# Sample app\n\nA small app the tester bot uses Vidar on.\n");
    writeFileSync(
      join(project, "src", "app.ts"),
      "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n",
    );
    await client.request({ type: "project_add", path: project });

    for (const text of CHATS) await client.request({ type: "chat_create", model: MODEL, cwd: project, text });
    for (const [index, card] of CARDS.entries())
      await client.request({
        type: "task_set",
        task: {
          id: `sample-${index + 1}`,
          title: card.title,
          description: "Sample card of the test Vidar.",
          cwd: project,
          engine: "vidar",
          model: MODEL,
          status: card.status,
          priority: card.priority,
          labels: ["sample"],
        },
      });
    await client.request({
      type: "memory_save",
      draft: {
        id: crypto.randomUUID(),
        revision: 0,
        title: "Answers in short sentences",
        text: "The owner prefers short answers with the result first.",
        source: "seed",
        kind: "preference",
      },
    });
    return true;
  } finally {
    client.close();
  }
}
