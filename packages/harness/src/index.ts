/**
 * cockpit's own agent loop, exposed as the `cockpit` engine. The parent owns this file's export shape:
 * `createCockpitEngine(llm)` returns an `Engine` (see packages/engines/src/types.ts); `startChat` runs the
 * same loop for a chat.
 */

export { type ChatHistoryItem, type ChatStart, startChat, toModelMessages } from "./chat.ts";
export type { DeviceAccess, DeviceListing } from "./devices.ts";
export { type AgentHandle, type AgentSink, type ConversationChange, createCockpitEngine } from "./engine.ts";
