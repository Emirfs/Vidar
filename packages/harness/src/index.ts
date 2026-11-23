/**
 * cockpit's own agent loop, exposed as the `cockpit` engine. The parent owns this file's export shape:
 * `createCockpitEngine(llm)` returns an `Engine` (see packages/engines/src/types.ts); `startChat` runs the
 * same loop for a chat.
 */

export { type ChatStart, startChat } from "./chat.ts";
export type { PeerAccess, PeerListing } from "./consult.ts";
export { answerConsultation, type ConsultStart } from "./consultation.ts";
export { type ChatHistoryItem, toModelMessages } from "./conversation.ts";
export type { DeviceAccess, DeviceListing } from "./devices.ts";
export { type AgentHandle, type AgentSink, type ConversationChange, createCockpitEngine } from "./engine.ts";
