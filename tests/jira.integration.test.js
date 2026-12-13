'use strict';

// Integration test: the planning workflows through the router, against a
// real Jira project. It runs only when CAIRN_JIRA_TEST names a project the
// developer can write to, such as
//
//   CAIRN_JIRA_TEST=example.atlassian.net/KAN node --test tests/jira.integration.test.js
//
// It needs twg, logged in to that site. It creates an epic, a feature, and a
// task, each titled with this run's id, and deletes them at the end.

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
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:octo/repo.git'], { cwd });
  fs.writeFileSync(path.join(cwd, '.cairn'), JSON.stringify({ code: 'github:octo/repo', tracker: `jira:${SOURCE}` }));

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
  t.after(() => {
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

  // The code source is a placeholder, so check only the tracker.
  assert.equal(node(path.join(SKILL, 'providers', 'jira.js'), ['check']).ok, true);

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
});
