---
name: address-feedback
description: Answer the unanswered review feedback on a pull request, with commits and replies.
argument-hint: <pull request or item number>
disable-model-invocation: true
license: GPL-3.0-only
---

# Address feedback

The developer started Cairn's "Address feedback" workflow with this command.

The change from the developer:

<change>
$ARGUMENTS
</change>

1. If the change above is empty, ask the developer which pull request or item to address.
   Wait for the answer, and use it as the change.
2. Call the Skill tool with `skill` set to `cairn:cairn` and `args` set to
   `Address feedback: ` followed by the change.
3. Follow the "Address feedback" workflow of the Cairn skill. Do not do the steps of that
   workflow from this file.
