---
name: architecture
description: Record how an epic should be built, as one architecture comment on the epic.
argument-hint: <epic number>
disable-model-invocation: true
license: GPL-3.0-only
---

# Record an epic's architecture

The developer started Cairn's "Record an epic's architecture" workflow with this command.

The epic from the developer:

<epic>
$ARGUMENTS
</epic>

1. If the epic above is empty, ask the developer which epic to design.
   Wait for the answer, and use it as the epic.
2. Call the Skill tool with `skill` set to `cairn:cairn` and `args` set to
   `Record an epic's architecture: ` followed by the epic.
3. Follow the "Record an epic's architecture" workflow of the Cairn skill. Do not do the steps of that
   workflow from this file.
