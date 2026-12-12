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

## Commands

| Command | What it runs | Notes |
|---|---|---|
| `target` | reads `.cairn` | The site and the project key |
| `auth` | `twg doctor` | Reports only the login |
| `access [--for <action>]` | `twg jira space get <project>` | See Access |
| `check` | all three | For the setup check |

The work item commands are not available yet. They report that Cairn
cannot run them on Jira yet.
