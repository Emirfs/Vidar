# How do I stress-test a plan before writing code?

In a **Cockpit Agent** chat or run, start a message with `/grill-me`, then describe the decision. For example: `/grill-me We want teammates to share private meeting notes. Which permissions should we settle first?` The bundled workflow asks for decisions in dependency order, recommends an answer and waits. Answer normally; do not repeat the command for every round. Asking for an interview is not permission to implement the plan.

Inspired by Matt Pocock's [Grill Me](https://github.com/mattpocock/skills/tree/main/skills/productivity/grill-me) and [grilling](https://github.com/mattpocock/skills/tree/main/skills/productivity/grilling) workflows. Cockpit uses its own instructions and does not delegate research automatically.

`packages/harness/skills/grill-me/SKILL.md` is a manual skill. Its name and instructions are absent from the ordinary model catalog: Cockpit loads it on a matching slash command without spending a model call to discover it. To customize it, put a `SKILL.md` with `name: grill-me` and `disable-model-invocation: true` in your project's `.cockpit/skills/grill-me/` before starting a new session. The project copy takes precedence over user and bundled copies. The interview is a model workflow, not an access-control boundary; ordinary tool approvals still apply.
