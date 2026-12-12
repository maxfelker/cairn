#!/usr/bin/env node
// Jira provider adapter. It fills the tracker role of contract.md over the
// TWG CLI (`twg`), using the user's own Atlassian login. The code stays on a
// code host, such as GitHub, which another adapter runs.

'use strict';

const { KINDS, run, fail, flags, cli, readSetup } = require('./lib.js');

const PROVIDER = 'jira';
const ROLES = ['tracker'];

const INSTALL_FIX = 'Install the TWG CLI from https://developer.atlassian.com/cloud/twg-cli/getting-started/installation/, then run twg setup.';

// The tracker actions. TWG does not report a user's Jira project
// permissions, so access lists them all and Jira refuses what the login
// may not do. Add a row only when a feature needs it.
const ACTIONS = {
  comment: { doing: 'commenting on work items' },
  'create-item': { doing: 'creating work items' },
  label: { doing: 'setting work item types and labels' },
  'link-child': { doing: 'linking child work items' },
};

// The usual work item type for each kind. The adapter reads the project's
// own types, with kindSpecs, before it writes.
const KIND_TYPES = { epic: 'Epic', feature: 'Feature', task: 'Subtask', bug: 'Bug' };

// How each kind is recorded in a project, from its work item types
// ({name, hierarchyLevel, subtask}). The epic is the level 1 type, and the
// feature is the level 0 Feature, or Story. A task is a subtask of its
// feature. A bug is the Bug type, or a Task with the `bug` label when the
// project has no Bug type. A kind with no type is left out.
function kindSpecs(types) {
  const named = (level, ...names) => names
    .map((n) => types.find((t) => t.hierarchyLevel === level && t.name.toLowerCase() === n))
    .find(Boolean);
  const specs = {};
  const epic = types.find((t) => t.hierarchyLevel === 1);
  const feature = named(0, 'feature', 'story');
  const task = types.find((t) => t.hierarchyLevel === -1 || t.subtask);
  const bug = named(0, 'bug');
  const plain = named(0, 'task');
  if (epic) specs.epic = { via: 'type', type: epic.name };
  if (feature) specs.feature = { via: 'type', type: feature.name };
  if (task) specs.task = { via: 'type', type: task.name };
  if (bug) specs.bug = { via: 'type', type: bug.name };
  else if (plain) specs.bug = { via: 'label', type: plain.name, label: 'bug' };
  return specs;
}

// The project's work item types, mapped to kinds.
function projectKinds(ctx, t) {
  const r = twg(ctx, t.site, ['jira', 'workitem', 'types', 'query', '--project', t.project]);
  if (!r.ok) return twgFailed(r, t, `reading the work item types of ${t.project}`);
  return { ok: true, specs: kindSpecs(parse(r).data || []) };
}

// A kind the project has no type for.
function noKind(kind, t) {
  return fail('TARGET_UNAVAILABLE', `The Jira project ${t.project} has no work item type for a ${kind}.`, `Ask a Jira admin of ${t.site} to add one to ${t.project}, or use another project.`);
}

// A tracker source: the Atlassian site, then the project key.
const SOURCE = /^([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\/([A-Z][A-Z0-9_]+)$/i;

// Run twg in agent mode on the clone's site, with the JSON on stdout. In
// agent mode twg otherwise may write a large result to a file and print a
// YAML summary instead. Never throws.
function twg({ exec = run, cwd }, site, args) {
  return exec('twg', [...args, '-o', 'json', '--output-summary', 'none', '--site', site], { cwd, env: { ...process.env, TWG_AGENT_DEFAULTS: '1' } });
}

// TWG's error message. Failures may come as YAML even with -o json.
function twgMessage(r) {
  const text = `${r.stdout}\n${r.stderr}`;
  try {
    const data = JSON.parse(r.stdout);
    if (data && data.error && data.error.message) return data.error.message;
  } catch { /* not JSON */ }
  const m = /message:\s*"?([^"\n]+)"?/.exec(text);
  return m ? m[1].trim() : (text.trim().split('\n')[0] || 'no details');
}

function parse(r) {
  try {
    return JSON.parse(r.stdout) || {};
  } catch {
    return {};
  }
}

// A failed twg call in the contract's words.
function twgFailed(r, t, what) {
  if (r.missing) return fail('CLI_MISSING', 'The TWG CLI (twg) is not installed.', INSTALL_FIX);
  const why = twgMessage(r);
  if (/token|login|auth/i.test(why)) return fail('NOT_LOGGED_IN', `twg is not logged in to ${t.site}: ${why}`, loginFix(t.site));
  if (/does not exist|not found|no project/i.test(why)) return fail('TARGET_UNAVAILABLE', `Jira could not find what Cairn asked for while ${what}: ${why}`, `Check the key, and that your login can see it in ${t.project}.`);
  return fail('PROVIDER_ERROR', `Jira rejected ${what}: ${why}`, 'Check the message above, then try again.');
}

function loginFix(site) {
  return `Run twg setup in your own terminal and sign in to ${site}, then ask again.`;
}

