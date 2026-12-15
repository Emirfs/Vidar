# How does the ledger count?

Every time an AI model answers, the provider reports how many **tokens** it read (input), wrote (output),
and took from or put into its **prompt cache**. Multiply by the model's price per million tokens and you
have the call's cost. The ledger keeps one row per call, so any total (today, this model, this folder) is a
sum over rows.

## Where the rows come from
- **Vidar's own agent and chats.** Every model call goes through one wrapper (`ledger.meter()` in
  `apps/service/src/ledger.ts`). When the call finishes it writes a row with the model, the account the
  rotation picked, the folder of the run, the chat or run that made it, the bot whose chat that is, the
  tokens and the cost. A memory distillation of a chat (`distill:chat:<id>`) counts for that chat.
- **Claude Code and omp.** These tools write a log line for every answer into files in your home folder.
  Vidar reads those files every minute, only the part added since the last read (it remembers a byte
  offset per file), and turns each answer into a row. The row's id comes from the log (the message id), so
  reading a file twice never counts a call twice. Runs that Vidar started with these engines are counted
  here too, and only here (ADR 0008).

## Billed and estimated
- **Billed**: calls through an API key. That money is really spent.
- **Estimated**: calls under a subscription login (Claude, ChatGPT…) cost nothing extra; the ledger shows
  what they *would* cost at API prices, so you can compare. Everything read from other engines' logs is an
  estimate too, because the log does not say how it was paid.

The two are always shown side by side, never added together.

## Reading it back
`ledger_query` asks for the rows since a moment, grouped hour by hour (UTC) by engine, provider, model,
account, folder, person, bot and conversation, with the titles of the chats and runs they name. Schema 61
(`USAGE_SESSION_MIGRATION` in `db.ts`) gave the rows from before it their conversation from their id
(`chat:<chat>:<uuid>`) and their bot from the bots' chats.

## Budgets
A budget is a daily dollar limit on billed spend: for everything, one provider, one account or one person.
From 80% it warns (status bar, Home). At 100% it does what you chose:

- **Only warn**.
- **Stop calls until midnight**: Vidar refuses the next call with a message; a run stays ready to retry.
  An account's own budget only takes that account out of the rotation, so the next account takes over.
- **Switch to another model**: the call goes to the model you picked instead.

Budgets check before each call, so a call that is already running finishes. They cannot stop Claude Code
or omp, only count them.

## Why the first runs and chats once showed millions of tokens
A run or chat keeps its own totals beside the ledger: its input (cache reads included) and, since schema
47, the part of it read back from the prompt cache, so its new tokens are input minus cache reads. Runs
and chats from before schema 47 had no cache reads stored, so every cache read counted as new input: one
run of 1 December showed 35.8M tokens for 1.1M new ones. The ledger kept each call's cache reads all along,
so migration 60 (`CACHE_READ_REPAIR_MIGRATION` in `db.ts`) gives each run (`vidar:<run>:…`, `cockpit:<run>:…`)
and chat (`chat:<chat>:…`) the ledger's sum of its cache reads where it stored less, never more than its
input. The ledger itself was right and is not changed.

## Try it
Open **Usage** (sidebar, or the status bar): "Bu hafta neye gitti" adds the week up per bot, and a click on
one shows its days and its costliest conversations. Budgets are under **Details**. How the plans on top are
forecast: [how does Usage forecast a plan limit](how-does-usage-forecast-a-plan-limit.md).
