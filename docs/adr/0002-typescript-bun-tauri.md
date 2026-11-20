# TypeScript everywhere: Bun service, Tauri desktop, PWA phone

The project is built and maintained mostly by AI agents, so the deciding factors were how well models
write the language, whether a type checker catches their mistakes before runtime, and how much of the
code we borrow is already in that language. Pi, omp, Baileys, the Claude Agent SDK and xterm.js are
all TypeScript. Bun runs the service: it has SQLite, WebSocket and a ConPTY-backed PTY built in. Tauri
wraps the React UI with a small binary, and the same UI ships as a PWA.

## Considered Options

- **Python:** the easiest way to port Hermes, but the UI would still be TypeScript, so two languages.
- **Go or Rust service:** a strong runtime, but a second language, and most of the code we borrow is TypeScript.
- **Flutter:** one UI codebase for desktop and phone, but a weak ecosystem for terminals and agent SDKs.
- **Electron instead of Tauri:** all TypeScript, but a much larger app. Tauri's Rust side stays a thin shell nobody edits.
