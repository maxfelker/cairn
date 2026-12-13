# Contributing to Cairn

Cairn is a shared Claude Code and GitHub Copilot CLI plugin: a manifest in
`.claude-plugin/`, one core skill in `skills/cairn/`, and provider adapters
in `skills/cairn/providers/`. Each adapter fills one or both roles of the
contract: the tracker, for work items, and the code host, for changes and
releases. The router, `skills/cairn/cairn.js`, reads a clone's `.cairn` file
and runs each command on the adapter for its role. Each command is a small skill in
`skills/<command>/`. It starts one workflow of the core skill, and keeps no
workflow steps of its own.
The work itself is tracked in this repository's issues. The
[epic](https://github.com/maxfelker/cairn/issues/1) is the place to start.

You need `git`, Node.js 18 or later, the [GitHub CLI](https://cli.github.com)
logged in with `gh auth login`, and Claude Code or GitHub Copilot CLI.

## Try a change

Load Cairn straight from your checkout, for one session, with nothing
installed:

```
claude --plugin-dir .
```

Edit a file under `skills/`, then start a new session the same way to pick
up the change. This is the everyday loop.

Cairn is tested on this repository itself. There is no sandbox repository.
Read-only commands, such as `get-item` and `list-changes`, are safe to run
here at any time.

### Validate the release flow

Release validation must not leave a release behind on this repository. A
draft that stays blocks the real release with that tag.

1. Test the release commands against the fake `gh` first. The tests in
   `tests/github.integration.test.js` make no release on GitHub.
2. To try the flow on GitHub, use a sandbox repository of your own. Use
   this repository only when you must. Then make a draft release only
   (`publish-release --draft`), which makes no tag.
3. Delete the draft before you report the result:
   `gh release delete <tag> --repo <owner/name> --yes`.
4. Run `list-changes`, and make sure `drafts` is empty.

## Try the real install

To check the install path a user takes, add your checkout as a local
marketplace and install from it:

For Claude Code:

```
/plugin marketplace add ./
/plugin install cairn@cairn
```

For Copilot:

```bash
copilot plugin marketplace add "$PWD"
copilot plugin install cairn@cairn
copilot plugin list --json
copilot skill list --json
```

The plugin list identifies the local source as `live`, and the skill list
must contain the enabled plugin skill named `cairn`. Local development uses
the marketplace flow; direct `copilot plugin install /path` is deprecated.
Start a fresh Copilot session after installation or checkout changes.

For an isolated real-install check, assign different temporary values to
both `COPILOT_HOME` and `COPILOT_CACHE_HOME`. The runner below verifies the
GitHub repository marketplace and the current local checkout:

```bash
node tests/copilot-lifecycle.js
```

The runner needs Copilot CLI 1.0.117 or later, and makes no model-backed call.
CI installs 1.0.117, the oldest version it supports.
Its JSON assertions allow unrelated built-in plugins and skills. A failed
stage names marketplace registration, plugin installation, or skill
discovery so contributors can diagnose the lifecycle boundary.

## Run what CI runs

CI runs two commands on every pull request. Run them before you push:

```
claude plugin validate . --strict
node --test 'tests/*.test.js'
```

The first checks the manifests and the skills. The second runs every test.
`tests/commands.test.js` checks that each command skill names a workflow
heading that exists in `skills/cairn/SKILL.md`.
The tests never reach GitHub: the adapters run against a mock `gh` in
`tests/fake-gh/` and temporary git repositories.

Run `node tests/copilot-lifecycle.js` separately to exercise real installs
with isolated Copilot state. The plugin install and discovery checks do not
invoke a model. `copilot -p` is only an optional manual smoke and consumes a
premium request.

To exercise an installed Copilot session after the deterministic checks pass,
explicitly enable the separate model smoke:

```bash
RUN_COPILOT_MODEL_SMOKE=1 node tests/copilot-model-smoke.js
```

The smoke installs into separate temporary `COPILOT_HOME` and
`COPILOT_CACHE_HOME` values, then sends representative setup and planning
prompts. It needs authenticated Copilot model access and consumes premium
requests, so it is intentionally absent from `.github/workflows/validate.yml`.

Keep host interaction differences at the boundary in `skills/cairn/SKILL.md`
and the provider guidance. Copilot uses its own permission and question
facilities when available; workflow text and provider JSON contracts stay
shared with Claude Code. A model smoke is not a reason to persist a token in a
fixture or fallback to a second provider implementation.

The deterministic Copilot lifecycle runner also verifies uninstall. It covers
enabled and disabled local installs, copied and live sources, marketplace
removal order, repeated uninstall behavior, fresh skill non-discovery, and
preservation of unrelated state:

```bash
COPILOT_BIN=/path/to/copilot node tests/copilot-lifecycle.js
```

The live uninstall check must leave the checkout files in place. The plugin
entry may remain disabled until forced marketplace removal. If a contributor
interrupts cleanup, rerun the native uninstall and then remove the
marketplace with `--force`; never add a Cairn-owned file deletion step.

## Run the evals

The evals in `evals/` check that everyday requests, such as "is Cairn set
up?" or "work on #42", start Cairn, and that an unrelated request does not.
They run real Claude sessions on your own login, so they cost model usage
and are not part of CI. Run them before a release, and after changing the
skill's description:

```
claude plugin eval . --no-publish
```

The first run asks you to confirm that you trust this plugin directory.
Each case runs with Cairn and without it. The report shows the difference
Cairn makes, and the run fails when a case scores below 1.0. Results are
written to `evals/results/`, which git ignores.

## Make a pull request

Work happens on a branch for an issue, with one commit per task, and one
pull request per feature. Cairn's own workflows do this for you: ask Cairn
to "work on #N".
