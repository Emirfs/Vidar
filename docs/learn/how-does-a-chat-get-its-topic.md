# How does a chat get its topic?

The sidebar groups conversations by folder, and inside a folder by **topic** (ADR 0043): "Login page",
"Firmware OTA". Nobody has to file a chat by hand; its own agent names the topic, and you can move it.
This note follows a topic from the agent to the sidebar.

## 1. Where the topic lives
`ChatSummary.topic` (`packages/protocol/src/chats.ts`) is an optional string, kept in the `topic` column of
the `chats` table (migration 51 in `apps/service/src/db.ts`). The `chat_topic` request sets it or, with
`null`, takes the chat out of any topic; `ChatManager.setTopic` (`apps/service/src/chats.ts`) stores it
and tells every client the list changed.

## 2. The agent names it
When `ChatManager` starts a chat's agent it passes a `TopicAccess` (`packages/harness/src/topic.ts`): the
chat's topic now, the topics of the owner's other chats in the same folder (`topicsNear`, most used
first), and a way to set it. A bot's chat gets none: it is filed by its bot.

With that access the agent has the `chat_topic` tool. While the chat has no topic, `topicReminder` adds one
line to the context reminder in front of each of your messages: call `chat_topic` once, early, and reuse a
topic of this folder when one fits, with the list. Once a topic is set the line is no longer added, so later
turns pay nothing for it. The line never goes into the system prompt: taking it out again on turn 2 would
rewrite the whole cached conversation (ADR 0062).
The tool trims the name, refuses an empty or too long one, and turns `firmware ota` into an existing
`Firmware OTA`.

The call's row does not show in the thread (`showsCard` in `RunView.tsx`): the sidebar already shows it.

## 3. You move it
With the list grouped by project, a chat dragged onto a topic heading moves under it; onto its folder
heading, out of any topic. Both send `chat_topic`.

## 4. The sidebar
Grouped by project, `ConversationList` groups by folder (`folderGroup`), then splits each folder's chats
into topics, the topic that moved last first, with the chats without a topic after them. `GroupHead` is
the heading: a click
folds it (`useFolded`, kept in `localStorage` as `vidar.sidebar.folded`). A folded heading still shows how
many it holds, a `*` when one works, the amber dot when one waits for you and the blue dot when one is new.
While you type in the filter every group is open, so what matches always shows.
