# Cairn

**A shared software development lifecycle for humans and agents.**

Cairn is an agentic CLI plugin for Claude Code and GitHub Copilot CLI. It helps you follow software development lifecycle (SDLC) best practices without repeatedly prompting your agent. It breaks down ideas into user-centric features and helps deliver them through software releases. It uses systems of record like GitHub to capture what was built and why decisions were made, so humans and agents can collaborate using the same tools.

Cairn follows the principles described in [Sharing agentic context in your SDLC tools](https://maxfelker.com/article/sharing-agentic-context-in-your-sdlc-tools).

## Composition of work

Cairn breaks ideas into epics and features that deliver end-to-end working software. Solutions architecture establishes shared technical decisions, while tasks define the work needed to implement each feature. Cairn records this information in a system of record like GitHub so everyone on the team, including agents, can review, comment on, and update the plan before implementation begins.

```mermaid
flowchart TD
    I((Idea))
    I --- E1[Epic A]
    I --- E2[Epic B]
    I --- E3[Epic C]
    E2 --- F1[Feature A]
    E2 --- F2[Feature B]
    F1 --- T1[Task 1]
    F1 --- T2[Task 2]
    F2 --- T3[Task 1]
    F2 --- T4[Task 2]
    T1 --- P1[Pull Request A]
    T2 --- P1
    T3 --- P2[Pull Request B]
    T4 --- P2
    P1 --- R((Release))
    P2 --- R
```

## Software development lifecycle

Cairn scopes tasks before implementation so developers and agents can build what the team has agreed upon. Work comes together in pull requests where humans and agents can review code, share evidence, and provide feedback.

Cairn works with existing CI/CD pipelines and follows semantic versioning and release management best practices. It helps you produce human-friendly release notes and changelogs that make it easy to communicate new capabilities to users.

```mermaid
flowchart LR
    I((Idea)) --> E[Epic]
    E --> F1[Feature A]
    E --> F2[Feature B]
    F1 --> T1[Task 1]
    F1 --> T2[Task 2]
    F2 --> T3[Task 1]
    F2 --> T4[Task 2]
    T1 --> P1[Pull Request A]
    T2 --> P1
    T3 --> P2[Pull Request B]
    T4 --> P2
    P1 --> V1[Review]
    P2 --> V2[Review]
    V1 --> M1[Merge]
    V2 --> M2[Merge]
    M1 --> R((Release))
    M2 --> R
```

## Get started

Cairn currently supports Claude Code, GitHub Copilot CLI, GitHub, and Jira as a tracker for work items. You need `git`, Node.js 18 or later, and the [GitHub CLI](https://cli.github.com).

**1. Install Cairn**

In Claude Code:

```
/plugin marketplace add maxfelker/cairn
/plugin install cairn@cairn
```

From your shell, outside a Copilot chat session:

```bash
copilot plugin marketplace add maxfelker/cairn
copilot plugin install cairn@cairn
```

Both hosts consume the same Cairn marketplace package and shared skill.

**2. Authenticate with GitHub**

```bash
gh auth login
```

Skip this step if you are already authenticated.

**3. Keep tickets in Jira (optional)**

Cairn can keep the work items in Jira while the code stays on GitHub.
Install the [TWG CLI](https://developer.atlassian.com/cloud/twg-cli/getting-started/installation/)
and run `twg setup` to sign in to your Atlassian site. Then ask Cairn to use
Jira for the tickets. Cairn checks both logins and writes a `.cairn` file in
your clone:

```json
{"code": "github:OWNER/REPO", "tracker": "jira:example.atlassian.net/KAN"}
```

Cairn plans epics, features, and tasks as Jira work items, with its
comments on them. "Work on KAN-12" makes a branch and a pull request that
carry the key, and links both on the Jira item. When Cairn merges the pull request,
the Jira items it delivers move to Done, and a release also appears in
Jira as a released fix version.

Add `.cairn` to your `.gitignore`. Cairn does not edit `.gitignore` for you.
You can commit `.cairn` to share one setup, but we recommend against it.

**4. Verify your installation**

Verify a Claude Code installation in the host:

```
/plugin list cairn
```

Verify a Copilot installation:

```bash
copilot skill list --json
```

## How to use Cairn

Cairn determines what to do based on your request and the current state of work in GitHub. Use natural language to guide your work through the software development lifecycle.

In Claude Code, start a step with its `/cairn:` command, or ask in your own
words. Type `/cairn` to see each command and what it needs. In Copilot CLI,
start an interactive `copilot` session and use the natural-language prompts
below. Copilot discovers the same shared skills from the installed plugin.
A step without a command starts from its example prompt.

| Activity | Command | Example prompt |
|---|---|---|
| Create an epic | `/cairn:create-epic <idea>` | Plan this idea: `<paste your idea, notes, document links, website URLs, or file paths>` |
| Define features | `/cairn:feature-breakdown <epic>` | Break down epic #1 into features |
| Establish solutions architecture | `/cairn:architecture <epic>` | How should we build epic #1? |
| Define technical tasks | `/cairn:task-breakdown <feature>` | Break down feature #2 into tasks |
| Implement a feature | `/cairn:work-on <item>` | Work on #2 |
| Address review feedback | `/cairn:address-feedback <pull request>` | Address the feedback on #31 |
| Create a release | `/cairn:release [version]` | Prepare a release |

Cairn proposes the release version from the merged work. A version that you name, such as `/cairn:release v0.2.0`, is a hint. Cairn requires human approval before merging pull requests or publishing releases.

### Copilot interaction and recovery

Copilot may ask you to approve a tool action before Cairn runs it. Approve
only the action you intend, then answer any normal Cairn question in the
conversation. Cairn uses the host's question facility when one is available;
otherwise it asks the same short question in chat and waits for your answer.

Cairn uses the GitHub CLI as its provider adapter. It never asks for or stores
a token. Run `gh auth login` yourself if setup reports that GitHub is not
authenticated, then retry the request:

```bash
gh auth login
```

To keep tickets in Jira from Copilot, sign in to your Atlassian site with
TWG, and check the login. Cairn never asks for or stores an Atlassian token
either:

```bash
twg setup
twg doctor
```

Then, in a `copilot` session in your clone, ask Cairn to use Jira for the
tickets. Cairn writes the `.cairn` file, as in step 3 of
[Get started](#get-started). Add `.cairn` to your `.gitignore`. Cairn runs
TWG from inside its own Node scripts, so approving `node` also covers the
Jira commands. Uninstalling Cairn leaves `.cairn` in place, because the file
belongs to you.

The installed skill resolves its scripts from Copilot's discovered `cairn`
skill path. It does not require a `CLAUDE_SKILL_DIR` environment variable.
Quoted paths keep installed locations with spaces working.

You can optionally verify a model-backed prompt with:

```bash
copilot -p "is Cairn set up?" --allow-tool 'shell(node:*)'
```

With a Jira `.cairn`, the answer reports both sources: Jira for the tickets
and GitHub for the code. This consumes a premium request and requires
access to the Copilot API. Use
`copilot plugin list --json` and `copilot skill list --json` for deterministic
installation and discovery checks instead.

## Manage the plugin

| Action | Command |
|---|---|
| Install | `/plugin install cairn@cairn` |
| Install for a team | `claude plugin install cairn@cairn --scope project` |
| Disable | `/plugin disable cairn@cairn` |
| Enable | `/plugin enable cairn@cairn` |
| Update marketplace | `/plugin marketplace update cairn` |
| Update plugin | `/plugin update cairn@cairn` |
| Uninstall | `/plugin uninstall cairn@cairn` |
| Remove marketplace | `/plugin marketplace remove cairn` |

Run the team install command in a shell in your repository, not in Claude Code. Then commit `.claude/settings.json`. Restart Claude Code after you update Cairn.

For Copilot, run `copilot plugin marketplace update cairn` and then
`copilot plugin update cairn@cairn`. Start a fresh session after an update.

Your engineering context remains in GitHub, or in Jira, even if you uninstall Cairn. Uninstalling leaves the `.cairn` file in each clone that has one. Delete it if you no longer need it.

### Uninstall Cairn from Copilot

Uninstall the plugin before removing its marketplace:

```bash
copilot plugin uninstall cairn@cairn
copilot plugin marketplace remove cairn --force
```

Copilot 1.0.117 removes a copied GitHub marketplace installation. A local
marketplace installation has source `live`, so uninstall disables the plugin
and may leave its entry visible in `copilot plugin list --json`; it never
deletes the external checkout. In either case, start a fresh discovery check:

```bash
copilot plugin list --json
copilot skill list --json
copilot plugin marketplace list --json
```

The Cairn plugin must no longer be enabled, the `cairn` plugin skill must be
absent, and the marketplace registration must be gone. Unrelated built-in
plugins and marketplaces can remain.

Marketplace removal without `--force` fails while an enabled Cairn plugin is
installed. The lifecycle tests therefore verify that failed removal leaves
the registration intact, uninstall Cairn first, and use `--force` for
deterministic cleanup. A second `copilot plugin uninstall cairn@cairn` exits
with status 1 and reports that Cairn is not installed; that is an already
uninstalled result, not a failure to recover.

Cairn has no separate local data store. If cleanup is interrupted, rerun
uninstall, rerun forced marketplace removal if the registration remains, and
check fresh plugin and skill discovery. Do not delete the live checkout as a
substitute for Copilot's uninstall commands.

## Contributing

See [CONTRIBUTING.md](https://github.com/maxfelker/cairn/blob/main/CONTRIBUTING.md) to contribute to Cairn.

## License

[GPL-3.0](https://github.com/maxfelker/cairn/blob/main/LICENSE)
