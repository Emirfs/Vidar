# How does an artifact preview stay apart from cockpit?

When cockpit's agent makes something you will look at, such as a small web page, a chart, an SVG, a long
document or a diagram, it calls its `artifact` tool (`packages/harness/src/artifacts.ts`). The tool writes
nothing to disk. It emits an `artifact` event with an id, a title, a type and the whole content, and the
service stores that event with the chat or run like any other. Calling the tool again with the same id
makes the next version. The thread shows a card, and the panel beside the conversation opens on the newest
artifact by itself (`Artifacts.tsx`).

Documents, diagrams and code render with the app's own Markdown renderer, so they are just text. A page
is different: the agent wrote it, it may hold scripts, and the agent may have read a web page that tried
to steer it. So a page never runs inside cockpit's own document, where a script could reach your chats or
the service.

Instead the app sends the page to the service with `artifact_preview`. The service keeps it in memory under
a random 32-character token (`ArtifactPreviews` in `apps/service/src/artifacts.ts`) and serves it at
`/artifacts/<token>`, on the loopback listener for the desktop app and on remote access for a paired phone.
An iframe in the panel loads that address. The response carries its own content security policy:

- `sandbox allow-scripts …` without `allow-same-origin`: the page runs in an opaque origin, so it cannot
  read cockpit's storage, cookies or the frame around it, and it cannot navigate the app.
- `connect-src 'none'`, `form-action 'none'`, images only from `data:` and `blob:`: it cannot send what it
  shows anywhere.
- Scripts only inline or from cdnjs, jsdelivr and unpkg, like Claude's artifacts, so charting libraries
  work.
- `frame-ancestors` names the app's own origins, so other sites cannot frame it.

The token is the only key: the loopback listener has no login, but nobody can guess the address of a page,
and the service forgets the oldest preview after 64 newer ones and every preview when it restarts. The app
asks for a new one whenever you open the artifact again. An SVG is wrapped in a small page and previewed
the same way, because an SVG can hold scripts too.

The **Artifacts** page lists the newest version of every artifact in the conversations you may see
(`artifact_list`), and clicking one opens its conversation with the panel on it.
