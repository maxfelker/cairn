---
name: task-breakdown
description: Break a feature into ordered tasks that follow the epic's architecture.
argument-hint: <feature number>
disable-model-invocation: true
license: GPL-3.0-only
---

# Break a feature into tasks

The developer started Cairn's "Break a feature into tasks" workflow with this command.

The feature from the developer:

<feature>
$ARGUMENTS
</feature>

1. If the feature above is empty, ask the developer which feature to break down.
   Wait for the answer, and use it as the feature.
2. Call the Skill tool with `skill` set to `cairn:cairn` and `args` set to
   `Break a feature into tasks: ` followed by the feature.
3. Follow the "Break a feature into tasks" workflow of the Cairn skill. Do not do the steps of that
   workflow from this file.
