/**
 * Google's Gemini API (`POST /models/{id}:streamGenerateContent?alt=sse`).
 * Docs: https://ai.google.dev/api/generate-content
 *
 * Gemini signs its reasoning with `thoughtSignature`s on parts. They are kept on the matching text, thinking or
 * tool-call block and sent back on the same part next turn; a function call without one is rejected by
 * Gemini 3 models, so calls from other models carry Google's documented placeholder instead.
 */
import type { AssistantMessageEvent, Message } from "../messages.ts";
import { thinkingFields } from "../thinking.ts";
import {
  cleanHistory,
  forcedTool,
  json,
  num,
  outputBudget,
  record,
  runStream,
  type StreamHandler,
  sameSource,
  str,
  textOf,
  visibleContent,
  type WireRequest,
} from "./common.ts";

type Part = Record<string, unknown>;
interface Content {
  role: "user" | "model";
  parts: Part[];
}

/** Google's documented stand-in for a missing signature on a replayed function call. */
const SKIP_SIGNATURE = "skip_thought_signature_validator";

function userParts(content: Parameters<typeof visibleContent>[0], request: WireRequest): Part[] {
  return visibleContent(content, request.model).flatMap((block): Part[] => {
    if (block.type === "image") return [{ inlineData: { mimeType: block.mimeType, data: block.data } }];
    return block.text ? [{ text: block.text }] : [];
  });
}

function convertMessage(message: Message, request: WireRequest): Content | undefined {
  if (message.role === "user") {
    const parts = userParts(message.content, request);
    return parts.length > 0 ? { role: "user", parts } : undefined;
  }
  if (message.role === "toolResult") {
    const blocks = visibleContent(message.content, request.model);
    const text = textOf(blocks) || "(no output)";
    return {
      role: "user",
      parts: [
        {
          functionResponse: {
            name: message.toolName,
            response: message.isError ? { error: text } : { output: text },
          },
        },
        ...userParts(
          blocks.filter((block) => block.type === "image"),
          request,
        ),
      ],
    };
  }
  const own = sameSource(message, request);
  const parts: Part[] = [];
  for (const block of message.content) {
    // Thoughts are not sent back; Gemini puts the signatures that matter on function-call and text parts.
    if (block.type === "thinking") continue;
    // Another provider's compaction: its summary, when it has readable text.
    if (block.type === "compaction") {
      if (block.summary) parts.push({ text: block.summary });
      continue;
    }
    if (block.type === "text") {
      const signature = own ? block.textSignature : undefined;
      if (block.text || signature)
        parts.push({ text: block.text, ...(signature ? { thoughtSignature: signature } : {}) });
    } else {
      parts.push({
        functionCall: { name: block.name, args: block.arguments },
        thoughtSignature: (own && block.thoughtSignature) || SKIP_SIGNATURE,
      });
    }
  }
  return parts.length > 0 ? { role: "model", parts } : undefined;
}

/** The request body. Exported for tests. */
export function geminiBody(request: WireRequest): Record<string, unknown> {
  const { context, model } = request;
  const thinking = thinkingFields(request.provider, model, context.thinking, model.maxTokens);
  const forced = forcedTool(context, thinking);
  const contents: Content[] = [];
  for (const message of cleanHistory(context.messages)) {
    const content = convertMessage(message, request);
    if (!content) continue;
    const last = contents.at(-1);
    if (last?.role === content.role) last.parts.push(...content.parts);
    else contents.push(content);
  }
  return {
    contents,
    ...(context.systemPrompt?.trim()
      ? { systemInstruction: { parts: [{ text: context.systemPrompt }] } }
      : {}),
    ...(context.tools && context.tools.length > 0
      ? {
          tools: [
            {
              functionDeclarations: context.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                parametersJsonSchema: tool.parameters,
              })),
            },
          ],
        }
      : {}),
    ...(forced === undefined
      ? {}
      : { toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [forced] } } }),
    generationConfig: {
      maxOutputTokens: outputBudget(model, context),
      ...thinking,
    },
  };
}

export function streamGemini(request: WireRequest): AsyncIterable<AssistantMessageEvent> {
  const url = `${request.baseUrl}/models/${encodeURIComponent(request.model.id)}:streamGenerateContent?alt=sse`;
  return runStream(
    { ...request, headers: { accept: "text/event-stream", ...request.headers } },
    url,
    geminiBody(request),
    (out): StreamHandler => {
      let finishReason: string | undefined;
      let block = 0;
      let current: "text" | "thinking" | undefined;
      let calls = 0;
      return {
        event(event) {
          const data = json(event);
          const error = record(data.error);
          if (error) {
            out.fail(event.data, false);
            return;
          }
          const id = str(data.responseId);
          if (id) out.message.responseId = id;
          const usage = record(data.usageMetadata);
          if (usage) {
            const cacheRead = num(usage.cachedContentTokenCount);
            const reasoning = num(usage.thoughtsTokenCount);
            out.setUsage({
              input: Math.max(0, num(usage.promptTokenCount) - cacheRead),
              output: num(usage.candidatesTokenCount) + reasoning,
              cacheRead,
              cacheWrite: 0,
              ...(reasoning ? { reasoning } : {}),
            });
          }
          const candidate = record(Array.isArray(data.candidates) ? data.candidates[0] : undefined);
          const parts = record(candidate?.content)?.parts;
          for (const raw of Array.isArray(parts) ? parts : []) {
            const part = record(raw);
            if (!part) continue;
            const signature = str(part.thoughtSignature);
            const call = record(part.functionCall);
            if (call) {
              out.closeAll();
              current = undefined;
              const key = `call:${++calls}`;
              const toolCall = out.toolCall(
                key,
                str(call.id) || `${str(call.name) ?? "call"}_${calls}`,
                str(call.name) ?? "",
              );
              if (signature) toolCall.thoughtSignature = signature;
              out.toolArguments(key, JSON.stringify(call.args ?? {}));
              out.close(key);
              continue;
            }
            const text = str(part.text);
            if (text === undefined) continue;
            const kind = part.thought === true ? "thinking" : "text";
            if (kind !== current) {
              out.closeAll();
              current = kind;
              block++;
            }
            const key = `${kind}:${block}`;
            if (kind === "thinking") {
              const thinking = out.thinking(key, text);
              if (signature) thinking.thinkingSignature = signature;
            } else {
              const content = out.text(key, text);
              if (signature) content.textSignature = signature;
            }
          }
          const finish = str(candidate?.finishReason);
          if (finish) finishReason = finish;
        },
        end() {
          if (finishReason === undefined) {
            out.fail("The Gemini stream ended before the answer was complete.", false);
          } else if (finishReason === "STOP") {
            out.finish(out.hasToolCalls() ? "toolUse" : "stop");
          } else if (finishReason === "MAX_TOKENS") {
            out.finish("length");
          } else {
            out.fail(`Gemini stopped the answer (finish reason: ${finishReason}).`, false);
          }
        },
      };
    },
  );
}