// Which Jira project does this clone's work go to? It comes from .cairn.
function target({ exec = run, cwd } = {}) {
  const s = readSetup({ exec, cwd });
  if (!s.ok) return s;
  if (!s.setup || s.setup.tracker.adapter !== PROVIDER) {
    return fail('NOT_THIS_PROVIDER', 'This clone does not name Jira as its tracker.', 'Run Cairn\'s setup and choose Jira as the tracker.');
  }
  const m = SOURCE.exec(s.setup.tracker.target);
  if (!m) {
    return fail('BAD_SETUP', `${s.path} names the Jira tracker "${s.setup.tracker.target}", which is not SITE/PROJECT.`, 'Run Cairn\'s setup again, with a tracker such as jira:example.atlassian.net/KAN.');
  }
  const site = m[1].toLowerCase();
  const project = m[2].toUpperCase();
  return { ok: true, provider: PROVIDER, target: `${site}/${project}`, site, project };
}

// Is twg logged in to the clone's site? Only the login name is read.
// Tokens and token sources are never copied into the result.
function auth({ exec = run, cwd } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const r = twg({ exec, cwd }, t.site, ['doctor']);
  if (r.missing) return fail('CLI_MISSING', 'The TWG CLI (twg) is not installed.', INSTALL_FIX);
  let data;
  try {
    data = JSON.parse(r.stdout).data;
  } catch {
    return fail('CLI_MISSING', 'This version of the TWG CLI cannot report its login as JSON.', 'Update it with twg upgrade.');
  }
  const conn = (data && data.connectivity) || {};
  if (!conn.ok) {
    return fail('NOT_LOGGED_IN', `twg is not logged in to ${t.site}: ${conn.message || 'no login found'}`, loginFix(t.site));
  }
  const login = data.auth && data.auth.resolved && data.auth.resolved.user;
  return { ok: true, provider: PROVIDER, login: login || null, site: t.site };
}

// What may the user do in the project? TWG does not report Jira
// permissions, so this checks that the project exists and the login can
// see it, and lists every tracker action. Jira itself refuses a change the
// login may not make.
function access({ exec = run, cwd, action } = {}) {
  if (action !== undefined && !ACTIONS[action]) {
    return fail('UNKNOWN_ACTION', `The Jira provider does not know the action "${action}".`, `Use one of: ${Object.keys(ACTIONS).join(', ')}.`);
  }
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const r = twg({ exec, cwd }, t.site, ['jira', 'space', 'get', t.project]);
  if (r.missing) return fail('CLI_MISSING', 'The TWG CLI (twg) is not installed.', INSTALL_FIX);
  if (!r.ok) {
    const why = twgMessage(r);
    if (/token|login|auth/i.test(why)) return fail('NOT_LOGGED_IN', `twg is not logged in to ${t.site}: ${why}`, loginFix(t.site));
    return fail('TARGET_UNAVAILABLE', `The Jira project ${t.project} on ${t.site} was not found, or your login cannot see it: ${why}`, `Check the project key in .cairn, or ask a Jira admin of ${t.site} for access to ${t.project}.`);
  }
  return {
    ok: true,
    provider: PROVIDER,
    target: t.target,
    permission: 'unverified',
    allowed: Object.keys(ACTIONS),
    note: 'TWG does not report Jira permissions. Jira refuses a change your login may not make, and Cairn reports it.',
  };
}

// Everything the setup check needs. A failed step leaves the steps after it
// with that same failure.
function check({ exec = run, cwd } = {}) {
  const t = target({ exec, cwd });
  const a = t.ok ? auth({ exec, cwd }) : t;
  const acc = a.ok ? access({ exec, cwd }) : a;
  const first = [t, a, acc].find((r) => !r.ok);
  const head = first
    ? { ok: false, code: first.code, message: first.message, fix: first.fix }
    : { ok: true, provider: PROVIDER };
  return { ...head, target: t, auth: a, access: acc };
}

// Work item commands come with later changes. Until then they say so,
// after the setup checks, so a broken setup is still reported first.
function notYet(name) {
  return () => {
    const t = target();
    if (!t.ok) return t;
    return fail('PROVIDER_ERROR', `Cairn cannot run ${name} on Jira yet.`, 'Keep GitHub issues as the tracker until a Cairn release adds Jira work items.');
  };
}

const commands = {
  target: (args) => (args.length ? null : target()),
  auth: (args) => (args.length ? null : auth()),
  access: (args) => {
    const f = flags(args, ['for']);
    return f && access({ action: f.for });
  },
  check: (args) => (args.length ? null : check()),
  comment: notYet('comment'),
  'find-item': notYet('find-item'),
  'get-item': notYet('get-item'),
  'list-items': notYet('list-items'),
  'order-children': notYet('order-children'),
  'save-item': notYet('save-item'),
};

if (require.main === module) {
  process.exitCode = cli(commands, process.argv.slice(2));
}

module.exports = { name: PROVIDER, roles: ROLES, commands, actions: ACTIONS, kinds: Object.fromEntries(KINDS.map((k) => [k, KIND_TYPES[k]])), target, auth, access, check, twgMessage, kindSpecs };
