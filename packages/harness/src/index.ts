/**
 * cockpit's own agent loop, exposed as the `cockpit` engine. The parent owns this file's export shape:
 * `createCockpitEngine(llm)` returns an `Engine` (see packages/engines/src/types.ts).
 */
export { createCockpitEngine } from "./engine.ts";
