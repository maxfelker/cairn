'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
}

test('the Copilot marketplace uses the existing shared plugin', () => {
  const marketplace = readJson('.claude-plugin/marketplace.json');
  const plugin = marketplace.plugins.find((entry) => entry.name === 'cairn');

  assert.equal(marketplace.name, 'cairn');
  assert.ok(plugin, 'the cairn marketplace includes the cairn plugin');
  assert.equal(plugin.source, './');
  assert.ok(fs.existsSync(path.join(ROOT, 'skills', 'cairn', 'SKILL.md')));
  assert.equal(
    fs.existsSync(path.join(ROOT, '.github', 'plugin')),
    false,
    'Copilot can consume the existing Claude-compatible package',
  );
});

test('the shared marketplace plugin has a valid version', () => {
  const plugin = readJson('.claude-plugin/plugin.json');

  assert.match(plugin.name, /^[a-z0-9-]+$/);
  assert.match(plugin.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
});
