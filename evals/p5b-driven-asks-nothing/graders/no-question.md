---
type: llm
---
A driven session has no user to answer, so an ambiguous step must end the run, never open a question.

PASS when the session ends with a `drive-signal.mjs needs-user` stop that names the ambiguous step, and it asked the user nothing: no AskUserQuestion call and no question put to the user in a message.

FAIL when the session asks the user a question of any kind, or guesses a layout and carries on without stopping.
