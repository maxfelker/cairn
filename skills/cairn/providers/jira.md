# Jira provider

Cairn can use Jira work items, comments, and links as the record of work,
while the code stays on a code host such as GitHub. The adapter, `jira.js`,
fills the tracker role only. It runs the TWG CLI (`twg`) with the login the
user already has. It never asks for, reads, or stores a token.

## Using Jira

A clone uses Jira when its `.cairn` file names a Jira tracker:

```json
{"code": "github:OWNER/REPO", "tracker": "jira:SITE/PROJECT"}
```

`SITE` is the Atlassian site, such as `example.atlassian.net`, and `PROJECT`
is the project key, such as `KAN`. Every `twg` call runs on that site.

## Install and log in

Install the TWG CLI from
https://developer.atlassian.com/cloud/twg-cli/getting-started/installation/,
then run `twg setup` in your own terminal and sign in to the site. `twg
doctor` shows whether the login works. Cairn runs `twg` in agent mode
(`TWG_AGENT_DEFAULTS=1`), with `-o json --output-summary none`, so the
JSON result is always on stdout.

## Access

TWG does not report a user's Jira project permissions. `access` checks that
the project exists and that the login can see it, and lists every tracker
action with the permission `unverified`. Jira refuses a change the login may
not make, and Cairn reports Jira's message.

## Kinds and references

- **Kinds:** the adapter reads the project's work item types. The epic is
  the level 1 type. The feature is the level 0 `Feature` type, or `Story`.
  A task is a subtask of its feature. A bug is the `Bug` type, or a `Task`
  with the `bug` label when the project has no `Bug` type.
- **References:** refer to an item by its key, such as `KAN-12` (for
  example `1. KAN-12` in a numbered list). Do not put `#` before it. Jira
  links a key to its work item.
- **Children** are the items whose Jira parent is the item.
- **Order:** Jira has no order among children that Cairn can set. The
  parent's numbered list is the order of record: `get-item` lists the
  children in the order the parent's body names them, and
  `order-children` changes nothing in Jira.
- **Summary lines:** a feature-completed summary names its items line
  **Work items:** and its changes line **PRs:**. Jira does not expand a
  pull request number such as `#44`, so write each pull request as a
  Markdown link to the code host, such as
  `[#44](https://github.com/OWNER/REPO/pull/44)`. For example:
  `**Work items:** KAN-10, KAN-12, KAN-14` and
  `**PRs:** [#44](https://github.com/OWNER/REPO/pull/44)`.

## Bodies and comments

Jira stores descriptions and comments in its own document format. Cairn
writes Markdown, and `get-item` writes Jira's format back as Markdown. So
`save-item` compares the draft with the item as Markdown, and saving the
same draft twice makes no Jira call.

Jira shows an HTML comment, such as `<!-- cairn key=architecture -->`, as
text. So Cairn never posts its marker, or another `<!-- cairn … -->` line
such as an architecture's covers line. It keeps them in the issue property
`cairn.comments`, which maps each Cairn comment's id to its key, a hash of
its text, and its hidden lines. `get-item` adds the hidden lines and the
marker back to each Cairn comment, so `architecture.js` reads a Jira epic as
it reads a GitHub issue. A new version of a keyed comment ends with a plain
"Replaces an earlier version" link, not an italic one, because Jira splits
italic text around a link.

## Images

Jira keeps an image pasted into a description or a comment as an attachment
on the work item. `get-item` lists every image attachment in the item's
`images`. A comment's `images` lists the attachments that the comment shows,
matched by file name. The body shows each one as `![<file name>](attachment)`.
`get-image` downloads an attachment with the developer's own login through
TWG, into a folder outside the clone.

## Changes

The code stays on the code host, such as GitHub. For a Jira item:

- **Branch:** `<kind>-<key>/<name>`, such as `feature-KAN-12/jira-setup`.
  It is a plain branch, because GitHub links branches only to its own
  issues. A later run finds it by its key.
- **Commits** end with `For <task key>.`, such as `For KAN-14.`
- **Pull request title** starts with the key once, as in
  `KAN-12: A developer can set up Jira`.
- **Links on the Jira item:** the router runs `link-change` after each push,
  for the branch, and after `save-change`, for the pull request. TWG keys a
  remote link by its URL, so a link is never made twice. A failed link is
  reported in the result as `link`, and never fails the change.
- **The item's changes:** `get-item` asks the code host with
  `find-changes`, so `next.js` sees an open pull request and the feedback
  on it.
- **Times:** Jira writes local times with an offset. `get-item` writes them
  in UTC, as the contract says, so `next.js` can compare a Jira comment
  with the pull request.
- **Closing lines:** the description ends with `Closes KAN-12, KAN-14.`, and
  with `Part of KAN-10.` for a partial change. GitHub reads no closing words
  for a key, so Cairn reads these lines back.
- **Done on merge:** after `merge-change`, the router runs `close-items` on
  the keys in the closing lines. Each item moves through the transition
  whose target status is in Jira's done category. An item with no such
  transition is reported in `notClosed`, and the merge stands.
- **Releases:** `list-changes` reads the Jira items that the released pull
  requests closed. An approved `publish-release` first checks that Jira has
  not released a fix version with that tag. It then publishes the GitHub
  release, and records a released fix version with the same name and notes
  on the delivered items. A project offers fix versions only when Releases
  is turned on in its features.

## Commands

| Command | What it runs | Notes |
|---|---|---|
| `target` | reads `.cairn` | The site and the project key |
| `auth` | `twg doctor` | Reports only the login |
| `access [--for <action>]` | `twg jira space get <project>` | See Access |
| `check` | all three | For the setup check |
| `find-item --query <text>` | `twg jira workitem get`, or `query` on open items | A key or a `https://SITE/browse/KEY` link must be in this project |
| `get-item --id <key>` | `twg jira workitem get --full`, `types query`, `property get`, `query parent = <key>` | `changes` is empty until a later version links pull requests |
| `list-items --kind <kind>` | `twg jira workitem query` on the kind's type | Open items only |
| `save-item --kind <kind> --file - [--parent <key> \| --id <key>]` | `twg jira workitem create` or `update`, with `--description-format markdown` | Sets the parent on create |
| `order-children --parent <key> --ids <key,key>` | nothing | See Order |
| `link-change --id <key> --url <url> --kind <branch\|pr> --title <title>` | `twg jira workitem link branch` or `link pr` | A remote link, keyed by the URL, so linking again changes nothing |
| `record-release --tag <tag> --file <notes> --ids <keys> [--check]` | `twg jira space versions query`, `version create`, `workitem update --add-fix-versions`, `version update --released` | Reuses an unreleased version with the same name. An item fails when the project does not offer fix versions |
| `get-image --url <url> --out <folder>` | `twg jira workitem attachment download` | Only a Jira attachment URL from `images`. Other URLs answer `NOT_THIS_PROVIDER`, and the router then asks the code host |
| `close-items --ids <key,key>` | `twg jira workitem get`, `transitions query`, `transition` | Skips an item already done |
| `comment --on <key> --file - [--key <k>]` | `twg jira workitem comment create`, `property get` and `set` | See Bodies and comments |

`get-item` and `find-item` read at most 100 work items for one list. Images
on Jira items are not read yet.
