# How do the owner's rules work?

The gates (ADR 0041) hold Vidar's agent to fixed checks: read before changing, a check per plan step, proof
before "done". The owner's rules (`packages/harness/src/hooks.ts`) hold it to what **you** write down, in the
same place: the loop, not the prompt. The model cannot talk its way past them.

## Where they live

One Markdown file per rule, in `.vidar/rules/` of a project folder (that folder's) or of your home folder
(yours, everywhere). A folder's rule hides yours of the same name. The file name is the rule's name.

```markdown
---
when: before
tools: [shell]
match: "git push.*--force"
action: deny
---
Never force-push; open a pull request instead.
```

They are read with the folder's `AGENTS.md` and skills, once per session and again after a `cd`. A file that
is not a valid rule is left out and named in an error on the timeline.

## The four kinds

| `when` | Checked | What happens |
| --- | --- | --- |
| `before` | before a tool call runs; `match` on the call's arguments as JSON; `tools` narrows it | `deny`: the call is refused with the rule's text. `ask`: the call waits for your approval in every mode, YOLO too, with the rule's text on the card. `note` (default): the text is added to the call's result |
| `after` | after a call; `match` on its output | the text is added to the result |
| `stream` | while the model writes its answer (its text and the arguments of its calls) | on a match the answer is stopped at once, thrown away, and asked again with the rule's text in front; once per rule and turn, so it cannot loop |
| `path` | when a call names a file matching `paths` (globs relative to the working directory) | the first time in a conversation, the rule's text joins that call's result; it stays in force after a summary |

`match` is a regular expression, without case. A rule with no `match` meets every call of its tools.

## Why this way

- **In the loop.** A `deny` is a tool error the model gets back, exactly like the read-first gate's; an `ask`
  goes through the same approval cards (one at a time). The model only reads a rule's text where it applies.
- **The prompt cache stays whole.** Rules never touch the system prompt or the tool list: their text goes into
  tool results and hidden messages, which come after the cached part.
- **Nothing lost to a summary.** The `path` rules a conversation met are written into the summary message
  (`compactedMessages`, "The owner's rules for files you touched"). When results are archived or the
  conversation is rewound or cleared, they are forgotten and simply come back the next time their files are
  touched.
- **Stopping early pays.** A stream rule catches a wrong turn while the model writes it, before a whole answer
  (or a whole file) is paid for and run.

A `stream` stop throws away an answer you may have seen being written in the chat's live draft; the thread
keeps only the answer written again.
