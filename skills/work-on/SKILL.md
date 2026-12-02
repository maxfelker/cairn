---
name: work-on
description: Find the next step for an item and do it, from planning to an open pull request.
argument-hint: <item number, link, or description>
disable-model-invocation: true
license: GPL-3.0-only
---

# Work on an item

The developer started Cairn's "Work on an item" workflow with this command.

The item from the developer:

<item>
$ARGUMENTS
</item>

1. If the item above is empty, ask the developer which item to work on.
   Wait for the answer, and use it as the item.
2. Call the Skill tool with `skill` set to `cairn:cairn` and `args` set to
   `Work on an item: ` followed by the item.
3. Follow the "Work on an item" workflow of the Cairn skill. Do not do the steps of that
   workflow from this file.
