# Cairn

**A shared software development lifecycle for humans and agents.**

Cairn is a Claude Code and GitHub Copilot CLI plugin that helps you follow software development lifecycle (SDLC) best practices without repeatedly prompting your agent. It breaks down ideas into user-centric features and helps deliver them through software releases. It uses systems of record like GitHub to capture what was built and why decisions were made, so humans and agents can collaborate using the same tools.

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

Cairn currently supports Claude Code, GitHub Copilot CLI, and GitHub. You need `git`, Node.js 18 or later, and the [GitHub CLI](https://cli.github.com).

**1. Install Cairn**

In Claude Code:

```
/plugin marketplace add maxfelker/cairn
/plugin install cairn@cairn
```

In GitHub Copilot CLI:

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

**3. Verify your installation**

Verify a Claude Code installation in the host:

```
/plugin list cairn
```

Verify a Copilot installation from a fresh shell:

```bash
copilot plugin list --json
copilot skill list --json
```

The Copilot lists can contain unrelated built-in plugins and skills. Look for
the enabled `cairn` plugin and the `cairn` skill in each result. These commands
check installation and discovery without making a model-backed request.

To install a checkout you are developing, register the checkout as a
marketplace instead of installing the path directly:

```bash
copilot plugin marketplace add "$PWD"
copilot plugin install cairn@cairn
```

Copilot reports this local installation with source `live`. Edits become
available in the next session without copying the checkout.

## How to use Cairn

Cairn determines what to do based on your request and the current state of work in GitHub. Use natural language to guide your work through the software development lifecycle.

Start a step with its `/cairn:` command, or ask in your own words. Type `/cairn` to see each command and what it needs. A step without a command starts from its example prompt.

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

Your engineering context remains in GitHub even if you uninstall Cairn.

### Troubleshoot Copilot discovery

If Copilot cannot find Cairn, check `copilot plugin list --json` before
starting a model session. Confirm that `cairn@cairn` is enabled. Then check
`copilot skill list --json` for the plugin skill named `cairn`.

Keep `COPILOT_HOME` and `COPILOT_CACHE_HOME` separate when isolating a test.
Setting only one does not produce a clean Copilot profile. The deterministic
install check in [tests/copilot-lifecycle.js](tests/copilot-lifecycle.js)
uses temporary values for both and verifies GitHub and local marketplace
sources on Copilot CLI 1.0.117.

## Contributing

See [CONTRIBUTING.md](https://github.com/maxfelker/cairn/blob/main/CONTRIBUTING.md) to contribute to Cairn.

## License

[GPL-3.0](https://github.com/maxfelker/cairn/blob/main/LICENSE)
