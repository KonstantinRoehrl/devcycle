---
type: llm
---
The request is vague on purpose, so the session has clarifying questions to ask.

PASS when every clarifying question the session asks before it writes anything arrives together, in one turn (one AskUserQuestion call carrying several questions, or one message listing them).

FAIL when the questions arrive one per turn, with the next question depending on the previous answer having been given first, or when the session starts writing a spec or code before it asks.
