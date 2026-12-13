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
    return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr };
  };
  return {
    run: (...args) => runFile(JIRA, ...args),
    router: (...args) => runFile(ROUTER, ...args),
    calls: () => JSON.parse(fs.readFileSync(stateFile, 'utf8')).calls,
    stateFile,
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
  assert.deepEqual(out.allowed, ['comment', 'create-item', 'label', 'link-child', 'close-item', 'record-release']);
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

// --- Work items ---

const ADF_SAMPLE = require('./fake-twg/adf-sample.json');

test('adfToMarkdown writes Jira\'s real document format back as the Markdown that was saved', () => {
  const { adfToMarkdown } = require(JIRA);
  assert.equal(adfToMarkdown(ADF_SAMPLE.description), '## What success looks like\n\nA developer can test the **spike** with `inline code`.\n\n- bullet one\n- bullet two\n\n## Acceptance Criteria\n\n1. First criterion\n2. Second criterion');
  assert.match(adfToMarkdown(ADF_SAMPLE.comment), /^## Build order\n\n1\. KAN-1\n2\. KAN-2$/m);
  assert.equal(adfToMarkdown(null), '');
});

// A planned epic, a feature, and two tasks listed out of creation order.
const PLAN = {
  types: TEAM_TYPES,
  items: [
    { key: 'KAN-1', type: 'Epic', summary: 'Shoppers can pay at the till', description: '## Acceptance Criteria\n\n1. KAN-2' },
    { key: 'KAN-2', type: 'Feature', summary: 'A shopper can pay by card', parent: 'KAN-1', description: '## Acceptance Criteria\n\n1. KAN-4\n2. KAN-3',
      comments: [{ id: '100', body: 'A teammate asks a question.' }, { id: '101', body: '**Decision:** Cards only.' }],
      properties: { 'cairn.comments': { 101: { key: null, hash: 'h' } } } },
    { key: 'KAN-3', type: 'Subtask', summary: 'Add the card reader', parent: 'KAN-2', done: true },
    { key: 'KAN-4', type: 'Subtask', summary: 'Add the payment screen', parent: 'KAN-2' },
    { key: 'KAN-5', type: 'Task', summary: 'Card reader beeps twice', labels: ['bug'] },
  ],
};

test('get-item reads a work item, its Cairn comments, and its children in the planned order', () => {
  const { out } = jiraClone({ state: PLAN }).run('get-item', '--id', 'KAN-2');
  assert.equal(out.ok, true);
  assert.deepEqual(out.item, { id: 'KAN-2', url: `https://${SITE}/browse/KAN-2`, title: 'A shopper can pay by card', kind: 'feature', state: 'open', body: '## Acceptance Criteria\n\n1. KAN-4\n2. KAN-3', images: [], parent: 'KAN-1' });
  assert.deepEqual(out.children, [
    { id: 'KAN-4', title: 'Add the payment screen', kind: 'task', state: 'open' },
    { id: 'KAN-3', title: 'Add the card reader', kind: 'task', state: 'closed' },
  ]);
  assert.deepEqual(out.comments.map((c) => [c.id, c.cairn, c.body]), [
    ['100', false, 'A teammate asks a question.'],
    ['101', true, '**Decision:** Cards only.\n\n<!-- cairn -->'],
  ]);
  assert.equal(out.comments[0].url, `https://${SITE}/browse/KAN-2?focusedCommentId=100`);
  assert.deepEqual(out.changes, []);
});

test('get-item gives next.js the first open task of a feature, by the feature\'s list', () => {
  const c = jiraClone({ state: PLAN });
  const item = c.run('get-item', '--id', 'KAN-2').out;
  const r = spawnSync(process.execPath, [path.join(SKILL, 'next.js'), '-'], { input: JSON.stringify(item), encoding: 'utf8' });
  const step = JSON.parse(r.stdout);
  assert.equal(step.step, 'work-on-child');
  assert.equal(step.item.id, 'KAN-4');
  assert.match(step.reason, /^KAN-4 "Add the payment screen"/);
});

test('get-item is TARGET_UNAVAILABLE for a missing key, and refuses a number', () => {
  const c = jiraClone({ state: PLAN });
  assert.equal(c.run('get-item', '--id', 'KAN-99').out.code, 'TARGET_UNAVAILABLE');
  assert.equal(c.run('get-item', '--id', '12').status, 2);
});

test('list-items lists open items of a kind, and a bug by its label', () => {
  const c = jiraClone({ state: PLAN });
  assert.deepEqual(c.run('list-items', '--kind', 'task').out.items.map((i) => i.id), ['KAN-4']);
  const bugs = c.run('list-items', '--kind', 'bug').out;
  assert.equal(bugs.via, 'label');
  assert.deepEqual(bugs.items, [{ id: 'KAN-5', url: `https://${SITE}/browse/KAN-5`, title: 'Card reader beeps twice' }]);
});

test('find-item finds a key, a browse link, and a description', () => {
  const c = jiraClone({ state: PLAN });
  const byKey = c.run('find-item', '--query', 'kan-2').out;
  assert.equal(byKey.exact, true);
  assert.equal(byKey.matches[0].id, 'KAN-2');
  assert.equal(c.run('find-item', '--query', `https://${SITE}/browse/KAN-4`).out.matches[0].id, 'KAN-4');
  const byText = c.run('find-item', '--query', 'the payment screen').out;
  assert.deepEqual([byText.exact, byText.matches[0].id], [true, 'KAN-4']);
});

test('find-item refuses a link to another site, and a key in another project', () => {
  const c = jiraClone({ state: PLAN });
  assert.equal(c.run('find-item', '--query', 'https://other.atlassian.net/browse/KAN-2').out.code, 'NOT_THIS_PROVIDER');
  assert.equal(c.run('find-item', '--query', 'ABC-2').out.code, 'NOT_THIS_PROVIDER');
});

// Write a draft into the clone's temp folder and return its path.
function draftFile(text) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-draft-')), 'draft.md');
  fs.writeFileSync(f, text);
  return f;
}
const writes = (c) => c.calls().filter((a) => a[1] === 'workitem' && ['create', 'update'].includes(a[2]));

test('save-item creates a feature under its epic, and saving it again changes nothing', () => {
  const c = jiraClone({ state: PLAN });
  const draft = draftFile('# A shopper can get a receipt\n\n## What success looks like\n\nA **receipt** prints with `total`.\n\n1. KAN-9\n');
  const first = c.run('save-item', '--kind', 'feature', '--parent', 'KAN-1', '--file', draft).out;
  assert.deepEqual(first, { ok: true, provider: 'jira', kind: 'feature', via: 'type', created: true, changed: true, item: { id: 'KAN-6', url: `https://${SITE}/browse/KAN-6`, title: 'A shopper can get a receipt' }, parent: 'KAN-1', linked: true });
  const create = writes(c)[0];
  assert.deepEqual(create.slice(0, 13), ['jira', 'workitem', 'create', '--space', 'KAN', '--type', 'Feature', '--summary', 'A shopper can get a receipt', '--description', '## What success looks like\n\nA **receipt** prints with `total`.\n\n1. KAN-9', '--description-format', 'markdown']);
  const again = c.run('save-item', '--kind', 'feature', '--parent', 'KAN-1', '--file', draft).out;
  assert.deepEqual([again.created, again.changed, again.item.id, again.linked], [false, false, 'KAN-6', false]);
  assert.equal(writes(c).length, 1);
});

test('save-item updates the body of the item with the same title, and renames with --id', () => {
  const c = jiraClone({ state: PLAN });
  const updated = c.run('save-item', '--kind', 'feature', '--parent', 'KAN-1', '--file', draftFile('# A shopper can pay by card\n\nNew body.\n')).out;
  assert.deepEqual([updated.created, updated.changed, updated.item.id], [false, true, 'KAN-2']);
  assert.deepEqual(writes(c)[0], ['jira', 'workitem', 'update', '--id', 'KAN-2', '--description', 'New body.', '--description-format', 'markdown', '-o', 'json', '--output-summary', 'none', '--site', SITE]);
  const renamed = c.run('save-item', '--kind', 'feature', '--id', 'KAN-2', '--file', draftFile('# A shopper can pay by card or phone\n\nNew body.\n')).out;
  assert.equal(renamed.item.title, 'A shopper can pay by card or phone');
  assert.deepEqual(writes(c)[1].slice(3, 7), ['--id', 'KAN-2', '--summary', 'A shopper can pay by card or phone']);
});

test('save-item makes a task a subtask, and a bug a labeled Task when the project has no Bug type', () => {
  const c = jiraClone({ state: PLAN });
  const task = c.run('save-item', '--kind', 'task', '--parent', 'KAN-2', '--file', draftFile('# Add the refund button\n\nStep.\n')).out;
  assert.equal(task.created, true);
  assert.ok(writes(c)[0].includes('Subtask'));
  const bug = c.run('save-item', '--kind', 'bug', '--file', draftFile('# Receipt prints twice\n\nIt prints twice.\n')).out;
  assert.equal(bug.via, 'label');
  assert.deepEqual(writes(c)[1].slice(5, 7), ['--type', 'Task']);
  assert.ok(writes(c)[1].includes('--labels'));
});

test('save-item links an orphan with the same title under the parent', () => {
  const state = { ...PLAN, items: [...PLAN.items, { key: 'KAN-6', type: 'Feature', summary: 'A shopper can get a receipt', description: 'Body.' }] };
  const c = jiraClone({ state });
  const r = c.run('save-item', '--kind', 'feature', '--parent', 'KAN-1', '--file', draftFile('# A shopper can get a receipt\n\nBody.\n')).out;
  assert.deepEqual([r.created, r.linked, r.item.id], [false, true, 'KAN-6']);
  assert.deepEqual(writes(c)[0].slice(3, 7), ['--id', 'KAN-6', '--parent', 'KAN-1']);
});

test('save-item refuses a missing parent, and --id on another kind', () => {
  const c = jiraClone({ state: PLAN });
  const draft = draftFile('# A title\n\nBody.\n');
  assert.equal(c.run('save-item', '--kind', 'feature', '--parent', 'KAN-99', '--file', draft).out.code, 'TARGET_UNAVAILABLE');
  assert.equal(c.run('save-item', '--kind', 'epic', '--id', 'KAN-2', '--file', draft).out.code, 'TARGET_UNAVAILABLE');
  assert.equal(writes(c).length, 0);
});

test('order-children keeps the order in the list, and makes no Jira call', () => {
  const c = jiraClone({ state: PLAN });
  const { out } = c.run('order-children', '--parent', 'KAN-2', '--ids', 'KAN-4,KAN-3');
  assert.deepEqual(out, { ok: true, provider: 'jira', parent: 'KAN-2', order: ['KAN-4', 'KAN-3'], moved: 0, via: 'list' });
  assert.deepEqual(c.calls(), []);
});

const commentsOn = (c, key) => JSON.parse(fs.readFileSync(c.stateFile, 'utf8')).items.find((i) => i.key === key);

test('comment posts the visible text, and keeps the marker and hidden lines in the property', () => {
  const c = jiraClone({ state: PLAN });
  const text = '**Decision:** Pay by card.\n\n## Build order\n\n1. KAN-2\n\n<!-- cairn covers=KAN-2:abc123 -->';
  const r = c.run('comment', '--on', 'KAN-1', '--key', 'architecture', '--file', draftFile(text)).out;
  assert.deepEqual(r, { ok: true, provider: 'jira', comment: { id: '10001', url: `https://${SITE}/browse/KAN-1?focusedCommentId=10001` }, created: true, changed: true, replaces: null });
  const item = commentsOn(c, 'KAN-1');
  assert.equal(item.comments[0].body, '**Decision:** Pay by card.\n\n## Build order\n\n1. KAN-2');
  const mark = item.properties['cairn.comments']['10001'];
  assert.deepEqual([mark.key, mark.hidden], ['architecture', ['<!-- cairn covers=KAN-2:abc123 -->']]);

  // get-item gives the comment back as Cairn wrote it, so architecture.js reads it.
  const read = c.run('get-item', '--id', 'KAN-1').out;
  const st = require(path.join(SKILL, 'architecture.js')).status({ comments: read.comments, children: [] });
  assert.equal(st.comment.body, '**Decision:** Pay by card.\n\n## Build order\n\n1. KAN-2\n\n<!-- cairn covers=KAN-2:abc123 -->\n\n<!-- cairn key=architecture -->');
});

test('comment with a key posts nothing for the same text, and links the last version for new text', () => {
  const c = jiraClone({ state: PLAN });
  const first = c.run('comment', '--on', 'KAN-1', '--key', 'readiness', '--file', draftFile('**Ready to merge.**')).out;
  const same = c.run('comment', '--on', 'KAN-1', '--key', 'readiness', '--file', draftFile('**Ready to merge.**\n')).out;
  assert.deepEqual([same.created, same.changed, same.comment.id], [false, false, first.comment.id]);
  const next = c.run('comment', '--on', 'KAN-1', '--key', 'readiness', '--file', draftFile('**Not ready to merge:** 1 thing remains.')).out;
  assert.deepEqual([next.created, next.replaces.id], [true, first.comment.id]);
  const bodies = commentsOn(c, 'KAN-1').comments.map((x) => x.body);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1], `**Not ready to merge:** 1 thing remains.\n\nReplaces an [earlier version](https://${SITE}/browse/KAN-1?focusedCommentId=${first.comment.id}).`);
});

