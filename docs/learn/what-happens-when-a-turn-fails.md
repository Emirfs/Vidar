# What happens when a turn fails?

A turn can end badly for very different reasons: an expired login, a used-up limit, a provider that was
busy for a moment, an engine that is not installed, an agent that gave up. The fix is different each time,
so Vidar sorts every failure into a **failure class** and shows the usual fix next to it. The classes
that clear up by themselves get one automatic second try.

## 1. Sorting the message into a class
`classifyFailure` (`packages/protocol/src/failures.ts`) reads the failure's text and tries a list of
patterns in order; the first that matches wins:

| Class | Typical text | Retried? |
| --- | --- | --- |
| `auth` | `401`, "unauthorized", "invalid x-api-key", "OAuth refresh failed" | no |
| `limit` | `429`, "rate limit", "quota", "budget" | no |
| `timeout` | "timed out", "ECONNRESET", "fetch failed" | once |
| `provider` | `503`, "overloaded", "internal server error" | once |
| `agent` | "output limit", "without an answer" | no |
| `runtime` | "ENOENT", "spawn", "not installed" | no |
| `other` | anything else | no |

The order matters: "429 … timed out" is a limit, not a timeout. `TRANSIENT_FAILURES` in the same file says
which classes are worth a retry. The protocol package holds both so the service and the app agree without
asking each other. The fix sentence shown next to each class is the app's own text, `FAILURE_FIX` in
`apps/desktop/src/RunView.tsx`, so it can be translated. An `agent` failure is usually an answer cut by the
output limit; *What happens when an answer hits the output limit?* explains it.

## 2. When does a run's turn count as failed?
`RunManager` (`apps/service/src/runs.ts`) watches the end of every turn in `#settle`:

- the engine reports `status: failed` (Claude Code or omp crashed, a model reference is wrong), or
- the turn ends `idle` but its last word was an `error`. This is how Vidar's own engine reports a
  model call that failed: it writes the error and stops the turn, without failing the whole engine.

Any `error` before the agent's next message does not count: the agent went on after it. Errors of a
helper agent (they start with the helper's name) do not count either; they go back to the agent that
started the helper.

The run's summary then carries `failure: { class, message, retries }`. The next message you send starts a
new turn and clears it.

## 3. The one retry
If the class is `timeout` or `provider` and this turn was not retried yet, the run does not end. Instead:

1. it records `status: working` with the detail "Retrying once after a temporary failure: …", which the
   timeline shows as a note;
2. after a few seconds (`RETRY_AFTER_MS`) it sends a short follow-up, "The last attempt stopped on a
   temporary error. Please continue where you left off.", exactly like your own next message: to the same
   engine, or, if that engine failed, to a new one that resumes the run with the same account and session
   (`#resume`, the same path `run_send` takes after a release);
3. `failure.retries` becomes 1.

Because the turn never came to rest in between, a task, a schedule or the Telegram gateway sees only one
turn, which either succeeded on the second try or failed for good. A second failure in the same turn is
never retried, and `auth`, `limit`, `runtime`, `agent` and `other` never are: retrying a wrong API key only
burns time.

A run on another machine is retried by that machine's own service; the main service only counts the retry
note it receives.

## 4. What you see
- **Runs:** `RunView` (`apps/desktop/src/RunView.tsx`) shows a red banner above the message box: the
  class ("Sign-in problem", "Timed out"…), the fix, and "Retried once on its own." While the retry is
  waiting, it says so.
- **Chats** have no failed status of their own (the chat simply takes the next message), so the app
  classifies each error row itself with the same `classifyFailure` and prints the class and fix under it.
  When an `agent` error is the chat's last word, a Continue button next to the fix lets the agent go on.
- **The service log:** every failure also writes one `failure` line with its time, id, engine, model and
  class to `service.log`, so a turn that failed overnight can be found afterwards (*How do I read the
  service log?*).

The tests in `apps/service/src/runs.test.ts` show both paths: a `503` is retried once and the following
timeout is not, and a `401` is never retried.
