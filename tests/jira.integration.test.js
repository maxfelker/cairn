'use strict';

// Integration test: the planning workflows through the router, against a
// real Jira project. It runs only when CAIRN_JIRA_TEST names a project the
// developer can write to, such as
//
//   CAIRN_JIRA_TEST=example.atlassian.net/KAN node --test tests/jira.integration.test.js
//
// It needs twg, logged in to that site, and gh, logged in to GitHub. It
// reads the pull requests of the repository it runs in, and writes nothing
// there. In Jira it creates an epic, a feature, and two tasks, each titled
// with this run's id, links a change on the feature, moves the feature and
// its tasks to done, posts the feature summary on the epic, records a
// release as a fix version, attaches an image and downloads it, and deletes
// the fix version and the work items at the end.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const SOURCE = process.env.CAIRN_JIRA_TEST;
const SKILL = path.join(__dirname, '..', 'skills', 'cairn');
const skip = SOURCE ? false : 'set CAIRN_JIRA_TEST=SITE/PROJECT to run against Jira';

test('a developer can plan a Jira epic down to its tasks', { skip, timeout: 300000 }, (t) => {
  const [site] = SOURCE.split('/');
  const run = `run-${Date.now().toString(36)}`;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-jira-it-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd });
  // The code host is the repository this test runs in, because get-item
  // asks it for the item's pull requests. Nothing is written to it.
  const origin = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: __dirname, encoding: 'utf8' }).trim();
  const repo = /github\.com[:/](.+?)(?:\.git)?$/.exec(origin)[1];
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd });
  fs.writeFileSync(path.join(cwd, '.cairn'), JSON.stringify({ code: `github:${repo}`, tracker: `jira:${SOURCE}` }));

  const node = (file, args, input) => {
    const r = spawnSync(process.execPath, [file, ...args], { cwd, input, encoding: 'utf8' });
    return JSON.parse(r.stdout);
  };
  const cairn = (...args) => node(path.join(SKILL, 'cairn.js'), args);
  const draft = (text) => {
    const f = path.join(cwd, `${Math.random().toString(36).slice(2)}.md`);
    fs.writeFileSync(f, text);
    return f;
  };
  const created = [];
  const versions = [];
  t.after(() => {
    for (const id of versions) {
      spawnSync('twg', ['jira', 'space', 'version', 'delete', '--id', id, '-o', 'json', '--output-summary', 'none', '--site', site], { env: { ...process.env, TWG_AGENT_DEFAULTS: '1' } });
    }
    for (const key of created.reverse()) {
      spawnSync('twg', ['jira', 'workitem', 'delete', key, '-o', 'json', '--output-summary', 'none', '--site', site], { env: { ...process.env, TWG_AGENT_DEFAULTS: '1' } });
    }
  });
  const save = (...args) => {
    const r = cairn('save-item', ...args);
    assert.equal(r.ok, true, JSON.stringify(r));
    if (r.created) created.push(r.item.id);
    return r;
  };

  assert.equal(cairn('check').ok, true);

  // Plan an idea: the epic. Saving it again finds the same item.
  const epicText = `# Testers can see a Cairn plan in Jira ${run}\n\n## Understanding the problem\n\nA tester cannot see the plan.\n\n## What success looks like\n\nThe plan shows in Jira.\n\n## Persona\n\nA tester checks Cairn.\n\n- Check plans\n\n## Acceptance Criteria\n\n1. A tester can see the epic\n\n## Out of scope\n\nNothing.\n`;
  assert.equal(node(path.join(SKILL, 'structure.js'), ['epic', '-'], epicText).ok, true);
  const epic = save('--kind', 'epic', '--file', draft(epicText));
  assert.equal(save('--kind', 'epic', '--file', draft(epicText)).item.id, epic.item.id);

  // Break the epic into features, and record the architecture.
  const feature = save('--kind', 'feature', '--parent', epic.item.id, '--file', draft(`# A tester can see a feature ${run}\n\n## What success looks like\n\nThe feature shows under the epic.\n\n## Acceptance Criteria\n\n1. A step\n`));
  const again = save('--kind', 'feature', '--parent', epic.item.id, '--file', draft(`# A tester can see a feature ${run}\n\n## What success looks like\n\nThe feature shows under the epic.\n\n## Acceptance Criteria\n\n1. A step\n`));
  assert.deepEqual([again.created, again.changed, again.item.id], [false, false, feature.item.id]);

  const status = node(path.join(SKILL, 'architecture.js'), ['status', '-'], JSON.stringify(cairn('get-item', '--id', epic.item.id)));
  assert.equal(status.status, 'missing');
  const arch = `The tester builds one feature.\n\n## Shared foundation\n\nNone.\n\n## Decisions\n\nNone.\n\n## Interfaces\n\nNone.\n\n## Build order\n\n1. ${feature.item.id}\n\n## Trade-offs\n\nNone.\n\n## Open questions\n\nNone.\n\n${status.covers}\n`;
  const posted = cairn('comment', '--on', epic.item.id, '--key', 'architecture', '--file', draft(arch));
  assert.equal(posted.created, true, JSON.stringify(posted));
  assert.equal(cairn('comment', '--on', epic.item.id, '--key', 'architecture', '--file', draft(arch)).created, false);
  const current = node(path.join(SKILL, 'architecture.js'), ['status', '-'], JSON.stringify(cairn('get-item', '--id', epic.item.id)));
  assert.equal(current.status, 'current', current.reason);

  // Break the feature into tasks, as subtasks, in the planned order.
  const second = save('--kind', 'task', '--parent', feature.item.id, '--file', draft(`# Add the second step ${run}\n\nThe second step.\n`));
  const first = save('--kind', 'task', '--parent', feature.item.id, '--file', draft(`# Add the first step ${run}\n\nThe first step.\n`));
  assert.equal(cairn('order-children', '--parent', feature.item.id, '--ids', `${first.item.id},${second.item.id}`).ok, true);
  save('--kind', 'feature', '--parent', epic.item.id, '--file', draft(`# A tester can see a feature ${run}\n\n## What success looks like\n\nThe feature shows under the epic.\n\n## Acceptance Criteria\n\n1. ${first.item.id}\n2. ${second.item.id}\n`));

  const read = cairn('get-item', '--id', feature.item.id);
  assert.equal(read.item.parent, epic.item.id);
  assert.deepEqual(read.children.map((c) => [c.id, c.kind]), [[first.item.id, 'task'], [second.item.id, 'task']]);
  const step = node(path.join(SKILL, 'next.js'), ['-'], JSON.stringify(read));
  assert.deepEqual([step.step, step.item.id], ['work-on-child', first.item.id]);
  assert.equal(cairn('find-item', '--query', `the first step ${run}`).matches[0].id, first.item.id);

  // Link a change on the item. Linking the same URL again makes no second link.
  const url = 'https://github.com/octo/repo/pull/1';
  for (let i = 0; i < 2; i += 1) {
    const linked = node(path.join(SKILL, 'providers', 'jira.js'), ['link-change', '--id', feature.item.id, '--url', url, '--kind', 'pr', '--title', 'Pull request #1']);
    assert.equal(linked.ok, true, JSON.stringify(linked));
  }
  const links = spawnSync('twg', ['jira', 'workitem', 'get', feature.item.id, '--remote-links', '-o', 'json', '--output-summary', 'none', '--site', site], { env: { ...process.env, TWG_AGENT_DEFAULTS: '1' }, encoding: 'utf8' });
  const data = JSON.parse(links.stdout).data;
  const remote = ((Array.isArray(data) ? data[0] : data).remoteLinks || []).filter((l) => l.object && l.object.url === url);
  assert.equal(remote.length, 1);

  // Finish the feature: its items move to done, and the summary is on the epic.
  const moved = cairn('close-items', '--ids', `${feature.item.id},${first.item.id},${second.item.id}`);
  assert.deepEqual([...moved.closed].sort(), [feature.item.id, first.item.id, second.item.id].sort(), JSON.stringify(moved));
  assert.deepEqual(cairn('close-items', '--ids', first.item.id).already, [first.item.id]);
  assert.equal(cairn('get-item', '--id', feature.item.id).item.state, 'closed');
  const summary = `**Feature completed: A tester can see a feature ${run}** ${feature.item.id}\n\nThe tester can see the feature.\n\n**Work items:** ${feature.item.id}, ${first.item.id}, ${second.item.id}\n**PRs:** [#1](https://github.com/octo/repo/pull/1)`;
  const posted2 = cairn('comment', '--on', epic.item.id, '--key', `feature-complete-${feature.item.id}`, '--file', draft(summary));
  assert.equal(posted2.created, true, JSON.stringify(posted2));
  const last = cairn('get-item', '--id', epic.item.id).comments.pop();
  assert.match(last.body, /\*\*PRs:\*\* \[#1\]\(https:\/\/github\.com\/octo\/repo\/pull\/1\)/);

  // Record a release as a released fix version. A project without Releases
  // turned on offers no fix versions, and then each item says so.
  const tag = `v0.0.0-cairn-${run}`;
  assert.equal(cairn('record-release', '--tag', tag, '--check').exists, false);
  const rec = cairn('record-release', '--tag', tag, '--file', draft('The notes.'), '--ids', `${feature.item.id},${first.item.id}`);
  assert.equal(rec.ok, true, JSON.stringify(rec));
  versions.push(rec.version.id);
  assert.equal(rec.version.created, true);
  // A project without Releases turned on offers no fix versions: then each
  // item says so. Set CAIRN_JIRA_RELEASES=1 when the project has them on.
  if (process.env.CAIRN_JIRA_RELEASES === '1') assert.deepEqual([rec.set, rec.failed], [[feature.item.id, first.item.id], []], JSON.stringify(rec));
  assert.equal(rec.set.length + rec.failed.length, 2);
  for (const f of rec.failed) assert.match(f.message, /Turn on Releases/);
  for (const id of rec.set) {
    const got = spawnSync('twg', ['jira', 'workitem', 'get', id, '--fields', 'fixVersions', '-o', 'json', '--output-summary', 'none', '--site', site], { env: { ...process.env, TWG_AGENT_DEFAULTS: '1' }, encoding: 'utf8' });
    const item = [].concat(JSON.parse(got.stdout).data)[0];
    assert.deepEqual((item.fixVersions || []).map((v) => v.name), [tag]);
  }
  assert.equal(cairn('record-release', '--tag', tag, '--check').code, 'TAG_EXISTS');

  // An image attached to an item is listed, and downloads with the same bytes.
  const png = path.join(os.tmpdir(), `cairn-${run}.png`);
  fs.writeFileSync(png, Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082', 'hex'));
  const up = spawnSync('twg', ['jira', 'workitem', 'attachment', 'upload', '--issue-id', feature.item.id, '--file', png, '-o', 'json', '--output-summary', 'none', '--site', site], { env: { ...process.env, TWG_AGENT_DEFAULTS: '1' }, encoding: 'utf8' });
  assert.equal(up.status, 0, up.stdout || up.stderr);
  const shown = cairn('get-item', '--id', feature.item.id).item.images;
  assert.deepEqual(shown.map((i) => i.alt), [path.basename(png)]);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-img-'));
  const got = cairn('get-image', '--url', shown[0].url, '--out', out);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(fs.readFileSync(got.path), fs.readFileSync(png));
  assert.equal(cairn('get-image', '--url', shown[0].url, '--out', 'inside').code, 'INSIDE_REPO');
  fs.rmSync(out, { recursive: true, force: true });
  fs.rmSync(png, { force: true });
});
