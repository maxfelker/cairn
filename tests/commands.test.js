'use strict';

// Checks every command skill: each skill in skills/ except the main cairn
// skill. A command skill must start a workflow that exists in the main skill,
// so a renamed workflow fails here instead of breaking a command.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SKILLS = path.join(__dirname, '..', 'skills');
const MAIN = path.join(SKILLS, 'cairn', 'SKILL.md');

// The "### <name>" headings of the main skill.
function workflows(text) {
  return new Set(
    text.split('\n')
      .filter((line) => line.startsWith('### '))
      .map((line) => line.slice(4).trim()),
  );
}

// The front matter between the first two "---" lines, as key/value pairs.
function frontMatter(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) return null;
  const fields = {};
  for (const line of match[1].split('\n')) {
    const pair = line.match(/^([a-z-]+):\s*(.*)$/);
    if (pair) fields[pair[1]] = pair[2].trim();
  }
  return fields;
}

// The workflow a command starts: the text before the colon in the args it
// passes to cairn:cairn, such as `Plan an idea: `.
function workflowOf(text) {
  const match = text.match(/`args`\s+set\s+to\s+`([^`:]+):/);
  return match ? match[1].trim() : null;
}

function commandSkills() {
  return fs.readdirSync(SKILLS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'cairn')
    .map((entry) => path.join(SKILLS, entry.name, 'SKILL.md'))
    .filter((file) => fs.existsSync(file));
}

test('there is at least one command skill', () => {
  assert.ok(commandSkills().length > 0);
});

const names = workflows(fs.readFileSync(MAIN, 'utf8'));

for (const file of commandSkills()) {
  const command = path.basename(path.dirname(file));
  const text = fs.readFileSync(file, 'utf8');

  test(`/cairn:${command} has a short description and starts only on request`, () => {
    const fields = frontMatter(text);
    assert.ok(fields, 'the skill has front matter');
    assert.equal(fields.name, command, 'the name is the folder name');
    assert.equal(fields['disable-model-invocation'], 'true');
    assert.ok(fields.description, 'the skill has a description');
    assert.ok(fields.description.length <= 120,
      `the description has ${fields.description.length} characters, more than 120`);
    assert.ok(!/[.!?]\s+\S/.test(fields.description), 'the description is one sentence');
  });

  test(`/cairn:${command} starts a workflow of the main skill`, () => {
    const workflow = workflowOf(text);
    assert.ok(workflow, 'the skill passes `args` set to `<workflow>: ` to cairn:cairn');
    assert.match(text, /`skill`\s+set\s+to\s+`cairn:cairn`/);
    assert.ok(names.has(workflow),
      `"${workflow}" is not a ### heading in skills/cairn/SKILL.md`);
  });
}