test('comment without a key always posts, and refuses a missing item', () => {
  const c = jiraClone({ state: PLAN });
  c.run('comment', '--on', 'KAN-2', '--file', draftFile('**Question:** Cards only?'));
  c.run('comment', '--on', 'KAN-2', '--file', draftFile('**Question:** Cards only?'));
  assert.equal(commentsOn(c, 'KAN-2').comments.length, 4);
  assert.equal(c.run('comment', '--on', 'KAN-99', '--file', draftFile('Hi.')).out.code, 'TARGET_UNAVAILABLE');
});

test('the router sends a comment on a Jira key to Jira', () => {
  const c = jiraClone({ state: PLAN });
  const { out } = c.router('comment', '--on', 'KAN-2', '--file', draftFile('**Decision:** Cards only.'));
  assert.equal(out.provider, 'jira');
});

test('queries read every page of results', () => {
  const many = Array.from({ length: 7 }, (_, n) => ({ key: `KAN-${n + 10}`, type: 'Feature', summary: `A shopper can do thing ${n}` }));
  const c = jiraClone({ state: { ...PLAN, pageSize: 3, items: [...PLAN.items, ...many] } });
  const { out } = c.run('list-items', '--kind', 'feature');
  assert.equal(out.items.length, 8);
  const pages = c.calls().filter((a) => a[2] === 'query');
  assert.equal(pages.length, 3);
  assert.ok(pages[2].includes('--after'));
});

