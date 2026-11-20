import { claudeEngine } from "./claude.ts";
import { ompEngine } from "./omp.ts";
import type { Engine } from "./types.ts";

export type * from "./types.ts";

/** Every engine this build ships, in the order the UI offers them. */
export const ENGINES: readonly Engine[] = [claudeEngine, ompEngine];
