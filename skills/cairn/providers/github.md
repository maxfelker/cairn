# GitHub provider

Cairn uses GitHub Issues, sub-issues, comments, pull requests, and releases as
the record of work. The adapter, `github.js`, runs `gh` (including `gh api`)
and `git` with the login the user already has. It never asks for, reads, or
stores a token.

## Detecting GitHub

A remote whose URL host is `github.com` is a GitHub repository. Both forms
count:

- `git@github.com:OWNER/REPO.git`
- `https://github.com/OWNER/REPO.git`

## Kinds and references

- **Kinds:** each kind uses the repository's issue type of the same name
  (`Feature`, `Task`, `Bug`, and `Epic` where an organization defines one).
  Every item also gets the kind label (`feature`, `task`) as a backup. Where
  no type exists, as with `epic` in most repositories, the label alone
  marks the kind.
- **References:** refer to an item as `#<id>` (for example `1. #12` in a numbered list).
  GitHub expands these into the item's title and status.
- **Children** are native sub-issues.
- **Summary lines:** a feature-completed summary names its items line
  **Issues:** and its changes line **PRs:**, for example
  `**Issues:** #6, #40, #41` and `**PRs:** #44`.

## Commands

Resolve the loaded Cairn skill root from the host as described in
`../SKILL.md`, then run each command as
`node "<skill-root>/providers/github.js" <command>`. Quote the absolute path.

| Command | What it runs | Notes |
|---|---|---|
| `target` | `git remote get-url` | Uses `origin`, or the first remote |
| `auth` | `gh auth status --json hosts` | Reports only the login |
| `access [--for <action>]` | `gh repo view --json viewerPermission,hasIssuesEnabled` | See the role table |
| `check` | all three | For the setup check |
| `find-item --query <text>` | `gh api` one issue, or the open issue listing | A `github.com/OWNER/REPO/issues/N` link must be this repository |
| `get-item --id <n>` | `gh api` issue, comments, sub-issues, parent; GraphQL closing PRs | Reads issue and comments as `full+json`, for image URLs |
| `comment --on <n> --file - [--key <k>]` | `gh api` issue comments | Adds the hidden Cairn marker |
| `list-items --kind <kind>` | `gh api` issues by type or label | |
| `order-children --parent <n> --ids <n,n>` | `gh api` sub-issue reprioritize | Moves only what is out of place |
| `save-item --kind <kind> --file - [--parent <n> \| --id <n>]` | `gh api` create or update, and sub-issue link | |
| `start-change --for <n> [--name <short-name>] [--partial]` | `gh issue develop --name`, `git fetch`, `git checkout` | A new branch is `<kind>-<n>/<short-name>`, linked or partial. Branches with the old names, `<n>-<title>` and `<n>-<name>`, are still found |
| `push-change` | `git ls-remote`, `git push -u origin HEAD` | No force flag, ever |
| `save-change --for <n> --file - [--partial [--closes <n,n>]]` | `gh pr list`, `gh pr create` or `gh pr edit`, `gh pr view` | Ends the description with `Closes #n` lines, or `Part of #n.` |
| `get-change --id <n>` | `gh pr view --json`, GraphQL review threads and pending review, `gh api` compare with `main` | `decision`, `mergeable`, and `mergeState` are GitHub's values in lowercase, such as `changes_requested` and `behind` |
| `get-image --url <url> --out <folder>` | Node `fetch` in a child process, with no token | Only `https` URLs on `*.githubusercontent.com` or `github.com/user-attachments` |
| `reply --on <thread> --file -` | GraphQL `node` read, then `addPullRequestReviewThreadReply` | The thread id is the `PRRT_…` id from `get-change`, and must be in this repository. Answer a pull request's conversation with `comment --on <n>` |
| `merge-change --id <n> --approved` | `gh pr view`, `gh repo view` merge settings, `gh pr merge --merge` | A merge commit when allowed, else squash, else rebase. Never `--admin`, `--auto`, or `--delete-branch` |
| `list-changes [--merged-since <tag>]` | `git tag`, `git ls-remote --tags` and `--heads`, `gh api` commit and check runs, `gh api` release by tag, `gh api` releases (for `drafts`), `gh pr list --state merged --base main --search merged:>TIME`, `gh api` issue and parent | The tag's time is its commit's committer time. Checks are the commit's check runs, not commit statuses. GitHub shows drafts only to people with push access, so for others `drafts` is empty |
| `link-change --id <key> --url <url> --kind <branch\|pr> --title <title>` | nothing | GitHub links its own issues to their branches and pull requests, so `linked` is false |
| `record-release --tag <tag> [--check]` | none | The GitHub release is the record, so it returns `recorded: false` |
| `close-items --ids <n,n>` | `gh api` issue | GitHub closes its own issues on merge, so this only reports `already` or `failed` |
| `find-changes --for <key>` | `gh pr list --state all --limit 200` | For an item in another tracker, such as Jira. Matches a title that starts with `<key>:` or a branch that names `-<key>/` |
| `publish-release --tag <v> --target <sha> --file - --approved [--draft]` | `gh release view`, `git tag`, `git ls-remote`, `gh api` check runs, `gh release create --target <sha> --notes-file -` | The tag and the release are made together, titled with the tag. A draft makes no tag until it is published on GitHub |

