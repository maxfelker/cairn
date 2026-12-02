---
name: feature-breakdown
description: Break an epic into features, each one capability that a persona can use.
argument-hint: <epic number>
disable-model-invocation: true
license: GPL-3.0-only
---

# Break an epic into features

The developer started Cairn's "Break an epic into features" workflow with
this command.

The epic from the developer:

<epic>
$ARGUMENTS
</epic>

1. If the epic above is empty, ask the developer which epic to break down.
   Wait for the answer, and use it as the epic.
2. Call the Skill tool with `skill` set to `cairn:cairn` and `args` set to
   `Break an epic into features: ` followed by the epic.
3. Follow the "Break an epic into features" workflow of the Cairn skill. Do
   not do the steps of that workflow from this file.
