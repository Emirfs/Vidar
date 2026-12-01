/**
 * The context archive in the service's database (ADR 0028): the parts of a chat's or run's conversation its
 * agent shortened, word for word, so `context_get` still finds them after a restart.
 */
import { type ContextArchive, newArchiveId } from "@cockpit/harness";
import type { Message } from "@cockpit/llm";
import type { ServiceDatabase } from "./db.ts";

export function databaseArchive(db: Pick<ServiceDatabase, "putArchive" | "getArchive">): ContextArchive {
  return {
    put(sessionId, messages) {
      const id = newArchiveId();
      db.putArchive(id, sessionId, new Date().toISOString(), JSON.stringify(messages));
      return id;
    },
    get(id) {
      const text = db.getArchive(id);
      if (text === undefined) return undefined;
      try {
        return JSON.parse(text) as Message[];
      } catch {
        return undefined;
      }
    },
  };
}
