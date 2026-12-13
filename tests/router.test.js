'use strict';

// The router, skills/cairn/cairn.js, runs each command on the adapter that
// fills its role, from the clone's .cairn file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const SKILL = path.join(__dirname, '..', 'skills', 'cairn');
const ROUTER = path.join(SKILL, 'cairn.js');
const { dispatch, roleOf } = require(ROUTER);

function repo(setup) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-router-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:octo/repo.git');
  if (setup !== undefined) fs.writeFileSync(path.join(dir, '.cairn'), typeof setup === 'string' ? setup : JSON.stringify(setup));
  return dir;
}

function runIn(dir, file, args) {
  const r = spawnSync(process.execPath, [file, ...args], { cwd: dir, encoding: 'utf8' });
  return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null };
}

// A stand-in adapter that records the command it ran.
function fake(name, roles) {
  const commands = new Proxy({}, {
    get: (_, cmd) => (args) => ({ ok: true, adapter: name, cmd, args, ...(cmd === 'get-item' ? { item: { kind: 'feature' }, changes: [] } : {}) }),
    has: () => true,
  });
  return { name, roles, commands };
}

test('roleOf sends each command to its role', () => {
  assert.equal(roleOf('get-item', []), 'tracker');
  assert.equal(roleOf('save-change', []), 'code');
  assert.equal(roleOf('comment', ['--on', 'KAN-12', '--file', '-']), 'tracker');
  assert.equal(roleOf('comment', ['--on', '31', '--file', '-']), 'code');
  assert.equal(roleOf('access', ['--for', 'push']), 'code');
  assert.equal(roleOf('access', ['--for', 'create-item']), 'tracker');
  assert.equal(roleOf('access', ['--for', 'comment']), 'tracker');
  assert.equal(roleOf('check', []), 'both');
});

test('without .cairn, the router gives the same result as the GitHub adapter', () => {
  const dir = repo();
  const direct = runIn(dir, path.join(SKILL, 'providers', 'github.js'), ['target']);
  const routed = runIn(dir, ROUTER, ['target']);
  assert.equal(routed.status, 0);
  assert.deepEqual(routed.out, direct.out);
});

test('a .cairn that is not JSON fails with BAD_SETUP', () => {
  const r = runIn(repo('{not json'), ROUTER, ['target']);
  assert.equal(r.status, 1);
  assert.equal(r.out.code, 'BAD_SETUP');
});

test('a .cairn without both sources fails with BAD_SETUP', () => {
  const r = runIn(repo({ code: 'github:octo/repo' }), ROUTER, ['target']);
  assert.equal(r.out.code, 'BAD_SETUP');
  assert.match(r.out.message, /"tracker"/);
});

test('a .cairn that names an unknown adapter fails with BAD_SETUP', () => {
  const r = runIn(repo({ code: 'github:octo/repo', tracker: 'nope:x' }), ROUTER, ['get-item', '--id', '1']);
  assert.equal(r.out.code, 'BAD_SETUP');
  assert.match(r.out.message, /no nope adapter/);
});

test('a .cairn that gives an adapter a role it cannot fill fails with BAD_SETUP', () => {
  const cwd = repo({ code: 'jira:x/KAN', tracker: 'github:octo/repo' });
  const load = (n) => (n === 'jira' ? fake('jira', ['tracker']) : fake('github', ['tracker', 'code']));
  const r = dispatch('get-item', ['--id', '1'], { cwd, load });
  assert.equal(r.code, 'BAD_SETUP');
  assert.match(r.message, /cannot be a code/);
});

