#!/usr/bin/env node

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isolatedProfile } = require('./copilot-lifecycle.js');

const ROOT = path.join(__dirname, '..');
const COPILOT = process.env.COPILOT_BIN || 'copilot';
const SMOKE_ENABLED = process.env.RUN_COPILOT_MODEL_SMOKE === '1';

function run(stage, args, env) {
  const result = spawnSync(COPILOT, ['--no-auto-update', ...args], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 300_000,
  });
  if (result.error) throw new Error(`${stage}: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = `${result.stderr || result.stdout || 'no output'}`.trim();
    throw new Error(`${stage} failed with exit ${result.status}: ${detail}`);
  }
  return result.stdout;
}

function prompt(profile, label, text) {
  const output = run(label, [
    '-p',
    text,
    '--output-format',
    'json',
    '--no-color',
    '--no-custom-instructions',
    '--allow-tool',
    'shell(git --version)',
    'shell(node --version)',
    'shell(git rev-parse --is-inside-work-tree)',
    'shell(git remote)',
    'shell(node:*)',
  ], profile.env);
  if (!/"usage":/.test(output)) {
    throw new Error(`${label}: Copilot returned no usage result`);
  }
  return output;
}

function main() {
  if (!SMOKE_ENABLED) {
    console.log('Skipped Copilot model smoke; set RUN_COPILOT_MODEL_SMOKE=1 to run premium-request checks.');
    return;
  }

  const profile = isolatedProfile('model smoke');
  try {
    run('model smoke marketplace add', ['plugin', 'marketplace', 'add', ROOT], profile.env);
    run('model smoke plugin install', ['plugin', 'install', 'cairn@cairn'], profile.env);

    const setup = prompt(profile, 'Copilot setup', 'is Cairn set up?');
    if (!/cairn/i.test(setup)) {
      throw new Error('Copilot setup: the response did not show Cairn workflow output');
    }

    const planning = prompt(
      profile,
      'Copilot planning',
      'plan this idea: a command-line tool that tells a team which pull requests waited longest for review',
    );
    if (!/cairn/i.test(planning)) {
      throw new Error('Copilot planning: the response did not show Cairn workflow output');
    }
    console.log('✓ Copilot model smoke: setup and planning invoked the installed Cairn skill');
  } finally {
    fs.rmSync(profile.root, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`✗ ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { SMOKE_ENABLED, prompt };
