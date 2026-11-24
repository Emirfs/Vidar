# How does cockpit tell me something needs me?

While you work in another window, a chat or a run may stop to ask for an approval, finish its turn, or
fail. cockpit then shows a **desktop notification**, with a short chime if you want one. Everything happens
in the app window you have open; the service sends nothing extra for it.

## 1. Noticing a change
The service sends every window a fresh `state` snapshot whenever something changes: every chat and run
with its status, its pending approvals and questions, and for a failed run its failure. The window keeps
the previous snapshot's statuses (`statusesOf` in `apps/desktop/src/notices.ts`) and compares each new
snapshot with them (`noticesBetween`):

| Status change | Notice |
| --- | --- |
| anything → `waiting` | "waiting": the first pending approval (tool and what it does) or question |
| a run: `starting`/`working`/`waiting` → `idle` | "finished", or "failed" if its last word was an error (the run's `failure`) |
| a chat: `working`/`waiting` → `idle` | "finished" with the start of the answer, or "failed" |
| a run: anything → `failed` | "failed" with the failure's message |

A transient failure that the service retries by itself keeps the run `working`, so it raises nothing until
the retry, too, has ended.

Because only a *change* raises a notice, a run that stays waiting while its token count grows says nothing
again. The very first snapshot after the app opens only sets the starting point, so opening cockpit does not
replay old news. A stopped (`cancelled`) or cut-off (`interrupted`) run is no notice: you stopped it, or the
service did. Only your own conversations count; an owner who sees a teammate's run is not woken by it.

A chat's summary has no failure field, so a chat that turns idle is checked against its messages: an
`error` message after your last message means the turn failed. Only chats this window has opened have
their messages here; any other chat that turns idle counts as answered. The service stores the error before
it changes the status, and both arrive in that order on one WebSocket, so the message is already in the
store when the snapshot comes.

## 2. Deciding to show it
`useNotifications` in `apps/desktop/src/notify.ts` runs once for the whole window (mounted in `Shell`). It
shows notices only while the window is hidden or does not have the focus: when you are looking at cockpit,
the conversation list already shows what changed. Then it checks this device's settings, which live in the
browser's `localStorage` under `cockpit.notifications`, so the desktop app and a phone each keep their own:
notifications on or off, the sound on or off, and which of the three events count. All are on at first.

## 3. Showing it
The same UI runs in three places, and each has its own way to reach the system:
- **The desktop app (Tauri)** uses the notification plugin (`@tauri-apps/plugin-notification`, registered
  in `apps/desktop/src-tauri/src/lib.rs`, allowed by `notification:default` in
  `capabilities/default.json`). On Windows it shows a toast.
- **A browser** (the dev server or the phone app) uses the Web Notification API. Android's Chrome allows
  notifications only through the service worker, so there cockpit asks it to show one.
- **Anywhere else** nothing happens.

Either way the system must allow it once. A browser asks only after a click, so cockpit asks when you turn
notifications on or press **Send test notification** in Settings › Workspace.

## 4. The chime
The sound is not a file: `chime()` makes it with Web Audio, two soft sine tones (A5, then E6 a moment
later) that fade out in under half a second. The notifications themselves are sent silent, so the system's
sound does not play on top of it and "sound off" really means silence. Browsers start audio only after
the page has been clicked or typed in once, so the first click in the window unlocks it.

## 5. Clicking it
A click brings the window forward and opens the conversation, the way a click in the conversation list
does. In a browser the notification itself reports the click. The desktop app gives each notification a
number and remembers which conversation it belongs to; the plugin reports the click with that number
(`onAction`). Windows reports it only while the toast is on screen, not from the Action Center; where a
click is not reported, it simply does nothing.

## Try it
1. Open Settings › Workspace and press **Send test notification**: a notification and the chime.
2. Start a chat that will ask for an approval (approvals "Always ask"), then switch to another window. When
   the agent asks, the notification names the chat and the tool; click it to answer.
