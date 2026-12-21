# When does an old tool result leave the conversation?

An agent reads a file, edits it, and reads it again. From then on the first read is dead weight: it shows
the file as it no longer is, and every later call pays for it again. Vidar's engine takes such results out
before each model call, as soon as that is cheap, instead of waiting until the conversation is so full
that it has to be compacted.

## 1. Which results are stale
`pruneStaleResults` in `packages/harness/src/archive.ts` walks the conversation from the newest message
back. Each tool result gets a key: what it read or pictured.

- `readKey` (`reread.ts`) is the key for reads and searches. A `read` is its file and line range, however
  the model wrote them: `a.ts:10-40` and `offset: 10, limit: 31` are the same read, and so are `./a.ts` and
  `a.ts`. A search is its arguments.
- `pictureKey` is the key for pictures: the preview's page by its address, a CAD design or a board by its id
  and view.

A result is **superseded** when a later result has its key. A failed result is replaced by any later one, a
good result only by a later good one. A result is **useless** when an earlier result still in the
conversation has exactly the same text. The re-read guard normally stops such a repeat before it comes in,
but it forgets everything after a compaction or a rewind.

`load_tools` and `skill` results never go: the agent works by them.

## 2. When rewriting is cheap
Changing an old message makes the provider write everything after it into its prompt cache again (see
`why-does-saving-tokens-start-with-the-prompt-cache.md`). So a stale result goes only when one of these
holds:

- **The suffix is small.** At most 8 000 tokens follow it (`STALE_SUFFIX_TOKENS`), and its call is within
  the provider's lookback of 20 content blocks (`CACHE_LOOKBACK_BLOCKS`). Anthropic looks for an earlier
  cache entry only that far back. Past it, the next request would find no entry and write the whole
  conversation again. In the read → edit → read loop this is almost always true.
- **The cache has expired.** `cacheExpired` in `engine.ts` asks when the main agent's latest request (or
  keep-warm refresh) went out and how long its entry lives. After that, rewriting anything costs nothing
  more, and every stale result goes at once.

Otherwise the result stays for now, until the cache expires or a compaction rebuilds the conversation
anyway.

## 3. What replaces it
The result is archived word for word first (ADR 0028), then replaced by a stub such as:

```
[Pruned: superseded by the later read result of call r2. This one is archived as ctx:3f9a…#0; context_get returns it whole.]
```

The stub starts with `[Pruned: `, so it is never pruned again, and the next request starts with the same
bytes. `pruneStale` in `engine.ts` then does three things:

- It tells the re-read guard to forget the pruned calls (`RereadGuard.forget`), so a repeat of one of them
  comes back whole instead of pointing at a stub.
- It takes the freed tokens off the last measured prompt (`Agent.measured`), so the compaction threshold
  sees the smaller conversation.
- It stores the change as `{ kind: "pruned", results }`. `toModelMessages` (`conversation.ts`) puts the same
  stubs back when a chat or run is rebuilt after a restart.

## 4. Pictures count at their size
A screenshot was once counted as the seven characters of `[image]`, so archiving never chose one. Now
`imageTokens` (`packages/llm/src/tokens.ts`) reads the picture's width and height from its PNG, JPEG, GIF
or WebP header and counts it as Anthropic bills it: shrunk to 1 568 pixels on the long edge and about
1.15 megapixels, then one token per 750 pixels. A 1280×800 screenshot is about 1 366 tokens.