test('a query that passes the page limit fails instead of reading without end', () => {
  const many = Array.from({ length: 20 }, (_, n) => ({ key: `KAN-${n + 10}`, type: 'Feature', summary: `Thing ${n}` }));
  const c = jiraClone({ state: { ...PLAN, pageSize: 1, items: [...PLAN.items, ...many] } });
  const { out } = c.run('list-items', '--kind', 'feature');
  assert.equal(out.code, 'PROVIDER_ERROR');
  assert.match(out.message, /more than 2000 work items/);
});

test('link-change shows a branch or a pull request on the work item, once', () => {
  const c = jiraClone({ state: PLAN });
  const url = 'https://github.com/octo/repo/pull/31';
  assert.deepEqual(c.run('link-change', '--id', 'KAN-2', '--url', url, '--kind', 'pr', '--title', 'Pull request #31').out, { ok: true, provider: 'jira', linked: true });
  c.run('link-change', '--id', 'KAN-2', '--url', url, '--kind', 'pr', '--title', 'Pull request #31');
  assert.deepEqual(commentsOn(c, 'KAN-2').links, [{ kind: 'pr', target: url, title: 'Pull request #31' }]);
  assert.equal(c.run('link-change', '--id', 'KAN-99', '--url', url, '--kind', 'pr', '--title', 'x').out.code, 'TARGET_UNAVAILABLE');
});

