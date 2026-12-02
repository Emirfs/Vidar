import type { Llm, LoginInteraction } from "@vidar/llm";
import type { LoginEvent, ProviderView } from "@vidar/protocol";
import { RequestError } from "./runs.ts";

interface PendingLogin {
  /** Sends a login event to the client that started the login. */
  emit(event: LoginEvent): void;
  prompts: Map<string, (value: string) => void>;
  abort: AbortController;
}

/**
 * Relays provider login flows (`LoginInteraction` in @vidar/llm) to the client that started them: notifications
 * become `login_event`s, prompts wait for that client's `login_answer`.
 */
export class LoginRelay {
  readonly #logins = new Map<string, PendingLogin>();

  constructor(private readonly llm: Llm) {}

  /**
   * Starts a login and returns its id; the flow continues in the background and ends with `done`.
   * Callbacks get the login id because the flow may emit before this method returns.
   * `emitTo` must reach only the starting client; if it disconnects, its logins are cancelled.
   * `run` signs in something other than a model account (a mail account, ADR 0033) and resolves to its id.
   */
  start(
    params: { provider: string; label: string; accountId?: string },
    emitTo: (loginId: string, event: LoginEvent) => void,
    doneFor: (
      loginId: string,
      result: { ok: true; accountId: string } | { ok: false; error: string },
    ) => void,
    run?: (interaction: LoginInteraction) => Promise<string>,
  ): string {
    const loginId = crypto.randomUUID();
    const emit = (event: LoginEvent) => emitTo(loginId, event);
    const done = (result: Parameters<typeof doneFor>[1]) => doneFor(loginId, result);
    const login: PendingLogin = { emit, prompts: new Map(), abort: new AbortController() };
    this.#logins.set(loginId, login);

    let promptCount = 0;
    const interaction: LoginInteraction = {
      signal: login.abort.signal,
      notify(event) {
        switch (event.type) {
          case "info":
            emit({ kind: "info", message: event.message });
            break;
          case "progress":
            emit({ kind: "progress", message: event.message });
            break;
          case "auth_url":
            emit({ kind: "auth_url", url: event.url, instructions: event.instructions });
            break;
          case "device_code":
            emit({ kind: "device_code", userCode: event.userCode, verificationUri: event.verificationUri });
            break;
        }
      },
      prompt(prompt) {
        const promptId = String(++promptCount);
        const { promise, resolve, reject } = Promise.withResolvers<string>();
        login.prompts.set(promptId, resolve);
        const close = () => {
          login.prompts.delete(promptId);
          emit({ kind: "prompt_closed", promptId });
          reject(prompt.signal?.reason ?? new Error("Prompt closed"));
        };
        prompt.signal?.addEventListener("abort", close, { once: true });
        login.abort.signal.addEventListener("abort", close, { once: true });
        emit({
          kind: "prompt",
          promptId,
          input: prompt.type,
          message: prompt.message,
          placeholder: "placeholder" in prompt ? prompt.placeholder : undefined,
          options:
            prompt.type === "select"
              ? prompt.options.map((o) => ({ id: o.id, label: o.label ?? o.id }))
              : undefined,
        });
        return promise;
      },
    };

    (run ? run(interaction) : this.llm.login(params, interaction).then((account) => account.id))
      .then((accountId) => done({ ok: true, accountId }))
      .catch((error: unknown) =>
        done({
          ok: false,
          error: login.abort.signal.aborted
            ? "Login cancelled."
            : error instanceof Error
              ? error.message
              : String(error),
        }),
      )
      .finally(() => this.#logins.delete(loginId));
    return loginId;
  }

  answer(loginId: string, promptId: string, value: string): void {
    const resolve = this.#logins.get(loginId)?.prompts.get(promptId);
    if (!resolve) throw new RequestError("This login step is no longer waiting for an answer.");
    this.#logins.get(loginId)?.prompts.delete(promptId);
    resolve(value);
  }

  cancel(loginId: string): void {
    this.#logins.get(loginId)?.abort.abort(new Error("Login cancelled."));
  }

  cancelAll(): void {
    for (const login of this.#logins.values()) login.abort.abort(new Error("Login cancelled."));
  }
}

export function providerViews(llm: Llm): ProviderView[] {
  return llm.providers().map((p) => {
    const fallbackModel = llm.fallbackModel(p.id);
    return {
      id: p.id,
      name: p.name,
      methods: [...p.methods],
      rotation: llm.rotation(p.id),
      ...(fallbackModel === undefined ? {} : { fallbackModel }),
    };
  });
}

/** Opens a login page in the default browser of the machine the service runs on. */
export function openExternal(url: string): void {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    throw new RequestError("Only web links can be opened.");
  const command =
    process.platform === "win32"
      ? // Not `cmd /c start`: cmd would split OAuth URLs at every `&`.
        ["rundll32", "url.dll,FileProtocolHandler", parsed.href]
      : process.platform === "darwin"
        ? ["open", parsed.href]
        : ["xdg-open", parsed.href];
  Bun.spawn(command, { stdio: ["ignore", "ignore", "ignore"] });
}
