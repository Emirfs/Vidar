# How does the agent read and edit files?

cockpit's own agent changes your project only through tools. The file tools live in
`packages/harness/src/files/`: `read`, `grep`, `glob`, `ast_grep`, `edit`, `write`, `move` and
`delete`. This note follows a file from the first read to a safe edit.

## 1. Reading gives every line an address
`read` does not return bare text. Each line comes back with its number and a short hash of its
content, the **anchor**:

```text
[src/app.ts · 120 lines · tag 3fa9c1]
1#d31:import { start } from "./server.ts";
2#000:
3#8e2:const port = 7420;
```

- `3#8e2` means "line 3, whose text hashes to `8e2`". The hash is three hex digits of the line's
  CRC-32 (`lineHash` in `text.ts`). It is short because it sits in front of every line the model
  reads; it only has to notice "this line is no longer what you saw".
- The **tag** in the header is a hash of the whole file (`textTag`). Any change to any byte changes
  it.

Neither is part of the file. They are how the model points at lines later.

## 2. Big files, ranges and other kinds of files
A file over 1000 lines (or 60 000 characters) is not dumped whole. `read` shows the first 60 lines
and an **outline**: the lines where top-level declarations or headings start, found with simple
per-language patterns (`outline.ts`). The model then asks for what it needs with a range,
`src/app.ts:400-480`, or with `offset`/`limit`. One read shows at most 2000 lines.

The same tool also:

- lists a directory (directories end with `/`);
- pretty-prints part of a JSON file with `json_path`, e.g. `compilerOptions.paths` (comments and
  trailing commas are allowed, as in `tsconfig.json`);
- extracts the text of a PDF, page by page (with `unpdf`, a packaged pdf.js: decoding PDF fonts by hand
  goes wrong too often);
- lists ZIP and tar archives and reads one entry, `bundle.tar.gz:docs/readme.txt`. `archive.ts`
  understands just enough of both formats to do that, with Node's `zlib` for the compression;
- refuses other binary files with their type and size (`PNG image, 12.3 KB`), recognised by
  their first bytes.

## 3. Editing by anchors
`edit` takes the path, the tag, and a list of operations that name lines by their anchors:

```json
{
  "path": "src/app.ts",
  "tag": "3fa9c1",
  "ops": [
    { "op": "replace", "start": "3#8e2", "lines": ["const port = Number(process.env.PORT ?? 7420);"] },
    { "op": "insert_after", "start": "1#d31", "lines": ["import { log } from \"./log.ts\";"] }
  ]
}
```

`applyLineOps` in `edit.ts` does four things in order:

1. **Checks every anchor.** If line 3 no longer hashes to `8e2`, the whole edit is refused and the
   error shows the current lines around it with fresh anchors. The model never edits a line it has
   not seen. If the tag changed but every addressed line is still the same (someone changed a
   different part of the file), the edit goes ahead and says so.
2. **Refuses overlaps.** Two operations may not change the same line.
3. **Applies bottom-up.** All anchors refer to the file as it was read. Working from the last line
   up means an insert near the top does not shift the lines a later operation points at.
4. **Keeps the file's habits.** Every line remembers its own ending, so a CRLF file stays CRLF, a
   file without a final newline stays without one, and a UTF-8 byte order mark is put back.

The result shows the changed region with new anchors and the new tag, so the model can make the
next edit without reading the file again.

For a tiny change there is also `old_text`/`new_text`: the exact text must appear once in the
file.

## 4. What you approve
`edit`, `write`, `move` and `delete` wait for your approval. The card shows a compact diff:

```text
src/app.ts (-1 +2 lines)
@@ line 1
+import { log } from "./log.ts";
@@ line 3
-const port = 7420;
+const port = Number(process.env.PORT ?? 7420);
```

Lines that an operation removes and puts back unchanged are trimmed from the diff, so it shows what
really changes. Between your approval and the write the file is read again and the anchors are
checked again: if an addressed line changed while the card was open, the edit is refused rather than
applied blindly. Right before a file is created, changed, moved or deleted the tool calls
`beforeWrite`, which lets the run keep the old content for undo.

## 5. Finding things
- `grep` searches contents with a regular expression (or plain text with `literal`). Its output uses
  the same anchors and tags as `read`, so a match can be edited directly. It uses ripgrep when `rg`
  is on PATH and a JavaScript walk otherwise; both give the same result. On cockpit's own repo
  (about 200 files) a search takes about 10 ms in JavaScript and 20 ms with ripgrep (most of that is
  starting the process); on a 40 000-file folder both take about a second.
- `glob` finds files by name, newest first.
- `ast_grep` searches by code structure with `@ast-grep/napi`: `console.log($$$ARGS)` finds every
  call whatever its arguments or line breaks, and reports what `$ARGS` matched.

All three honour `.gitignore` (and `.ignore`) files at every level (`walk.ts`), never enter `.git` or
`node_modules`, skip binary files, and cap their output so one search cannot fill the model's
context.

## 6. Where paths lead
Every path goes through `resolvePath` (`paths.ts`) first. A relative path starts at the agent's working
directory, `~` is the home folder, and an absolute path on any drive works as it is: the agent can read
and change files in any folder on the computer, and moves its working directory with the `cd` tool when
the work is in another project. Only a consultation from another computer is confined: there `..`, other
drives and links that lead out of the folder are refused before anything is read.