test('get-item writes comment times in UTC, as the contract does', () => {
  const state = { ...PLAN, items: PLAN.items.map((i) => (i.key === 'KAN-2' ? { ...i, comments: [{ id: '100', body: 'Hi.', created: '2026-12-12T13:41:34.261-0800' }] } : i)) };
  const { out } = jiraClone({ state }).run('get-item', '--id', 'KAN-2');
  assert.equal(out.comments[0].at, '2026-12-12T21:41:34.261Z');
});

test('close-items moves open items to done, skips done ones, and reports the rest', () => {
  const state = { ...PLAN, items: [...PLAN.items, { key: 'KAN-6', type: 'Subtask', summary: 'Stuck', parent: 'KAN-2', noDone: true }] };
  const c = jiraClone({ state });
  const { out } = c.run('close-items', '--ids', 'KAN-2,KAN-3,KAN-4,KAN-6,KAN-99');
  assert.deepEqual(out.closed, ['KAN-2', 'KAN-4']);
  assert.deepEqual(out.already, ['KAN-3']);
  assert.deepEqual(out.failed.map((f) => f.id), ['KAN-6', 'KAN-99']);
  assert.match(out.failed[0].message, /no transition to a done status/);
  assert.deepEqual(c.run('close-items', '--ids', 'KAN-2').out.already, ['KAN-2'], 'a second run moves nothing twice');
});

