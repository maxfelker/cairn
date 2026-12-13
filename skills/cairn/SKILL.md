---
name: cairn
description: Plan and build using SDLC best practices in your backlog tool of choice
# Keep the description to one sentence, because the slash menu shows it.
# when_to_use holds the requests that start Cairn from plain language.
when_to_use: >
  Use when the user wants to plan an idea, turn it into an epic, break work into
  features or tasks, design or record an epic's architecture ("how should we
  build epic #1?"), work on, pick up, or continue an item by number, link, or
  description ("work on #42", "work on KAN-12", "pick up the next task", "work on the camera
  feature"), address issue or review feedback, check whether a pull request is
  ready or merge one ("is #31 ready?", "merge PR #31"), prepare or cut a
  release ("prepare a release", "package this as the next release"), and
  when they ask whether Cairn is set up or ready ("is Cairn set up?", "check
  Cairn").
license: GPL-3.0-only
# Pre-approve only the read-only setup checks and Cairn's own adapters, so the
# user is not prompted for each one. Add a line for each new provider.
allowed-tools:
  - Bash(git --version)
  - Bash(node --version)
  - Bash(git rev-parse --is-inside-work-tree)
  - Bash(git remote)
  - Bash(node "${CLAUDE_SKILL_DIR}/structure.js":*)
  - Bash(node "${CLAUDE_SKILL_DIR}/next.js":*)
  - Bash(node "${CLAUDE_SKILL_DIR}/architecture.js":*)
  - Bash(node "${CLAUDE_SKILL_DIR}/release.js":*)
  - Bash(node "${CLAUDE_SKILL_DIR}/cairn.js":*)
  - Bash(git status:*)
  - Bash(git log:*)
  - Bash(git diff:*)
---

# Cairn

Cairn helps the user delegate software work while the plan, decisions,
progress, and release record stay in the team's SDLC tool, where humans and
agents both read them. The user talks in plain language. Cairn works out the
next step and does it.

## Design rules

- **The SDLC tool is the source of truth.** Plans, trade-offs, questions,
  progress, and validation results go into tickets and comments, not local
  Markdown files, terminal-only summaries, or agent-specific folders.
- **Tickets explain why. Pull requests show how.** The ticket holds the
  requirements and the discussion. The pull request stays focused on the
  change and links back to its ticket.
- **Cairn keeps no state outside the SDLC tool.** It writes no cache or plan
  files to the user's machine or repository. Its one file is `.cairn`, which
  names the code source and the tracker source of a clone, and which the
  developer keeps out of git. That is why uninstalling is one command.
  Another person or agent can pick the work up from the tool alone.
- **Use the user's own access.** Use the provider's official CLI, already
  logged in. Never ask for, read, or store tokens.
- **Safe defaults.** Keep unrelated local changes. Respect branch protections,
  required checks, and approvals. Ask before you merge, publish a release, or
  take any action that is hard to undo.

## Providers

Cairn's workflow is the same for every SDLC tool. Each provider is an
adapter in `providers/` that implements one contract
([providers/contract.md](providers/contract.md)) with that tool's own CLI or
API. The contract has two roles. The **tracker** holds the work items and
their comments. The **code host** holds the branches, the changes, and the
releases. One tool can fill both roles.

A clone's `.cairn` file names the source for each role:

```json
{"code": "github:OWNER/REPO", "tracker": "jira:SITE/PROJECT"}
```

Without `.cairn`, the provider of the repository's remote URL fills both
roles. Read the reference file of each provider the clone uses:

| Provider | Found from | Roles | Reference |
|---|---|---|---|
| `github` | remote host `github.com` | tracker, code host | [providers/github.md](providers/github.md) |
| `jira` | `.cairn` only | tracker | [providers/jira.md](providers/jira.md) |

If the remote host is not `github.com`, tell the user which providers Cairn
supports.

Run every adapter command through Cairn's router, which runs it on the
adapter for its role:

```
node "<skill-root>/cairn.js" <command> [args]
```

The router sends a command on a Jira key, such as `KAN-12`, to the tracker,
and a command on a number to the code host. With two providers, `target`,
`auth`, `check`, and `access` without `--for` return both results, as
`tracker` and `codeHost`. A `.cairn` that cannot be used fails with
`BAD_SETUP`: show its `message` and `fix`.

Resolve `<skill-root>` once from the host's installed location for this
`SKILL.md`. Claude Code sets `CLAUDE_SKILL_DIR` to that directory. GitHub
Copilot CLI exposes it as the `path` of the discovered `cairn` plugin skill;
do not invent or require a Copilot environment variable. Never infer the
root from the repository working directory.

Always use that absolute, quoted path, even inside the Cairn repository. Keep
quotes around every path so installed locations containing spaces work. The
Claude-specific entries in `allowed-tools` preserve that host's pre-approved
commands. Copilot enforces permissions through its own host boundary.
Each command prints one JSON object. If `ok` is false, show the user its
`message` and `fix`. Use adapter commands for everything they cover. Do not
improvise the provider's own commands for the same thing.

### Set up a tracker

Use this when the user wants the work items in another tool than the code
("use Jira for the tickets"), and when a clone has no `.cairn` and the user
names a tracker that the remote's provider is not.

1. **Ask for the sources** the user has not given: the code source, such as
   `github:OWNER/REPO`, and the tracker source, such as
   `jira:example.atlassian.net/KAN`.
2. **Write them.** Run `setup --code <source> --tracker <source>`. It
   checks that both sources match the clone and that both logins work,
   then writes `.cairn`. When a check fails, it writes nothing: show its
   `message` and `fix`.
3. **Keep `.cairn` out of git.** When `ignored` is false, ask the developer
   to add `.cairn` to `.gitignore`. Cairn never edits `.gitignore`. A team
   may commit `.cairn` instead, but Cairn recommends against it.
4. **Run the setup check.**

## Host interactions

Keep setup, questions, permissions, authentication, and recovery at the host
boundary. Use the host's native question or permission facility when one is
available. Otherwise ask a short user-facing question in the conversation and
wait for the answer.

Do not ask for, persist, or embed provider tokens. The provider adapter uses
the user's own logged-in CLI. If authentication is missing, show the adapter's
exact recovery command and stop rather than selecting a different provider or
credentials path. A denied host permission remains a denial; explain it and
wait for the user to rerun the action with permission.

When a failure stops work on an item and the user cannot fix it in this
session, also post a `**Blocked:**` comment on the item (see Comments), so
whoever picks it up next knows what is stopped and what will start it again. Skip this when the failure is that Cairn
cannot reach or comment on the provider at all.

**Check access before every change.** Before Cairn creates, labels, links,
comments, pushes, or opens a change for review, run
`access --for <action>` with the matching contract action. If it fails, stop
before the change and tell the user the message and the fix. Never work
around a failed check.

## Comments

Comments are how people who were not in the session follow the work. Write
each one for a person who reads only that comment, and possibly only its
first line.

Every comment is one of three kinds. The first line names the kind and gives
the bottom line. The rest is a few plain sentences.

| Kind | Post it when | The first line says | Then say |
|---|---|---|---|
| `**Decision:**` | You make a choice the item does not already settle | What was decided | Why, and what it changes |
| `**Question:**` | You need an answer to continue, and asked the user | The question, so that it can be answered as it stands | What the answer changes, when that helps |
| `**Blocked:**` | You stop on something you cannot resolve, such as a failed command or missing access | What is stopped, and what will start it again | What failed, and what is safe or lost |

**How to write one:**

- **Bottom line first.** The first line is the conclusion. A reader who
  stops there knows the result, and knows whether they must do something.
- **Lead with the effect.** Say what the event means for the work or the
  reader before you say how it happened. "The branch cannot be pushed until
  the login has WRITE access" comes before the error text.
- **Use simple, exact sentences.** One idea in each sentence, and no more
  than 25 words. Use the active voice and the present or simple past tense.
  Give the name, the number, or the command instead of "it" or "some".
  Use one word for one thing all through the comment.
- **Write prose, not a form.** Only the kind on the first line is a label.
  Give reasons with "because" or in the next sentence. Do not add `**Why:**`
  or `**Needed:**` lines.
- **Use plain words.** No idioms, no jargon the item does not already use,
  and no words that only make sense inside the session.
- **Keep it small.** One point per comment, and a few sentences. Refer to
  items and changes in the provider's short form.

For example:

```markdown
**Decision:** A feature gets one change, and each task is a commit on its branch.

The feature asks for one focused change that a reviewer can read from start to finish. One merge then closes the feature and all of its tasks.
```

```markdown
**Blocked:** The branch cannot be pushed until the login has WRITE access to the repository.

The push was refused because the login has READ access. A repository admin can grant WRITE access. The two commits are saved locally, so nothing is lost.
```

Not this, which hides the result and reads like a form:

```markdown
**Blocked:** Push failed.

**Needed:** Access.
```

- **Where:** planning, decisions, questions, and blockers go on the work
  item. Implementation review goes on the change. A decision about a
  whole epic goes on the epic.
- **Check, then post:** pipe the draft to `structure.js comment -`, fix
  every problem, then post it with `comment --on <id> --file -`. The
  adapter adds Cairn's marker. The check finds a missing kind, a labeled
  line, and a long sentence. The rest of this section is yours to follow.
- **Add, never rewrite.** Do not edit a comment after it is posted, or
  change what it said. Post a new comment instead, so the history reads in
  order. Teammates and other agents reply to what a comment said, and
  their replies must keep making sense. A keyed comment follows the same
  rule: re-running it posts a new version that links to the one it
  replaces, and identical text posts nothing.
- **Do not post progress.** There is no progress comment. Commits, the
  change, and closed items show the work as it happens. Cairn reports
  progress once for each feature, in the feature-completed summary.

Summaries with their own shape, such as the feature-completed summary and
the architecture, are not checked as comments. Write them in the same
plain style.

**Replies to feedback** are not one of the three kinds either. They go in
the reviewer's thread, or on the change or item where the feedback was
left, and are not checked as comments. Start with the bottom line: what
changed and where, or the question you need answered. Then say how you
validated it, and give the commit. Refer to an attached image by its place
on the provider, never by a local copy.

## Setup check

Run this when the user asks whether Cairn is set up or ready, and before the
first change Cairn makes in a session. Run each check, then report every
result. Do not stop at the first gap.

1. **git installed:** `git --version` succeeds.
   Fix: install Git from https://git-scm.com/downloads.
2. **Node.js installed:** `node --version` succeeds. The provider adapters
   run on Node.
   Fix: install Node.js 18 or later from https://nodejs.org.
3. **Inside a git clone:** `git rev-parse --is-inside-work-tree` prints `true`.
   Fix: `cd` into a clone of the repository, or clone it first.
4. **Has a remote:** `git remote` lists at least one remote (prefer `origin`).
   Fix: add the repository's URL with `git remote add origin <url>`.
5. **Provider supported:** with `.cairn`, both of its sources name a
   provider in the provider table. Without it, the remote host appears in
   the provider table.
   Fix: none for now. Say which providers are supported.
6. **Provider ready:** run `check`. With two providers, report the code
   host and the tracker on separate lines. Report each of their parts:
   - `auth`: the provider CLI is installed and logged in, and as whom;
   - `target`: which project the work goes to;
   - `access`: the user's permission, and any contract actions it does not
     allow. Jira reports the permission `unverified`, because its CLI
     cannot read it: say that Jira refuses what the login may not do.

If check 4 or 5 fails, you cannot pick a provider. Run `auth` for every
provider in the table instead, so the user still learns whether its CLI is
installed and logged in. If Node.js is missing, skip check 6 and say it
needs Node.js.

Report as a short checklist: one line per check, marked ready (✓) or missing
(✗). Give a one-line fix under each ✗. If the permission does not allow every
action, mark access with ⚠ and say in plain words what the user cannot do.
End with a single sentence on whether Cairn is ready. When everything passes,
suggest a next step such as "plan this idea: …" or "work on #42".

Example:

```
✓ git 2.43.0
✓ Node.js 22.11.0
✓ Inside a git clone
✓ Remote: origin (octo/repo)
✓ Code host: GitHub CLI logged in as octo
✓ Tracker: TWG CLI logged in to octo.atlassian.net, project KAN
  (Jira permission unverified: Jira refuses what your login may not do)
⚠ READ access to octo/repo: you can comment and create items, but not
  label, link, push, or open changes for review
  Fix: ask a repository admin for WRITE access.

Cairn can plan and comment here, but cannot implement changes yet.
```

## Workflows

Each delivery workflow gets its own section here as it ships. If the user
asks for a step that has no section yet, follow the design rules above and
tell them Cairn does not support that step yet.

Drafts never go into the repository. Pass a draft to a script on stdin with
`--file -` (or `-` for `structure.js`), using a quoted heredoc:

```
node "<skill-root>/structure.js" epic - <<'CAIRN_DRAFT'
# <title>
...
CAIRN_DRAFT
```

`structure.js` can return `warnings` with `ok: true` when a draft seems
written for the people building the product rather than its users. A warning
never blocks saving. Reread the line against the epic's persona section. Reword it if
it drifted into engineering concerns, such as "make it easier for developers"
on a product that is not for developers. Keep it if that persona really is the
user. Tell the user about any warning you kept.

### Plan an idea

Use this when the user describes an idea, a product vision, a transcript, or
a document, and wants it planned ("plan this idea: …", "turn this into an
epic").

1. **Look for an existing epic.** Run `list-items --kind epic`. If an open
   epic already covers the same idea, say so, and reuse its exact title, so
   saving updates that epic instead of creating a second one.
2. **Draft the epic.** Keep it simple, clear, and human-readable, in prose.
   It explains the problem and what solving it looks like. Use these
   sections, in this order:
   - `# <title>`: the outcome that solves the problem, such as "Store
     managers can approve refunds that sales associates cannot issue". Name
     one outcome, with no "and", "but", or "or".
   - `## Understanding the problem`: the real issue, in plain human terms.
     Say what goes wrong today and for whom, such as "A refund needs a
     store manager's approval, so a sales associate cannot finish one
     alone". Name the concrete situations, not abstractions like
     "oversight".
   - `## What success looks like`: how the problem is solved, and what is
     included. Write a short paragraph. When the solution has more than
     one part, list the parts as bullets.
   - `## Persona`: who benefits, and their jobs to be done as short verb
     phrases, such as "Complete in-person sales". Aim for one persona per
     epic. For one persona, write a short paragraph that names them, then
     a bulleted list of their jobs. For more than one, call the section
     `## Personas` and use a table with the columns `Persona` and `Jobs to
     be done`, one row per persona.
   - `## Acceptance Criteria`: the feature-level capabilities that must
     exist for the epic to be complete, as a numbered list:
     `1. A <persona> can <do or perceive something>`. Aim for eight or
     fewer. With more than one persona, keep it one numbered list, grouped
     under a `### <persona>` heading for each row of the table. Number
     across the groups, so each criterion keeps one number.
   - `## Out of scope`: always last. What this epic does not do, and any
     decisions left open for later.

   A persona is someone or something that experiences the capability: a
   customer, a player, a reviewer, an enemy AI. Each criterion is something
   that persona gains, never technology for its own sake. Never name a
   system, component, or foundation as a criterion. The people building the
   product are a persona only when the product is for them, as with a
   developer tool, and then the persona section must name them.
   Use only what the user said, plus reasonable inferences. If you can't
   tell who the work is for, or what success means, ask one short question
   before drafting.
3. **Check the structure.** Pipe the draft to `structure.js epic -`. Fix
   every problem it lists, then check again until it returns `ok`.
4. **Offer to split a broad epic.** If the check warns that the epic covers
   more than one persona or has more than eight criteria, ask the user
   before you save anything. Use your question tool when you have one (in
   Claude Code, `AskUserQuestion`). Make "One epic per persona" the first,
   recommended option, and list each proposed epic with its number of
   criteria. Make "Keep one epic" the other option. Never split without
   asking. On a split, draft one epic per persona. Each has a `## Persona`
   paragraph with its bulleted jobs, and that persona's criteria. Rewrite
   the problem and success for that persona. Check each draft again.
5. **Save it.** Pipe each draft to the provider's
   `save-item --kind epic --file -`. This checks access, creates the epic
   (or updates the open one with the same title), and makes sure the kind
   exists in the provider. To rename an existing epic, add `--id <epic>`,
   so the item is updated instead of duplicated.
6. **Reply briefly.** Give each link, whether the epic was created or
   updated, and its acceptance criteria in one line each. Suggest breaking
   it into features as the next step.

### Break an epic into features

Use this when the user asks to break down, decompose, or plan the features
of an epic ("break down epic #1"). Features are a capabilities backlog: each
one is a single observable capability, written from the point of view of
whoever experiences it.

1. **Read the epic.** Run `get-item --id <epic>`. Take its body and comments
   into account (comments often carry clarifications). Note its existing
   children. A capability already covered by an open child keeps that
   child's exact title, so saving updates it instead of duplicating it.
   Check the epic with `structure.js epic -`. If it warns about more than
   one persona or more than eight criteria, and the epic has no features
   yet, offer the split first, as in "Plan an idea". On a split, save the
   new epics, then post a `**Decision:**` comment on the original that
   names them. Cairn cannot close items yet, so ask the user to close the
   original. Then ask which new epic to break down.
2. **Plan the features.**
   - **Each feature is complete, end to end.** When its tasks are done, its
     change can merge, and the persona can use something they could not
     before. A feature may cover several of the epic's criteria when only
     together do they make something usable. "A sales associate can add
     products to a sale" is not usable until the sale can be paid for, so
     it belongs inside "A sales associate can ring up an in-person sale".
   - **One capability per feature.** The title reads
     `A <persona> can <do or perceive one specific thing>`, including the
     input or trigger when it is part of the capability ("A player can move
     the camera with WASD"). If a title needs an "and", a "but", or an
     "or", or names a system instead of an action, split it.
   - **A persona is someone or something that directly experiences the
     capability:** a customer, a player, an enemy AI, or a surface they
     perceive. Take personas from the epic's persona section. Developers
     are a persona only when the epic is for developers. Most products are
     not, but a developer tool is.
   - **The capability is the goal, never the technology.** Reject a feature
     whose point is building or adopting a component, library, or
     integration, whoever its persona is: "A developer can add a trade API"
     is a task, while "A developer can publish a mod" is a capability.
   - **Describe behavior, not architecture.** Say what the persona can do
     or perceive, and how they would see it working. Classes, files, and
     components belong in tasks.
   - **Reframe system concerns as something a persona experiences.**
     Instead of a "HUD system", write "A player can see their food count on
     the HUD".
   - **No substrate features.** Work no persona directly experiences
     (setup, plumbing, base components) is not a feature. Order the
     features, then put that work as the earliest tasks of the first
     feature that needs it.
3. **Draft each feature** with these sections, in this order:
   - `# <title>`: the capability.
   - `## What success looks like`: what the persona sees when it works. Use
     a short paragraph, with bullets when there is more than one part. Spell
     out the epic's criteria this feature delivers, in words, because the
     epic's list becomes references to features.
   - `## Acceptance Criteria`: a numbered list of the tasks needed to
     deliver it, with any substrate tasks first. The last task leaves the
     capability working end to end.
   Pipe each draft to `structure.js feature - --for "<persona names>"`,
   using the names in the epic's persona section, and fix every problem.
4. **Save each feature.** Pipe it to
   `save-item --kind feature --parent <epic> --file -`. This creates and
   links a new feature, or updates the existing one with that title.
5. **Update the epic.** Replace the items in the epic's Acceptance Criteria
   with one reference per feature, written the way the provider reference
   says to reference an item. Keep the rest of the epic exactly as it is,
   including its title. Check it with `structure.js epic -`. If the epic
   was already missing sections before your change, don't rewrite it: save
   only the criteria change, and mention the gap. Save it with
   `save-item --kind epic`.
6. **Reply briefly.** List the features as references, marking each as new
   or already existing, and note any substrate assigned to an early
   feature. Suggest recording the epic's architecture as the next step.

### Record an epic's architecture

Use this when the user asks how an epic should be built ("design the
architecture for epic #1", "how should we build epic #1?"), and for the
`architect` step. Look at every feature of the epic together, and at the
code, so shared work, interfaces, and order are decided once, before any
feature is broken into tasks. The result is one comment on the epic that
anyone can read and that later steps build on.

1. **Read the epic and its features.** Run `get-item --id <epic>`, then
   `get-item` on each open feature. Take bodies and comments into account.
   Closed features are already built: read them only for context.
2. **Check the current state.** Pipe the epic's `get-item` result to
   `architecture.js status -`. It says whether an architecture is
   `missing`, `stale` (and which features it misses or that were renamed),
   or `current`, and gives the `covers` line for the current features. When
   updating, start from the existing comment it returns. Read its
   `replies` too: comments posted after the architecture, often answers to
   its open questions. When the architecture must be rewritten for new or
   renamed features, carry every answer into its decisions.
3. **Read the code.** Look at the parts of the repository the features
   touch: what exists to reuse, where new code belongs, and what several
   features would otherwise build twice.
4. **Draft the architecture.** Start with one plain sentence that sums up
   the approach. Then these sections, short and in plain language:
   - `## Shared foundation`: work more than one feature needs, and which
     feature builds it first.
   - `## Decisions`: each key design choice, with why.
   - `## Interfaces`: how the features' parts talk to each other.
   - `## Build order`: the open features in the order to build them, each
     with what it depends on.
   - `## Trade-offs`: what was considered and given up.
   - `## Open questions`: anything unclear, as a numbered list, or
     "None". Number them so an answer can name its question. When features
     conflict, ask the user instead of choosing silently. Answers come in
     later comments on the epic, never by editing this one.

   Refer to items in the provider's short form. Paste the `covers` line
   from step 2, unchanged, as the last line. Pipe the draft to
   `architecture.js check -`, and fix every problem.
5. **Post it.** Pipe the draft to
   `comment --on <epic> --key architecture --file -`. A re-run with new
   text posts a new version that links to the one it replaces. The newest
   version is the architecture. When it replaces one, open it with a
   sentence on what changed and why.
6. **Ask the open questions.** Ask each one with your question tool when
   you have one (in Claude Code, `AskUserQuestion`, up to four questions
   at a time). Give your recommended answer as the first option, marked
   "(Recommended)", and one or two real alternatives. The tool adds a
   write-in option. The user can also skip a question and answer later on
   the epic. Then post the answers on the epic as a new `**Decision:**`
   comment, without a key. Its first line says which open questions are
   answered. List each one by its number, with the question in a few words
   and the answer in the user's words. Say which questions are still open.
   Check it with `structure.js comment -` first. Do not edit the
   architecture comment: the answers comment is the record, and later
   steps read the two together.
7. **Reply briefly** with the link, the build order in one line, and any
   questions still open. Say that the user can answer them in a comment on
   the epic. Suggest breaking the first feature in the build order into
   tasks as the next step.

### Break a feature into tasks

Use this when the user asks to break down, decompose, or plan the tasks of a
feature ("break down feature #2"). Tasks are the "how" behind the
capability: concrete engineering steps a person or an agent can pick up.

1. **Read the feature.** Run `get-item --id <feature>`. Take its body,
   comments, and existing children into account. A step already covered by
   an open child keeps that child's exact title, so saving updates it.
2. **Start from the architecture.** If the feature has a parent epic, run
   `get-item --id <epic>` and pipe it to `architecture.js status -`.
   - `missing` or `stale`: say so with its `reason`, offer **Record an
     epic's architecture**, and stop. Do not create tasks.
   - `current`: read the architecture comment it returns, and its
     `replies`. Plan the tasks from both: build the shared foundation it
     assigns to this feature, and do not repeat foundation an earlier
     feature in the build order owns. Depend on that work instead.
   - **Answers come first.** A reply that answers an open question, from
     the terminal or written on the epic, overrides the architecture. Do
     not edit the architecture to match. Name the answer, with a link to
     its comment, in the task it shapes, under `## Technical notes`.
   - If an open question this feature depends on is still unanswered, ask
     it before planning, as in "Record an epic's architecture".

   A feature with no parent epic has no architecture. Plan it on its own.
3. **Decide whether to split it.**
   - If the feature is small enough to implement directly in one focused
     change, say so and stop. Do not create placeholder or fake tasks.
   - If you find a new user-facing capability, do not hide it in a task.
     Propose it as a separate feature (a title in the form
     `A <persona> can …`), and let the user decide.
4. **Plan the tasks.** Each task is one concrete engineering step that
   helps deliver the capability. This is where components, files, and
   substrate belong, including foundation work this feature is the first to
   need. Order them so that prerequisites come before the steps that depend
   on them. Keep them simple and useful: reuse what already exists, prefer
   native platform features, and take the shortest change that works.
5. **Draft each task** for the developers and agents who will build it.
   A task says what is being built. It has no acceptance criteria and no
   success section: the feature already says what success looks like.
   - `# <action>`: start with a verb, such as "Add …" or "Move …".
   - A short prose paragraph describing what will be implemented and why.
   - `## Technical notes`: what a developer or agent needs to build it.
     Name files, modules, interfaces, data shapes, commands, and the
     architecture decisions and answers it follows, with links. Say what
     it depends on and how to check it with the project's own tests.

   Pipe each draft to `structure.js task -`, and fix every problem.
6. **Save each task** in order, piping it to
   `save-item --kind task --parent <feature> --file -`.
7. **Set the order.** Run `order-children --parent <feature> --ids <ids>`
   with the task ids in the planned order. It moves only what is out of
   place.
8. **Update the feature.** Replace the items in its Acceptance Criteria with
   one reference per task, in order, written the way the provider reference
   says to reference an item. Keep the rest of the feature as it is,
   including its title. Check it with
   `structure.js feature - --for "<persona names>"`, using the names in the
   parent epic's persona section (read it with `get-item`), and save it with
   `save-item --kind feature`, adding `--parent <parent>` when `get-item`
   reported one.
9. **Reply briefly.** List the tasks in order as references, marking each as
   new or already existing. Mention any feature you proposed, and suggest
   working on the first task as the next step.

### Address feedback

Use this for the `address-feedback` step, and when the user asks ("address
the feedback on #31", "answer the review"). The reviewer's comments are
answered where they were left, and every decision stays next to the
discussion that prompted it.

1. **Find the change.** The user may name the change or the item.
   - Run `get-change --id <id>`. If it fails with `TARGET_UNAVAILABLE`, the
     id is an item: run `get-item --id <id>`, and use the open change in
     its `changes`. With no open change, say there is nothing in review,
     and stop.
   - Run `get-item` on each id in the change's `closes`, for the
     requirements and for comments left on the items.
2. **Collect what is unanswered.** These are the same rules `next.js`
   uses, so a later run agrees:
   - a review thread that is not resolved, whose newest comment is not
     Cairn's (`cairn` is false);
   - a comment or review summary on the change, newer (`at`) than Cairn's
     last comment on the change;
   - a comment on an item, newer than both the change's `opened` and
     Cairn's last comment on that item.

   Skip everything else. It is answered already.
3. **Look at the images.** For each image in that feedback, run
   `get-image --url <url> --out <folder>` with a temporary folder outside
   the repository, such as the session scratchpad, and look at the file.
   Image URLs expire a few minutes after they are read, so download right
   after step 1. If one has expired, read again. Never copy an image into
   the repository.
4. **Mention a pending review.** If `review.pending` is true, the developer
   has a review they have not submitted. Tell them, because nobody else
   can see it until they do.
5. **Sort each piece of feedback.**
   - **Code:** a change to the work on the branch.
   - **Requirement:** a change to what the item asks for.
   - **Unclear:** you cannot tell what is wanted, or two pieces of
     feedback disagree. Do not guess.
   - **No action:** thanks, agreement, or a note that needs nothing. It
     still gets a reply in step 7, even a one-line one. A reply is how
     the record shows it was read, and without one every later run finds
     it unanswered again.
6. **Act on it.**
   - **Code:** work on the change's `branch` from `get-change`. When the
     clone is already on it, stay there. Otherwise run
     `start-change --for <unit>`. If the branch it reports is not the
     change's branch, stop and tell the user, because the commits would
     land outside the change. Make the change, run the project's checks, and commit. One
     commit per piece of feedback, or per group that touches the same
     thing. End the message with `For <reference>.` for the task it
     touches, or the unit when no task fits. Run `push-change`. Never open
     a second change for feedback.
   - **Requirement:** update the item's body with `save-item`, keeping its
     title, and check it with `structure.js` first. When the change is
     large, or alters a feature's tasks, ask the user before saving.
   - **Unclear:** ask one clarifying question as the reply.
7. **Reply where the feedback was left,** to every piece from step 2,
   including those that need no action. Write each reply as **Comments**
   says for replies.
   - A review thread: `reply --on <thread> --file -`.
   - Comments and review summaries on the change: one
     `comment --on <change> --file -` that answers each of them by name.
   - A comment on an item: `comment --on <item> --file -`.

   Never resolve a thread or dismiss a review. That stays with the
   reviewer.
8. **Update the description.** When the feedback changed what the change
   does or how to test it, draft the description again and save it with
   `save-change`, as **Implement through a change** says.
9. **Recommend the merge when nothing remains.** Run `get-change` again,
   and wait for `checks.state` to leave `pending`. When no feedback is
   unanswered, no question waits for an answer, and the checks passed, run
   **Check readiness and merge**. It posts the verdict, and asks the
   developer before it merges. When something remains, say what it is,
   and do not recommend the merge.
10. **Reply briefly** to the user: each piece of feedback, what you did,
   and a link to your reply. Name any question still waiting for an
   answer, and a pending review of theirs. End with the readiness verdict
   from step 9.

### Check readiness and merge

Use this when the user asks whether a change is ready ("is #31 ready to
merge?", "can we ship the camera feature?"), or asks to merge one. Cairn
gives one clear verdict, posts it on the change so everyone reads the same
answer, and merges only after the developer says yes.

1. **Find the change** as **Address feedback** step 1 says, and read each
   item it closes with `get-item`. For a feature, its **What success looks
   like** is the criteria, and each task says what must be built. An older
   task's **Done when** items count as criteria too.
2. **Check each criterion.** For each point in a closing feature's **What
   success looks like**, each task's description, and any **Done when** or
   **Acceptance criteria** item, decide whether the change meets it. Read the diff (`git diff origin/main...<branch>`) and
   the commits. Give evidence for each: a commit, a test, a file, or a
   check. Say "not met" when you cannot find evidence. Do not assume.
3. **Check the rest.** From `get-change`:
   - **Checks:** `checks.state`. `failed` or `pending` is not ready. Name
     each failed or pending run. With no checks, say so.
   - **Review:** `review.decision`. `changes_requested` or
     `review_required` is not ready. If `review.pending` is true, the
     developer has an unsubmitted review: say so.
   - **Feedback:** run `next.js` with `--change`, as **Work on an item**
     says. `address-feedback` is not ready.
   - **Branch:** `mergeable` `conflicting` is not ready. When `behind` is
     more than 0, say how many commits behind `main` the branch is. It
     blocks only when `mergeState` is `behind` or `blocked`.
4. **Give the verdict.** The change is ready when every criterion is met
   and nothing in step 3 blocks it. Otherwise list exactly what remains,
   one line each, with what would fix it.
5. **Post it on the change, when the verdict changed.** Find the latest
   readiness comment in the change's `comments`. If its first line is the
   same as the new verdict's first line, do not post: tell the user the
   verdict instead. Otherwise pipe the summary to
   `comment --on <change> --key readiness --file -`, which adds a new
   version linked to the earlier one. Use this shape:

   ```
   **Ready to merge.** <or> **Not ready to merge:** <how many> things remain.

   <One or two plain sentences on the verdict.>

   | Criterion | Met | Evidence |
   |---|---|---|
   | <criterion, with its item reference> | Yes / No | <commit, test, file, or check> |

   **Checks:** <state, and any failed or pending run>
   **Review:** <decision, and who approved or asked for changes>
   **Branch:** <up to date or how far behind; conflicts or none>

   **Remains:**
   - <one line per thing left, and what would fix it>
   ```

   Leave out **Remains** when the change is ready.
6. **Offer to merge, only when ready.** Ask one plain question, such as
   "#31 is ready. Merge it into main?", and wait. A yes means an explicit
   yes to merging this change, in this session. When the user's own
   request was to merge this change, that request is the yes. Approval for
   another change, or from an earlier session, does not count. When the
   change is not ready, never offer to merge, even if asked: say what
   remains.
7. **Merge on a yes.** Run `merge-change --id <change> --approved`.
   - `PROTECTED`: report GitHub's rule as it is, and what would satisfy
     it. Never work around it.
   - Any other failure: report it, and leave the change open.
   - With a Jira tracker, the result also has `closed`, the Jira items now
     done, and `notClosed`. Report each item in `notClosed` with its
     `message`, so the developer can move it by hand. The merge stands. To
     try the move again, run `merge-change` again: it merges nothing twice.
8. **Finish.** After the merge, run **Finish a feature** for each feature
   the change closed, and reply with the link to the merged change.

### Finish a feature

Run this right after the last change for a feature merges, and whenever the
user asks ("close out feature #2", "is feature #2 done?"). The parent epic
then reads as a running record of shipped capabilities.

1. **Read the feature.** Run `get-item --id <feature>`, then `get-item` on
   each child, and collect the merged changes from all of them.
2. **Check that it is complete.** The feature is complete when it is closed,
   or when every child is closed and at least one change has merged. If it
   is not complete, list what is still open, and stop without commenting.
3. **Post the summary on the parent.** Pipe it to
   `comment --on <parent> --key feature-complete-<feature id> --file -`. The
   key keeps a re-run with the same text from posting twice.
   Keep it simple and small, in exactly this shape:

   ```
   **Feature completed: <feature title>** <feature reference>

   <One or two plain-language sentences on the capability it added.>

   **<Items line>:** <feature reference>, <child references, in order>
   **<Changes line>:** <merged change references>
   ```

   Write every reference in the provider's short form (see its reference
   file), never as a Markdown URL link: the provider expands short
   references into titled, status-aware links. The provider reference
   also names the two summary lines. When the tracker is not the code
   host, as with Jira and GitHub, the tracker's reference says how to
   write the changes: Jira does not expand `#44`, so its reference asks
   for a Markdown link to each pull request.
4. **Reply** with the link to the comment.

### Prepare a release

Use this when the user asks to release what has merged ("prepare a
release", "package this as the next release", "cut v0.2.0"). Cairn gathers
the work since the last release, proposes a version with its reason and the
notes, and publishes only after the developer says yes.

1. **Gather the work.** Run `list-changes`. Add `--merged-since <tag>` only
   when the user names the release to start from.
2. **Stop when `main` is not ready.** Say what is wrong and how to fix it,
   and draft nothing, when:
   - `tags.match` is false: the latest version tag here and on the provider
     differ. Name both. The developer decides which is right. Do not fetch,
     push, or delete tags yourself.
   - `main.match` is false: the clone's `main` differs from the
     provider's. Suggest `git pull` on `main`.
   - `main.checks.state` is `failed` or `pending`: name each run that is
     not passing. With `none`, go on, but say `main` has no checks.
   - `changes` is empty: there is nothing to release since `since.tag`.
3. **Propose the version.** Give each change one kind, from the change and
   the items it closes:
   - `breaking`: people who use the product must change what they do, such
     as a renamed or removed command, or a changed result.
   - `feature`: it closes a feature, or adds something people can do.
   - `fix`: anything else, such as a bug fix, docs, or tests.

   Pipe `{"since": <since.tag or null>, "changes": [{"id", "title",
   "kind"}]}` to `release.js next-version -`. Use the `tag` it returns, and
   give its `reason`. Say which changes you counted as breaking, and why.

   **A named version is a hint.** When the developer named a version, such
   as "cut v0.2.0" or `/cairn:release v0.2.0`, compare it with the `tag`.
   When the two differ, say both, give the `reason`, and propose the `tag`.
   The developer can answer with another version before the yes in step 5.

   **Stop when a draft has the tag.** When `drafts` from step 1 has a
   release with that `tag`, the release cannot be published. Name the
   draft with its `url`, its `created` date, and its `target` commit, and
   draft no notes. The developer decides what to do with it. A draft can
   be left over from a test. Do not delete it yourself, and do not pick
   another version to get around it.
4. **Draft the notes** in the plain style of **Comments**, for someone who
   uses the product and did not follow the work:

   ```markdown
   <One or two sentences: what people can do with this release.>

   ## What's new
   - <a capability, in plain words> (<feature>, <change>)

   ## Fixes
   - <what works now that did not> (<item>, <change>)

   ## Technical changes
   - <what changed underneath, when it matters to someone> (<change>)
   ```

   Group the work by feature. Group tasks under their feature, and leave
   them out of the notes on their own. Leave out a section with nothing
   in it. Write every reference in the provider's short form.
5. **Show it and wait.** Show the version, its reason, the notes, and the
   `main` commit it will tag, with its checks. If the repository records
   its version in a file, such as `package.json` or a plugin manifest, and
   that file does not say the new version, say so: the release will not
   change it. With a Jira tracker, say that the release also creates the
   Jira fix version with the same name and notes, and sets it on the Jira
   items it delivers. Name the epics that will get the release comment in step
   7. Then wait for an explicit yes. A yes to an earlier version or other
   notes does not count.
6. **Publish on a yes.** Pipe the notes to
   `publish-release --tag <tag> --target <main.remote> --file - --approved`.
   - `TAG_EXISTS`, `MAIN_MISMATCH`, or `CHECKS_FAILING`: report it as it
     is, with its message and its fix. Never pick another tag or target to get around it.
     Run `list-changes` again before proposing anything new. With a Jira
     tracker, `TAG_EXISTS` can also mean that Jira already released a fix
     version with that name. Nothing was published.
   - With a Jira tracker, the result has `trackerRelease`. Report each item
     in its `failed` with its `message`, and its `message` when `recorded`
     is false. The GitHub release stands either way.
7. **Link the release.** Comment once on each epic that is the `parent`
   of a feature in `items`, with
   `comment --on <epic> --key release-<tag> --file -`. Do not comment on
   the features: the notes already list them. A feature with no parent
   gets no comment. Keep it to one line and one sentence:

   ```
   **Released in <tag>:** <release url>

   <What this epic gained in the release, in one sentence.>
   ```

8. **Reply** with the link to the release, and the epics you commented on.

### Work on an item

Use this when the user names something to work on, in any words ("work on
#42", "work on KAN-12", "pick up the next task on the camera feature",
"continue the release feature"). Work from the provider's current state
alone, never from memory of an earlier session or from local planning
files. A brand-new session must reach the same step.

An item's id is the tracker's: a number such as `42` on GitHub, or a key
such as `KAN-12` on Jira. Write it in the tracker's short form: `#42`, or
`KAN-12` with no `#`. A change's id is always the code host's number, such
as `#31`.

1. **Find the item.** Pass the reference, link, or description to
   `find-item --query <text>`. Leave out the surrounding words ("work on",
   "pick up the next task on") and keep what names the item.
   - `exact` is true: use the single match.
   - Several matches: ask one short question listing them as references
     with their titles, and wait. Do not guess.
   - No matches: say so, and ask which item they mean.
2. **Read it.** Run `get-item --id <id>`.
3. **Choose the step.** Pipe the same `get-item` result to `next.js -`:

   ```
   node "<skill-root>/cairn.js" get-item --id <id> | node "<skill-root>/next.js" -
   ```

   When the item's `changes` include an open change, read it first with
   `get-change --id <change>`, save the result to a temporary file outside
   the repository, and add `--change <that file>` to the `next.js` call.
   Then `next.js` can see unanswered feedback.

   Follow the step it gives. Do not pick a different one. Tell the user the
   step and its `reason` in one line.
4. **Act on the step.**
   - `architect`: say the epic has no current architecture, with the
     `reason`, and offer **Record an epic's architecture**. It posts on the
     epic, so wait for a yes unless the user already asked for it.
   - `break-down`: say it has no features (or tasks) yet, and offer to
     break it down. Breaking down creates items, so wait for a yes unless
     the user already asked for a breakdown. Then run **Break an epic into
     features** or **Break a feature into tasks**. For a feature small
     enough to build in one change, that workflow says so.
   - `work-on-child`: say which child is next, then repeat from step 2 on
     that child. When the user asked for "the next task", this is how you
     reach it.
   - `address-feedback`: the open change has feedback that Cairn has not
     answered. Run **Address feedback**. It commits and replies where
     others read, so list the feedback first and wait for a yes, unless
     the user already asked you to work on the item or address the
     feedback.
   - `finish-feature`: run **Finish a feature**.
   - `release`: say every feature is closed, and offer **Prepare a
     release**. It publishes, so it always waits for the developer's yes.
   - `done`: say it is closed, and offer the next open sibling if the
     parent has one.
   - `implement` or `continue-change`: get the parent with `get-item` too.
     Read the item's body, its comments, and the parent's body. Comments
     often carry later decisions. For `continue-change`, also look at the
     open change it names. Then reply with a short summary **before
     writing any code**:
     - what the item asks for, in a sentence;
     - your approach, as a few steps, naming the files or areas you expect
       to touch;
     - open questions, or anything the item leaves unclear.

     Stop there and ask whether to proceed, unless the user already
     asked you to build it. On a yes, run **Implement through a change**.

### Implement through a change

Run this for the `implement` and `continue-change` steps of **Work on an
item**, once the user says to proceed. It takes the work from the item to a
change that is ready for review. A new session that runs it again continues
the same branch and the same change.

These rules have no exceptions:

- Never commit on `main`, and never push `main`.
- Never force-push, and never rewrite commits that are pushed.
- Never stash, discard, overwrite, or commit changes you did not make.
- Never run git or the provider's own commands for something a change
  command covers: `start-change`, `push-change`, and `save-change`.
- Never merge here. Merging happens only in **Check readiness and merge**,
  after the developer approves.

1. **Pick the unit.** The unit is the item the change is for.
   - A task under a feature: the unit is the feature. A feature gets one
     change, and each task is one or more commits on its branch.
   - A task or bug with no parent: the unit is that item.
   - When the user asked for only part of the unit, such as one task of a
     feature, the change is **partial**.
2. **Start or resume.** Choose a short name for the work: two to four
   lowercase words joined by hyphens, such as `epic-comment-only`. Run
   `start-change --for <unit> --name <short-name>`. The branch is
   `<kind>-<unit>/<short-name>`. For a partial change, add `--partial`, so
   that the unit stays open when the change merges. When the unit already
   has a branch, the command uses it and keeps its name. Tell the user the
   branch. For a Jira item the branch names the key, such as
   `feature-KAN-12/jira-setup`, and the pull request title starts with
   `KAN-12: `. Each push and the pull request are linked on the Jira item.
   When a result has `link.linked` false, tell the user its `message`: the
   change is fine, but the Jira item does not show it.
   - `NAME_NEEDED`: run the command again with `--name`.
   - `DIRTY_TREE`: stop. Show the user their uncommitted changes, and ask
     what they want to do with them. Do not offer to stash or move them
     yourself. Continue only after the user has dealt with them.
3. **Find where the work stands.** Read the commits on the branch that
   are not on `main` (`git log --oneline origin/main..HEAD`), and the
   unit's Decision and Blocked comments. A task whose work is already on
   the branch is done. When you cannot tell from the commit messages, read
   the diff. Do not build a task twice.
4. **Build the tasks in order.** Take the unit's open children in the
   order `get-item` lists them. Build them one after another, without
   stopping to report or to ask whether to go on. The tasks were thought
   through when the feature was broken down, and the developer sees the
   finished feature through its change. Stop early only when you are
   blocked, or need a decision or approval that is the developer's. For
   each one:
   - Read it with `get-item`, and build what it describes. Follow its
     technical notes, and check the work the way they say.
   - Run the project's own checks, and fix what fails.
   - Make each task one commit: the task is the commit boundary, so a
     reviewer can read the change task by task. Split a task into more
     commits only when one commit would mix unrelated steps. Stage files
     by name, and only files this work changed. Never stage everything.
   - Write a commit message a person can read. The first line says what
     changed, in plain words. After a blank line, say why, when the reason
     is not obvious. End with the task on its own line, as
     `For <reference>.` Do not put a closing word such as "closes" or
     "fixes" before a reference in a commit message.
   - Run `push-change` when the task is done, so the work is on the
     provider before the next task starts. If the push is rejected, stop
     and tell the user the message and the fix.
5. **Record decisions, not steps.** Post a `**Decision:**` comment on the
   unit for a choice the items do not settle. Do not post a comment for
   each task. The pushed commits show the work.
6. **Open the change.** When every task is built and the checks pass,
   draft the description. A reviewer, a product manager, and another agent
   must each understand the change from it, without the session and
   without reading the code first. Write it in the plain style of
   **Comments**.

   ```markdown
   # <title: what the change does, as a short statement>

   <The bottom line: one to three sentences on what a person who uses the
   product can do now, or what is different for them.>

   ## What changed
   ## Highlights
   ## How to test
   ## How it was validated
   ## Trade-offs and follow-up
   ```

   - **The opening** is for the reader who stops there. Say the effect on
     the user first. Do not start with file names or internal parts.
   - **What changed** explains the change in paragraphs, in terms a user
     understands: what was true before, what is true now, and why. Name
     code only where it helps the reviewer.
   - **Highlights** is optional. It is a short list of the details worth
     knowing, one line each. It sums up the explanation. It does not
     replace it.
   - **How to test** gives test cases a person or an agent can follow:
     what to do, and what to expect.
     - A command-line change: the exact commands in a code block, each
       with the output or result to expect.
     - A change people see: a screenshot of the result, with the steps to
       reach it. When you cannot attach a screenshot, say so, describe
       what the reader will see, and ask the user to add one.
     - An API or library change: a short call and its result.
   - **How it was validated** says what you ran and what happened,
     including anything that failed or was not run.
   - **Trade-offs and follow-up** says what the change leaves out, and
     why.

   Describe the change as it is. Do not copy the plan from the items. Do
   not write the closing lines: the command adds them. Do not put a closing
   word before a reference to an item that stays open.

   Pipe the draft to `structure.js change -` and fix every problem.

   Run `save-change --for <unit> --file -`. For a partial change, add
   `--partial --closes <ids>`, with the ids of the tasks this change
   finishes. The command opens the change, or updates the one that is
   already open, and checks what the change will close.
   - `CLOSES_MISMATCH`: the change is open, but it would close the wrong
     items. Follow the `fix`. When the fix needs the provider's own page,
     tell the user what to do there, and do not call the change ready.
7. **Reply briefly** with the link to the change, what was validated, and
   anything left open. The user reviews it. When they ask whether it is
   ready, or to merge it, run **Check readiness and merge**.

For `continue-change`, the change is already open. Do steps 2 to 5, then
run `save-change` again when the description no longer matches the work.

When a failure stops the work and the user cannot fix it in this session,
post a `**Blocked:**` comment on the unit, as **Comments** says.
