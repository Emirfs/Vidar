/**
 * Server-sent events: a streamed HTTP body of text lines where `field: value` lines build an event and a blank
 * line sends it. Providers stream answers this way, one JSON document per `data` field.
 */

export interface SseEvent {
  /** The `event:` field; "message" when the server sent none. */
  event: string;
  /** Every `data:` line of the event, joined with newlines. */
  data: string;
}

/** Reads events from a response body as they arrive. Comment lines (`: keep-alive`) are skipped. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "";
  let data: string[] = [];

  function* line(text: string): Generator<SseEvent> {
    if (text === "") {
      if (data.length > 0) yield { event: event || "message", data: data.join("\n") };
      event = "";
      data = [];
      return;
    }
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    // Lines end with \n, \r\n or a lone \r. A trailing \r may be the first half of \r\n, so it waits for more.
    let start = 0;
    for (let i = 0; i < buffer.length; i++) {
      const char = buffer[i];
      if (char !== "\n" && char !== "\r") continue;
      if (char === "\r" && i === buffer.length - 1) break;
      yield* line(buffer.slice(start, i));
      if (char === "\r" && buffer[i + 1] === "\n") i++;
      start = i + 1;
    }
    buffer = buffer.slice(start);
  }
  buffer += decoder.decode();
  // A body that ends without a final blank line still delivers its last event.
  for (const rest of buffer.split(/\r\n|\r|\n/)) yield* line(rest);
  yield* line("");
}