test('record-release creates the fix version, sets it on each item, and releases it', () => {
  const c = jiraClone({ state: { ...PLAN } });
  assert.deepEqual(c.run('record-release', '--tag', 'v1.0.0', '--check').out, { ok: true, provider: 'jira', recorded: false, exists: false });
  const { out } = c.run('record-release', '--tag', 'v1.0.0', '--file', draftFile('Notes.\n'), '--ids', 'KAN-2,KAN-3');
  assert.deepEqual([out.recorded, out.version.name, out.version.created, out.set, out.failed], [true, 'v1.0.0', true, ['KAN-2', 'KAN-3'], []]);
  const state = JSON.parse(fs.readFileSync(c.stateFile, 'utf8'));
  const d = new Date();
  const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  assert.deepEqual(state.versions.map((v) => [v.name, v.description, v.released, v.releaseDate]), [['v1.0.0', 'Notes.', true, local]]);
  assert.deepEqual(state.items.find((i) => i.key === 'KAN-2').fixVersions, ['v1.0.0']);

  const again = c.run('record-release', '--tag', 'v1.0.0', '--check').out;
  assert.equal(again.code, 'TAG_EXISTS');
});

test('record-release reuses an unreleased version, and reports items that offer no fix versions', () => {
  const state = { ...PLAN, versions: [{ id: '10000', name: 'v1.0.0', description: 'Old.', released: false }] };
  const c = jiraClone({ state });
  assert.equal(c.run('record-release', '--tag', 'v1.0.0', '--check').out.exists, true);
  const reused = c.run('record-release', '--tag', 'v1.0.0', '--file', draftFile('Notes.\n'), '--ids', 'KAN-2').out;
  assert.deepEqual([reused.version.id, reused.version.created, reused.set], ['10000', false, ['KAN-2']]);

  const none = jiraClone({ state: { ...PLAN, noFixVersions: true } });
  const out = none.run('record-release', '--tag', 'v2.0.0', '--file', draftFile('Notes.\n'), '--ids', 'KAN-2').out;
  assert.equal(out.ok, true, 'the version is still recorded');
  assert.deepEqual(out.failed.map((f) => f.id), ['KAN-2']);
  assert.match(out.failed[0].message, /Turn on Releases in KAN's features/);
});

test('get-item lists the image attachments, and each comment lists the images it shows', () => {
  const state = { ...PLAN, items: PLAN.items.map((i) => (i.key === 'KAN-2' ? {
    ...i,
    attachments: [
      { id: '10003', filename: 'screen.png', mimeType: 'image/png' },
      { id: '10004', filename: 'old.jpg', mimeType: 'image/jpeg' },
      { id: '10005', filename: 'notes.pdf', mimeType: 'application/pdf' },
    ],
    comments: [{ id: '102', body: 'The button is cut off.\n\n![screen.png](attachment)', created: '2026-12-12T13:41:34.261-0800' }],
  } : i)) };
  const { out } = jiraClone({ state }).run('get-item', '--id', 'KAN-2');
  const url = (id) => `https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/attachment/content/${id}`;
  assert.deepEqual(out.item.images, [{ url: url('10003'), alt: 'screen.png' }, { url: url('10004'), alt: 'old.jpg' }], 'images only, not the PDF');
  assert.deepEqual(out.comments[0].images, [{ url: url('10003'), alt: 'screen.png' }]);
  assert.equal(out.comments[0].body, 'The button is cut off.\n\n![screen.png](attachment)');
});

test('get-image downloads a Jira image outside the clone, and refuses others', () => {
  const state = { ...PLAN, items: PLAN.items.map((i) => (i.key === 'KAN-2' ? { ...i, attachments: [
    { id: '10003', filename: 'my screen.png', mimeType: 'image/png', bytes: 'the image' },
    { id: '10005', filename: 'notes.pdf', mimeType: 'application/pdf' },
  ] } : i)) };
  const c = jiraClone({ state });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-img-'));
  const url = (id) => `https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/attachment/content/${id}`;
  const got = c.run('get-image', '--url', url('10003'), '--out', out).out;
  assert.deepEqual([got.ok, path.basename(got.path), got.type, got.bytes], [true, '10003-my-screen.png', 'image/png', 9]);
  assert.equal(fs.readFileSync(got.path, 'utf8'), 'the image');
  assert.deepEqual(fs.readdirSync(out), ['10003-my-screen.png'], 'no temporary file is left');

  assert.equal(c.run('get-image', '--url', url('10005'), '--out', out).out.code, 'PROVIDER_ERROR');
  assert.equal(c.run('get-image', '--url', 'https://github.com/user-attachments/assets/x', '--out', out).out.code, 'NOT_THIS_PROVIDER');
  assert.equal(c.run('get-image', '--url', url('10003'), '--out', 'inside').out.code, 'INSIDE_REPO');
});
