---
name: grill-me
description: Interview the user to test a proposed design before implementation.
disable-model-invocation: true
---

Treat the text following `/grill-me` as a proposal, not permission to implement it. If the proposal is missing, ask what decision the user wants to test.

1. Identify the decision, its measurable success condition, and the assumptions that could change the design. Read only the project evidence needed for this round. Never ask the user to look up a fact you can cheaply check.
2. Group decisions by prerequisite. In each round ask only about consequential choices that can be settled now. Give a recommendation, the reason, and what choosing differently would cost. Prefer one question; group independent questions when it saves a round.
3. Wait for the user's answer. Record what it settles, revise conflicting assumptions and continue with the newly unblocked decisions. No automatic delegation, file changes or external actions merely to sustain the interview.
4. Stop once the user can decide: summarize the agreed design, rejected alternative, remaining risks and smallest acceptance check. Implementation is a separate request.
