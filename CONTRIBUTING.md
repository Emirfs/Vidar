# Contributing to Vidar

Thanks for wanting to help. Issues, ideas and pull requests are all welcome.

## Before you start

- For a bug, open an issue with the steps to reproduce it, what you expected and what happened.
- For a new feature or a larger change, open an issue first so we can agree on the shape before you
  write the code. Small fixes (typos, docs, obvious bugs) can go straight to a pull request.
- Read [`CONTEXT.md`](CONTEXT.md) for the big picture, [`GLOSSARY.md`](GLOSSARY.md) for the words this
  project uses and [`docs/adr/`](docs/adr/) for the decisions behind the design.

## Setup

Vidar uses [Bun](https://bun.sh).

```sh
bun install
bun run dev:service   # the local service, restarts on change
bun run dev:web       # the desktop UI in the browser
```

## Rules of the repo

- English only in code, comments, docs, commits and pull requests. The one exception is the app's
  translation catalogs in `apps/desktop/src/i18n/`.
- No secrets, tokens, phone numbers or personal data in the repo.
- `packages/protocol` is the single source of truth for messages between the service and its clients.
  A protocol change updates the service and every client in the same pull request.
- Engine-specific logic stays inside its adapter in `packages/engines`.
- A new component gets a short note in `docs/learn/`: plain language, one question per note.

## Pull requests

- Keep each pull request focused on one thing; small commits with clear messages
  ([Conventional Commits](https://www.conventionalcommits.org/) style: `feat:`, `fix:`, `docs:` …).
- The pull request's title is a Conventional Commit too. Pull requests are squash-merged, so the title
  becomes the commit on `main`, and release-please reads it to choose the next version and write the
  changelog (ADR 0044): `feat` and `fix` make a patch release, `!` (`feat!: …`) a minor one. A pull request
  that changes `PROTOCOL_VERSION` must carry `!`; the `pr-title` check says so.
- A `PROTOCOL_VERSION` bump also decides `MIN_CLIENT_PROTOCOL` (ADR 0044, the protocol window): an additive
  change (a new optional field, a new request type, a new ack field) keeps it, so the installed app goes on
  working with the newer service; a change that removes, renames or changes the meaning of a field, or adds a
  value to an enum the app parses, raises it to the new version.
- Add or update tests for what you change.
- Run the checks before you push:

  ```sh
  bun run check   # typecheck + lint + tests
  ```

## License of contributions

Vidar is licensed under [Apache-2.0](LICENSE). By opening a pull request you agree that your
contribution is licensed under the same terms (Apache-2.0, section 5). No separate CLA is needed.

## Security

Please do not open a public issue for a security problem. Use
[GitHub's private vulnerability reporting](https://github.com/Emirfs/Vidar/security/advisories/new) instead.
