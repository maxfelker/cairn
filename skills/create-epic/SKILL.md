---
name: create-epic
description: Plan an idea, notes, or a transcript as an epic in your SDLC tool.
argument-hint: <idea, notes, or transcript>
disable-model-invocation: true
license: GPL-3.0-only
---

# Create an epic

The developer started Cairn's "Plan an idea" workflow with this command.

The idea from the developer:

<idea>
$ARGUMENTS
</idea>

1. If the idea above is empty, ask the developer for the idea, notes, or
   transcript to plan. Wait for the answer, and use it as the idea.
2. Call the Skill tool with `skill` set to `cairn:cairn` and `args` set to
   `Plan an idea: ` followed by the idea.
3. Follow the "Plan an idea" workflow of the Cairn skill. Do not do the steps
   of that workflow from this file.
