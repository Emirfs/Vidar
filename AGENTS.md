# AGENTS.md

- Read `CONTEXT.md` first. Product rules live in `docs/product.md`, the current phase and its tasks in `docs/roadmap.md`, decisions in `docs/adr/`, domain language in `GLOSSARY.md`.
- English only in the repo: code, identifiers, comments, docs, commits, issues, PRs. The one exception is the app's translation catalogs in `apps/desktop/src/i18n/` (ADR 0024): product text users read, never code or docs.
- No secrets, tokens, phone numbers, chat IDs or personal data in the repo. Credentials live in the service's local config, outside git.
- Phase gate: work only on the current phase in `docs/roadmap.md`. A phase closes when its exit criterion has been demonstrated, not when its code exists.
- `packages/protocol` is the single source of truth for messages between the service and its clients. A protocol change updates the service and every client in the same commit.
- Engines are adapters behind one interface in `packages/engines`. Engine-specific logic stays inside its adapter.
- The default UI never shows a raw terminal: runs render from structured events (ADR 0003). Process or PTY output appears only in the opt-in raw drawer.
- Every channel (Telegram, WhatsApp, voice) is optional. The service must start and the desktop app must work with none of them configured.
- Every finished component gets a short note in `docs/learn/` that explains how it works using this repo's code: plain language, one question per note.
- Use the terms in `GLOSSARY.md`. When a new concept is settled, add it there.
- Pull request titles are Conventional Commits (`feat:`, `fix(scope):`, `docs:` …): a squash merge makes the title the commit, and release-please picks the next version from it (ADR 0044). A pull request that changes `PROTOCOL_VERSION` is marked `!` (`feat!: …`).