test('with two sources, each command goes to the adapter of its role', () => {
  const cwd = repo({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN' });
  const mods = { github: fake('github', ['tracker', 'code']), jira: fake('jira', ['tracker']) };
  const opts = { cwd, load: (n) => mods[n] };
  assert.equal(dispatch('get-item', ['--id', 'KAN-1'], opts).adapter, 'jira');
  const started = dispatch('start-change', ['--for', 'KAN-1'], opts);
  assert.equal(started.adapter, 'github');
  assert.deepEqual(started.args, ['--for', 'KAN-1', '--kind', 'feature'], 'the tracker gives the kind for the branch name');
  assert.equal(dispatch('comment', ['--on', 'KAN-1', '--file', '-'], opts).adapter, 'jira');
  assert.equal(dispatch('comment', ['--on', '31', '--file', '-'], opts).adapter, 'github');
  const both = dispatch('check', [], opts);
  assert.equal(both.ok, true);
  assert.equal(both.tracker.adapter, 'jira');
  assert.equal(both.codeHost.adapter, 'github');
  assert.equal(dispatch('not-a-command', [], opts), null);
});

test('a shared command fails when either adapter fails, and keeps both results', () => {
  const cwd = repo({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN' });
  const jira = fake('jira', ['tracker']);
  jira.commands = { auth: () => ({ ok: false, code: 'NOT_LOGGED_IN', message: 'm', fix: 'f' }) };
  const opts = { cwd, load: (n) => (n === 'jira' ? jira : fake('github', ['tracker', 'code'])) };
  const r = dispatch('auth', [], opts);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'NOT_LOGGED_IN');
  assert.equal(r.codeHost.ok, true);
});

test('setup writes .cairn after both checks pass, and reports whether git ignores it', () => {
  const cwd = repo();
  const mods = { github: fake('github', ['tracker', 'code']), jira: fake('jira', ['tracker']) };
  const { setup } = require(ROUTER);
  const r = setup({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN', cwd, load: (n) => mods[n] });
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(r.ignored, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, '.cairn'), 'utf8')), { code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN' });

  fs.writeFileSync(path.join(cwd, '.gitignore'), '.cairn\n');
  const again = setup({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN', cwd, load: (n) => mods[n] });
  assert.equal(again.changed, false);
  assert.equal(again.ignored, true);
  assert.equal(fs.readFileSync(path.join(cwd, '.gitignore'), 'utf8'), '.cairn\n', 'setup never edits .gitignore');
});

test('setup writes nothing when a check fails, and keeps the earlier .cairn', () => {
  const { setup } = require(ROUTER);
  const jira = fake('jira', ['tracker']);
  jira.commands = { target: () => ({ ok: true }), check: () => ({ ok: false, code: 'NOT_LOGGED_IN', message: 'm', fix: 'f' }) };
  const load = (n) => (n === 'jira' ? jira : fake('github', ['tracker', 'code']));

  const fresh = repo();
  const r = setup({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN', cwd: fresh, load });
  assert.equal(r.code, 'NOT_LOGGED_IN');
  assert.equal(r.written, false);
  assert.equal(fs.existsSync(path.join(fresh, '.cairn')), false);

  const earlier = { code: 'github:octo/repo', tracker: 'github:octo/repo' };
  const kept = repo(earlier);
  setup({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN', cwd: kept, load });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(kept, '.cairn'), 'utf8')), earlier);
});

test('setup refuses a code source that does not match the clone', () => {
  const cwd = repo();
  const r = runIn(cwd, ROUTER, ['setup', '--code', 'github:someone/else', '--tracker', 'github:someone/else']);
  assert.equal(r.status, 1);
  assert.equal(r.out.code, 'BAD_SETUP');
  assert.match(r.out.fix, /github:octo\/repo/);
  assert.equal(fs.existsSync(path.join(cwd, '.cairn')), false);
});

test('with Jira as the tracker, get-item on a key adds the changes the code host finds', () => {
  const cwd = repo({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN' });
  const github = fake('github', ['tracker', 'code']);
  const jira = { name: 'jira', roles: ['tracker'], commands: { 'get-item': () => ({ ok: true, item: { id: 'KAN-1', kind: 'feature' }, changes: [] }) } };
  github.commands = { 'find-changes': (args) => ({ ok: true, changes: [{ id: '31', url: 'u', state: 'open', args }] }) };
  const r = dispatch('get-item', ['--id', 'KAN-1'], { cwd, load: (n) => (n === 'jira' ? jira : github) });
  assert.deepEqual(r.changes, [{ id: '31', url: 'u', state: 'open', args: ['--for', 'KAN-1'] }]);
});

test('with Jira as the tracker, a push links the branch, and save-change links the pull request', () => {
  const cwd = repo({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN' });
  const links = [];
  const jira = { name: 'jira', roles: ['tracker'], commands: {
    'get-item': () => ({ ok: true, item: { id: 'KAN-1', kind: 'feature' }, children: [{ id: 'KAN-2', state: 'open' }, { id: 'KAN-3', state: 'closed' }], changes: [] }),
    'link-change': (args) => { links.push(args); return args.includes('pr') ? { ok: false, code: 'PROVIDER_ERROR', message: 'Jira said no.' } : { ok: true, linked: true }; },
  } };
  const github = { name: 'github', roles: ['tracker', 'code'], commands: {
    'push-change': () => ({ ok: true, branch: 'feature-KAN-1/x', url: 'https://github.com/octo/repo/tree/feature-KAN-1/x', pushed: true }),
    'save-change': (args) => ({ ok: true, change: { id: '31', url: 'https://github.com/octo/repo/pull/31' }, created: true, closes: [], args }),
  } };
  const opts = { cwd, load: (n) => (n === 'jira' ? jira : github) };
  assert.deepEqual(dispatch('push-change', [], opts).link, { linked: true });
  const saved = dispatch('save-change', ['--for', 'KAN-1', '--file', '-'], opts);
  assert.equal(saved.ok, true, 'a failed link never fails the change');
  assert.deepEqual(saved.link, { linked: false, message: 'Jira said no.' });
  assert.deepEqual(saved.args, ['--for', 'KAN-1', '--file', '-', '--closes', 'KAN-1,KAN-2'], 'the item and its open children');
  assert.deepEqual(links, [
    ['--id', 'KAN-1', '--url', 'https://github.com/octo/repo/tree/feature-KAN-1/x', '--kind', 'branch', '--title', 'feature-KAN-1/x'],
    ['--id', 'KAN-1', '--url', 'https://github.com/octo/repo/pull/31', '--kind', 'pr', '--title', 'Pull request #31'],
  ]);
});

test('with Jira as the tracker, merge-change moves the closed Jira items to done, and never fails the merge', () => {
  const cwd = repo({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN' });
  const asked = [];
  const jira = { name: 'jira', roles: ['tracker'], commands: {
    'close-items': (args) => { asked.push(args); return { ok: true, closed: ['KAN-1'], already: ['KAN-2'], failed: [{ id: 'KAN-3', message: 'No done transition.' }] }; },
  } };
  const github = { name: 'github', roles: ['tracker', 'code'], commands: {
    'merge-change': () => ({ ok: true, change: { id: '31' }, merged: true }),
    'get-change': () => ({ ok: true, change: { id: '31', closes: ['KAN-1', 'KAN-2', 'KAN-3'] } }),
  } };
  const r = dispatch('merge-change', ['--id', '31', '--approved'], { cwd, load: (n) => (n === 'jira' ? jira : github) });
  assert.equal(r.ok, true);
  assert.deepEqual(r.closed, ['KAN-1', 'KAN-2']);
  assert.deepEqual(r.notClosed, [{ id: 'KAN-3', message: 'No done transition.' }]);
  assert.deepEqual(asked, [['--ids', 'KAN-1,KAN-2,KAN-3']]);

  jira.commands['close-items'] = () => ({ ok: false, code: 'NOT_LOGGED_IN', message: 'twg is not logged in.' });
  const down = dispatch('merge-change', ['--id', '31', '--approved'], { cwd, load: (n) => (n === 'jira' ? jira : github) });
  assert.equal(down.ok, true, 'the merge stands');
  assert.equal(down.notClosed.length, 3);
});

test('with Jira as the tracker, list-changes adds the Jira items the merged changes closed, each read once', () => {
  const cwd = repo({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN' });
  const read = [];
  const jira = { name: 'jira', roles: ['tracker'], commands: {
    'get-item': ([, id]) => { read.push(id); return { ok: true, item: { id, url: `https://octo.atlassian.net/browse/${id}`, title: `Item ${id}`, kind: id === 'KAN-1' ? 'feature' : 'task', state: 'closed', body: 'x', images: [], parent: id === 'KAN-1' ? 'KAN-9' : 'KAN-1' }, children: [], comments: [] }; },
  } };
  const github = { name: 'github', roles: ['tracker', 'code'], commands: {
    'list-changes': () => ({ ok: true, changes: [{ id: '31', closes: ['KAN-2', 'KAN-1'] }, { id: '32', closes: ['KAN-3', 'KAN-1', '7'] }], items: [{ id: '7', kind: 'bug' }] }),
  } };
  const r = dispatch('list-changes', [], { cwd, load: (n) => (n === 'jira' ? jira : github) });
  assert.deepEqual(read, ['KAN-2', 'KAN-1', 'KAN-3']);
  assert.deepEqual(r.items.map((i) => i.id), ['7', 'KAN-2', 'KAN-1', 'KAN-3']);
  assert.deepEqual(r.items[2], { id: 'KAN-1', url: 'https://octo.atlassian.net/browse/KAN-1', title: 'Item KAN-1', kind: 'feature', state: 'closed', parent: 'KAN-9' });
});

test('with Jira as the tracker, publish-release checks the fix version, publishes, then records it', () => {
  const cwd = repo({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN' });
  const notesFile = path.join(cwd, '..', `notes-${process.pid}.md`);
  fs.writeFileSync(notesFile, 'The notes.\n');
  const calls = [];
  const jira = { name: 'jira', roles: ['tracker'], commands: {
    'record-release': (args) => {
      calls.push(['record', ...args.filter((x) => !x.startsWith('/'))]);
      if (args.includes('--check')) return { ok: true, recorded: false, exists: false };
      calls.push(['notes', fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8')]);
      return { ok: true, recorded: true, version: { id: '10000', name: 'v1.0.0', created: true }, set: ['KAN-1'], failed: [{ id: 'KAN-2', message: 'No fix versions.' }] };
    },
  } };
  const github = { name: 'github', roles: ['tracker', 'code'], commands: {
    'list-changes': () => ({ ok: true, changes: [{ id: '31', closes: ['KAN-1', 'KAN-2'] }, { id: '32', closes: ['KAN-1', '7'] }], items: [] }),
    'publish-release': (args) => { calls.push(['publish', fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8')]); return { ok: true, release: { tag: 'v1.0.0' } }; },
  } };
  const load = (n) => (n === 'jira' ? jira : github);
  const args = ['--tag', 'v1.0.0', '--target', 'a'.repeat(40), '--file', notesFile, '--approved'];
  const r = dispatch('publish-release', args, { cwd, load });
  assert.equal(r.ok, true);
  assert.deepEqual(calls, [
    ['record', '--tag', 'v1.0.0', '--check'],
    ['publish', 'The notes.\n'],
    ['record', '--tag', 'v1.0.0', '--file', '--ids', 'KAN-1,KAN-2'],
    ['notes', 'The notes.\n'],
  ]);
  assert.deepEqual(r.trackerRelease, { recorded: true, version: { id: '10000', name: 'v1.0.0', created: true }, set: ['KAN-1'], failed: [{ id: 'KAN-2', message: 'No fix versions.' }] });

  // A released fix version stops the release before anything is published.
  calls.length = 0;
  jira.commands['record-release'] = () => ({ ok: false, code: 'TAG_EXISTS', message: 'Released already.' });
  assert.equal(dispatch('publish-release', args, { cwd, load }).code, 'TAG_EXISTS');
  assert.deepEqual(calls, []);

  // A failure to record is reported, and the published release stands.
  let checked = false;
  jira.commands['record-release'] = (a) => (a.includes('--check') ? (checked = true, { ok: true, exists: false }) : { ok: false, code: 'PROVIDER_ERROR', message: 'Jira is down.' });
  const down = dispatch('publish-release', args, { cwd, load });
  assert.equal(checked, true);
  assert.deepEqual([down.ok, down.trackerRelease], [true, { recorded: false, message: 'Jira is down.' }]);
  fs.rmSync(notesFile);
});

test('get-image asks the tracker first, then the code host', () => {
  const cwd = repo({ code: 'github:octo/repo', tracker: 'jira:octo.atlassian.net/KAN' });
  const asked = [];
  const jira = { name: 'jira', roles: ['tracker'], commands: {
    'get-image': ([, url]) => { asked.push(['jira', url]); return url.includes('/attachment/content/') ? { ok: true, path: '/tmp/a.png' } : { ok: false, code: 'NOT_THIS_PROVIDER' }; },
  } };
  const github = { name: 'github', roles: ['tracker', 'code'], commands: {
    'get-image': ([, url]) => { asked.push(['github', url]); return { ok: true, path: '/tmp/b.png' }; },
  } };
  const load = (n) => (n === 'jira' ? jira : github);
  const jiraUrl = 'https://api.atlassian.com/ex/jira/c/rest/api/3/attachment/content/1';
  assert.equal(dispatch('get-image', ['--url', jiraUrl, '--out', '/tmp'], { cwd, load }).path, '/tmp/a.png');
  assert.equal(dispatch('get-image', ['--url', 'https://github.com/user-attachments/assets/x', '--out', '/tmp'], { cwd, load }).path, '/tmp/b.png');
  assert.deepEqual(asked.map((x) => x[0]), ['jira', 'jira', 'github']);
});
