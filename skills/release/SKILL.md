---
name: release
description: Prepare a release from the merged work, and publish it only after you say yes.
argument-hint: "[version]"
disable-model-invocation: true
license: GPL-3.0-only
---

# Prepare a release

The developer started Cairn's "Prepare a release" workflow with this command.

The version from the developer, which can be empty:

<version>
$ARGUMENTS
</version>

1. Do not ask for a version. Cairn proposes the version from the merged
   work. A version above is only a hint.
2. Call the Skill tool with `skill` set to `cairn:cairn` and `args` set to
   `Prepare a release: ` followed by the version, or by nothing when the
   version is empty.
3. Follow the "Prepare a release" workflow of the Cairn skill. Do not do the
   steps of that workflow from this file.
