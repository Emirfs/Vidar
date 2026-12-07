# Why did the agent mark a step not tried?

A step marked **not tried** (`untried` in the plan) is work the agent did but could not show working. It
always comes with a reason, shown under the step in the plan and in the turn's report.

## Where it comes from

With the proof gate on (ADR 0041), `done` is refused without proof. A step that touches the desktop or the
phone also needs a picture of the page at that width, taken in this message (`todo.ts`). The agent then has
two honest choices:

- get the proof: run the test, take the picture with `ui_responsive`, read the result back;
- mark the step `untried` and say why.

The tool refuses an `untried` step without a reason.

## Common reasons

- **No window and no browser.** The `ui_*` tools need the preview pane or the service's headless Edge or
  Chrome (ADR 0026). Without either, there is no picture to take.
- **The installed app is behind main.** A change on a branch, or after a protocol bump, only shows in the
  installed app once it is rebuilt and updated. The agent cannot picture what is not running yet.
- **It needs a real thing.** A real model account, a real board on the bench or a real phone, when the
  agent has none of them.
- **It needs you.** A sign-in, a code from your phone, or a decision you have not made yet.

## What to do with one

- **Check it yourself and tell the agent.** "I checked the dialog on my phone, it is fine" is proof too:
  the agent can mark the step done with your words.
- **Give the agent what it lacked.** For example, open the preview pane, or start the dev server, and ask
  it to try again.
- **Leave it.** The step stays visible as unfinished in the plan and the report. It is never counted as
  done, which is the point: you see what is left without asking.

## Why not just call it done?

An audit of two weeks of requests found most work done in code but almost none checked where the owner
would see it. Things that "worked" then failed in the installed app or on the phone. A step marked not
tried says exactly that, in place of a "done" nobody had checked.
