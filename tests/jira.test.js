'use strict';

// The Jira adapter, run against the mock TWG CLI in tests/fake-twg. Nothing
// reaches Atlassian.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const SKILL = path.join(__dirname, '..', 'skills', 'cairn');
const JIRA = path.join(SKILL, 'providers', 'jira.js');
const ROUTER = path.join(SKILL, 'cairn.js');
const FAKE_TWG_DIR = path.join(__dirname, 'fake-twg');
const REAL_GIT = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const SITE = 'octo.atlassian.net';
const { kindSpecs } = require(JIRA);

// The work item types of a team-managed project, as KAN has them, and of a
// company-managed project.
const TEAM_TYPES = [
  { name: 'Epic', hierarchyLevel: 1, subtask: false },
  { name: 'Subtask', hierarchyLevel: -1, subtask: true },
  { name: 'Feature', hierarchyLevel: 0, subtask: false },
  { name: 'Task', hierarchyLevel: 0, subtask: false },
];
const COMPANY_TYPES = [
  { name: 'Epic', hierarchyLevel: 1, subtask: false },
  { name: 'Story', hierarchyLevel: 0, subtask: false },
  { name: 'Task', hierarchyLevel: 0, subtask: false },
  { name: 'Sub-task', hierarchyLevel: -1, subtask: true },
  { name: 'Bug', hierarchyLevel: 0, subtask: false },
];

