# What is a PTY?

A program like PowerShell or `git log` behaves differently depending on where its output goes. When
it writes into a pipe or a file, it prints plain text. When it writes into a terminal, it adds colors,
moves the cursor and redraws the screen. It also asks the terminal how wide it is.

A **PTY** (pseudo-terminal) is a fake terminal that one program hands to another. The child believes
it is talking to a real terminal window, but every byte it writes comes to us instead, and every byte
we write reaches it as if a person had typed it. Windows calls its implementation **ConPTY**.

## Where cockpit uses it
Only in the **raw drawer**. Engines such as Claude Code and omp do not run in a PTY: they talk to us
in structured JSON (ADR 0003). The PTY is for plain commands where there is nothing better than raw
output.

## What it looks like in code
```ts
const proc = Bun.spawn(["powershell.exe", "-NoLogo"], {
  terminal: {
    cols: 80,
    rows: 24,
    data(_terminal, bytes) {
      // bytes is the screen output: text plus escape codes for color and cursor movement
    },
  },
});
proc.terminal.write("dir\r");   // "type" a command; \r is the Enter key
proc.terminal.resize(120, 30);  // the window got wider; the shell now reports 120 columns
```

## Things to remember
- The output is not plain text. It contains **escape codes** like `ESC[32m` (green). A terminal widget such as xterm.js turns them back into a picture of the screen.
- Size matters. If we never call `resize`, programs keep wrapping lines at the old width.
- Enter is `\r`, not `\n`, because we are imitating a keyboard.