How contract actions map to GitHub repository roles:

| Action | Lowest role | Also needs |
|---|---|---|
| `comment` | READ | |
| `create-item` | READ | Issues turned on |
| `label`, `link-child` | TRIAGE | Issues turned on |
| `push`, `propose-change`, `merge`, `release` | WRITE | |

## Changes

- A change is a pull request into `main`.
- **A linked branch closes its issue.** A branch made with
  `gh issue develop` shows under Development on the issue, and GitHub then
  treats the pull request from it as closing that issue. Only the pull
  request's own page can remove that link. That is why `start-change`
  takes `--partial` for a change that delivers part of an issue.
- **A closing word in the description closes an issue too.** GitHub reads
  "closes", "fixes", or "resolves" (and "closed", "fixed", "resolved")
  before `#n` anywhere in the description, even in the middle of a
  sentence. Never write one before an issue that must stay open. Say
  "the parent feature" or "Part of #n" instead. `save-change` fails with
  `CLOSES_MISMATCH` when this happens.
- GitHub works out the closing links a moment after the description is
  saved, so `save-change` reads them up to three times.
- **Review threads are GraphQL only.** Resolved and outdated state, and a
  pending review, are not in the REST API. A pending review is visible
  only to its author, so `review.pending` is always the user's own.
  `get-change` reads the first 100 threads, and the first 100 comments in
  each.

## Images

An image pasted into GitHub is stored as a `github.com/user-attachments`
URL in the Markdown. In a private repository that URL needs the user's
token. GitHub's HTML rendering (`body_html` with the
`application/vnd.github.full+json` media type, or `bodyHTML` in GraphQL)
instead has a signed `private-user-images.githubusercontent.com` URL that
downloads with no credentials for five minutes. Cairn lists those, so
`get-image` never handles a token. The signed URL is a short-lived link to
one image, not a credential for the account.

Branch protection and required reviews can still block a push or merge,
even with the role. Report those errors as GitHub returns them, and never
bypass them. `merge-change` reports a blocked merge as `PROTECTED`. It
keeps the branch, because another pull request may be stacked on it.

## Install and login

- No `gh`: install it from https://cli.github.com (`brew install gh`,
  `winget install --id GitHub.cli`, or your Linux package manager).
- Not logged in: the user runs `gh auth login` in a shell provided by the
  host. In Claude Code, `! gh auth login` runs it in the session. In Copilot
  CLI, present the same command as a normal user action and wait for the user
  to finish it before retrying.

Do not install `gh` or log in for the user. Tell them what to run, and stop.