// A clone whose .cairn names `tracker`, a PATH with git and (unless `twg` is
// false) the mock twg, and a state file for the mock.
function jiraClone({ tracker = `jira:${SITE}/KAN`, state = {}, twg = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-jira-'));
  const cwd = path.join(root, 'clone');
  fs.mkdirSync(cwd);
  execFileSync(REAL_GIT, ['init', '-q', '-b', 'main'], { cwd });
  execFileSync(REAL_GIT, ['remote', 'add', 'origin', 'git@github.com:octo/repo.git'], { cwd });
  if (tracker) fs.writeFileSync(path.join(cwd, '.cairn'), JSON.stringify({ code: 'github:octo/repo', tracker }));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync(REAL_GIT, path.join(bin, 'git'));
  const stateFile = path.join(root, 'twg.json');
  fs.writeFileSync(stateFile, JSON.stringify({ site: SITE, user: 'octo@example.com', loggedIn: true, projects: ['KAN'], calls: [], ...state }));
  const env = { HOME: root, PATH: [...(twg ? [FAKE_TWG_DIR] : []), bin, path.dirname(process.execPath)].join(path.delimiter), FAKE_TWG_STATE: stateFile };
  const runFile = (file, ...args) => {
    const r = spawnSync(process.execPath, [file, ...args], { cwd, env, encoding: 'utf8' });
    return { status: r.status, out: JSON.parse(r.stdout), stderr: r.stderr };
  };
  return {
    run: (...args) => runFile(JIRA, ...args),
    router: (...args) => runFile(ROUTER, ...args),
    calls: () => JSON.parse(fs.readFileSync(stateFile, 'utf8')).calls,
  };
}

test('target reads the site and the project from .cairn', () => {
  const { out } = jiraClone().run('target');
  assert.deepEqual(out, { ok: true, provider: 'jira', target: `${SITE}/KAN`, site: SITE, project: 'KAN' });
});

test('target is NOT_THIS_PROVIDER without a Jira tracker', () => {
  assert.equal(jiraClone({ tracker: null }).run('target').out.code, 'NOT_THIS_PROVIDER');
  assert.equal(jiraClone({ tracker: 'github:octo/repo' }).run('target').out.code, 'NOT_THIS_PROVIDER');
});

test('target is BAD_SETUP when the tracker is not SITE/PROJECT', () => {
  const { out } = jiraClone({ tracker: 'jira:KAN' }).run('target');
  assert.equal(out.code, 'BAD_SETUP');
});

test('auth reports the login, and runs twg in agent mode on the clone\'s site', () => {
  const c = jiraClone();
  const { status, out } = c.run('auth');
  assert.equal(status, 0);
  assert.deepEqual(out, { ok: true, provider: 'jira', login: 'octo@example.com', site: SITE });
  assert.deepEqual(c.calls()[0], ['doctor', '-o', 'json', '--output-summary', 'none', '--site', SITE]);
});

test('auth is NOT_LOGGED_IN without a login for the site', () => {
  const { out } = jiraClone({ state: { loggedIn: false } }).run('auth');
  assert.equal(out.code, 'NOT_LOGGED_IN');
  assert.match(out.fix, /twg setup/);
  assert.equal(jiraClone({ state: { site: 'other.atlassian.net' } }).run('auth').out.code, 'NOT_LOGGED_IN');
});

test('auth is CLI_MISSING without twg', () => {
  const { out } = jiraClone({ twg: false }).run('auth');
  assert.equal(out.code, 'CLI_MISSING');
  assert.match(out.fix, /twg-cli/);
});

test('access lists every tracker action as unverified for a project the login can see', () => {
  const { out } = jiraClone().run('access');
  assert.equal(out.ok, true);
  assert.equal(out.permission, 'unverified');
  assert.deepEqual(out.allowed, ['comment', 'create-item', 'label', 'link-child']);
  assert.equal(jiraClone().run('access', '--for', 'create-item').out.ok, true);
});

test('access refuses an unknown project, a missing login, and an unknown action', () => {
  const missing = jiraClone({ state: { projects: [] } }).run('access').out;
  assert.equal(missing.code, 'TARGET_UNAVAILABLE');
  assert.match(missing.message, /No project could be found with key 'KAN'/);
  assert.equal(jiraClone({ state: { loggedIn: false } }).run('access').out.code, 'NOT_LOGGED_IN');
  assert.equal(jiraClone().run('access', '--for', 'push').out.code, 'UNKNOWN_ACTION');
});

test('check reports target, auth, and access, and stops at the first failure', () => {
  const ok = jiraClone().run('check').out;
  assert.equal(ok.ok, true);
  assert.equal(ok.access.permission, 'unverified');
  const out = jiraClone({ state: { loggedIn: false } }).run('check').out;
  assert.equal(out.code, 'NOT_LOGGED_IN');
  assert.equal(out.access.code, 'NOT_LOGGED_IN');
});

test('work item commands say that Jira does not support them yet', () => {
  const { out } = jiraClone().run('get-item', '--id', 'KAN-1');
  assert.equal(out.code, 'PROVIDER_ERROR');
  assert.match(out.message, /cannot run get-item on Jira yet/);
});

test('the router runs the setup checks on Jira as the tracker', () => {
  const { out } = jiraClone().router('check');
  assert.equal(out.tracker.provider, 'jira');
  assert.equal(out.tracker.ok, true);
  assert.equal(out.codeHost.target.target, 'octo/repo');
  assert.equal(jiraClone().router('access', '--for', 'create-item').out.provider, 'jira');
});

test('kindSpecs maps the kinds of a team-managed project, with a bug as a labeled Task', () => {
  assert.deepEqual(kindSpecs(TEAM_TYPES), {
    epic: { via: 'type', type: 'Epic' },
    feature: { via: 'type', type: 'Feature' },
    task: { via: 'type', type: 'Subtask' },
    bug: { via: 'label', type: 'Task', label: 'bug' },
  });
});

test('kindSpecs maps the kinds of a company-managed project, with Story as the feature', () => {
  assert.deepEqual(kindSpecs(COMPANY_TYPES), {
    epic: { via: 'type', type: 'Epic' },
    feature: { via: 'type', type: 'Story' },
    task: { via: 'type', type: 'Sub-task' },
    bug: { via: 'type', type: 'Bug' },
  });
});

test('kindSpecs leaves out a kind the project has no type for', () => {
  assert.deepEqual(kindSpecs([{ name: 'Task', hierarchyLevel: 0, subtask: false }]), { bug: { via: 'label', type: 'Task', label: 'bug' } });
});
