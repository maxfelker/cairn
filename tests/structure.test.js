'use strict';

// Unit tests for the provider-neutral structure checks. No provider and no
// network: these only check the shape of a generated draft.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { checkEpic, parse } = require('../skills/cairn/structure.js');

const SCRIPT = path.join(__dirname, '..', 'skills', 'cairn', 'structure.js');

const GOOD = `# Players can rescue a starving settlement

## Understanding the problem

Settlements run short of food while others hoard it, and players quit when they cannot fix that.

## What success looks like

A player can rescue a starving settlement without restarting the map.

- Trading food, wood, and stone between a player's own settlements

## Persona

Players who manage more than one settlement.

- Rescue a starving settlement
- Move resources between settlements

## Acceptance Criteria

1. A player can open a trade panel between two settlements
1. A player can see a caravan travel along the road
1. An enemy raider can intercept a caravan

## Out of scope

Trading with other players.
`;

function problemsFor(text) {
  const result = checkEpic(text);
  assert.equal(result.ok, false, 'expected the draft to be rejected');
  return result.problems.join('\n');
}

// Replace an epic's acceptance criteria, keeping "Out of scope" after them.
const withCriteria = (text, body) => text.replace(/## Acceptance Criteria\n[\s\S]*?\n(?=## Out of scope)/, `## Acceptance Criteria\n\n${body}\n\n`);
const PERSONA = /## Persona\n[\s\S]*?\n(?=## Acceptance Criteria)/;

test('a well-formed epic passes', () => {
  assert.deepEqual(checkEpic(GOOD), {
    ok: true, kind: 'epic', title: 'Players can rescue a starving settlement',
  });
});

test('headings match without regard to case or alternate names', () => {
  const text = GOOD
    .replace('## Understanding the problem', '## THE PROBLEM')
    .replace('## Persona', '## persona')
    .replace('## Out of scope', '## Non-goals')
    .replace('## Acceptance Criteria', '## acceptance criteria');
  assert.equal(checkEpic(text).ok, true);
});

test('the title names one outcome, without a conjunction', () => {
  for (const word of ['and', 'but', 'or', 'nor', '&']) {
    const text = GOOD.replace('# Players can rescue a starving settlement', `# Players can trade ${word} rescue settlements`);
    assert.match(problemsFor(text), /Name the one outcome the epic delivers/, word);
  }
  assert.equal(checkEpic(GOOD.replace('starving settlement', 'starving Orlando')).ok, true, 'a word containing "or" is fine');
});

test('the sections follow the reading order, with "Out of scope" last', () => {
  const swapped = GOOD.replace(/(## What success looks like\n[\s\S]*?)(## Persona\n[\s\S]*?)(?=## Acceptance Criteria)/, '$2$1');
  assert.match(problemsFor(swapped), /Put the sections in this order: "Understanding the problem", "What success looks like", "Persona", "Acceptance Criteria", "Out of scope"/);
  assert.match(problemsFor(`${GOOD}\n## Notes\n\nMore.\n`), /"Out of scope" must be the last section/);
});

test('an "In scope" section folds into success, as a warning', () => {
  const text = GOOD.replace('## Persona\n', '## In scope\n\nTrading.\n\n## Persona\n');
  const result = checkEpic(text);
  assert.equal(result.ok, true);
  assert.match(result.warnings[0], /Fold "In scope" into "What success looks like"/);
});

test('an epic written in an earlier layout keeps its sections readable', () => {
  const legacy = GOOD
    .replace('## Understanding the problem', '## Why')
    .replace(PERSONA, '## Who it is for\n\nPlayers who manage more than one settlement.\n\n');
  assert.equal(checkEpic(legacy).ok, true);
});

// The same epic for two personas: a table, and criteria grouped by persona.
const MULTI = withCriteria(GOOD.replace(PERSONA, `## Personas

| Persona | Jobs to be done |
|---|---|
| Player | Rescue a starving settlement, move resources between settlements |
| Raider | Intercept caravans |

`), `### Player

1. A player can open a trade panel between two settlements
2. A player can see a caravan travel along the road

### Raider

3. An enemy raider can intercept a caravan`);

test('one persona is a paragraph and a bulleted list of jobs', () => {
  const withPersona = (body) => GOOD.replace(PERSONA, `## Persona\n\n${body}\n\n`);
  assert.match(problemsFor(withPersona('Players who manage settlements.')), /a bulleted list/, 'no jobs');
  assert.match(problemsFor(withPersona('- Rescue a settlement')), /a short paragraph that names them/, 'no paragraph');
  assert.match(problemsFor(withPersona('| Persona | Jobs to be done |\n|---|---|\n| Player | Trade |')), /table is for more than one persona/);
});

test('the persona heading is singular for one, plural for several', () => {
  assert.match(problemsFor(GOOD.replace('## Persona\n', '## Personas\n')), /With one persona, call the section "## Persona"/);
  assert.match(problemsFor(MULTI.replace('## Personas\n', '## Persona\n')), /With more than one persona, call the section "## Personas"/);
});

test('more than one persona is a table of jobs to be done', () => {
  assert.equal(checkEpic(MULTI).ok, true);
  const table = /\| Persona \|[\s\S]*?caravans \|/;
  const cases = {
    '| Persona | Goal |\n|---|---|\n| Player | Trade |\n| Raider | Raid |': /columns "Persona" and "Jobs to be done"/,
    '| Persona | Jobs to be done |\n|---|---|\n| Player | |\n| Raider | Raid |': /needs a persona and its jobs/,
  };
  for (const [section, want] of Object.entries(cases)) {
    assert.match(problemsFor(MULTI.replace(table, section)), want, section);
  }
  assert.equal(checkEpic(MULTI.replace('| Persona | Jobs to be done |', '| persona | Jobs To Be Done |')).ok, true);
});

test('a multi-persona epic groups its criteria by persona', () => {
  assert.match(problemsFor(MULTI.replace(/### .*\n\n/g, '')), /group the acceptance criteria under a "### <persona>" heading/);
  const stray = checkEpic(MULTI.replace('### Raider', '### Bandit'));
  assert.equal(stray.ok, true, 'an unknown group only warns');
  assert.match(stray.warnings.join('\n'), /group "Bandit" is not a persona/);
  assert.equal(checkEpic(MULTI.replace('### Player', '### PLAYER')).ok, true);
});

test('only the persona names decide who the users are', () => {
  const text = MULTI
    .replace('Rescue a starving settlement', 'Report bugs to developers')
    .replace('2. A player can see a caravan travel along the road', '2. A developer can publish a mod');
  assert.match(checkEpic(text).warnings.join('\n'), /mentions "developer"/);
  const single = GOOD
    .replace('- Rescue a starving settlement', '- Report bugs to developers')
    .replace('1. A player can see a caravan travel along the road', '1. A developer can publish a mod');
  assert.match(checkEpic(single).warnings[0], /mentions "developer"/, 'a job in the list does not count');
});

test('a missing title is reported', () => {
  assert.match(problemsFor(GOOD.replace(/^# .*\n/, '')), /must start with a "# <title>"/);
});

test('each missing section is reported by name', () => {
  for (const heading of ['Understanding the problem', 'What success looks like', 'Persona', 'Acceptance Criteria', 'Out of scope']) {
    const without = GOOD.replace(new RegExp(`## ${heading}\\n`), '## Notes\n');
    assert.match(problemsFor(without), new RegExp(`Missing the "${heading}" section`), heading);
  }
});

test('an empty prose section is reported', () => {
  const text = GOOD.replace('Trading with other players.', '');
  assert.match(problemsFor(text), /"Out of scope" section is empty/);
});

test('acceptance criteria need at least one item', () => {
  assert.match(problemsFor(withCriteria(GOOD, 'TBD')), /has no items/);
});

test('criteria must be persona capabilities', () => {
  const cases = {
    '1. Trade panel': /is not a capability/,
    '1. Caravan system': /is not a capability/,
    '1. Developers can configure routes': /is not a capability|not a persona/,
    '1. A player can': /is not a capability/,
  };
  for (const [line, want] of Object.entries(cases)) {
    const text = GOOD.replace('1. A player can see a caravan travel along the road', line);
    assert.match(problemsFor(text), want, line);
  }
});

test('a developer is a persona when the epic is for developers', () => {
  const tool = GOOD
    .replace('Players who manage more than one settlement.', 'Developers who ship game mods.')
    .replace('1. A player can see a caravan travel along the road', '1. A developer can publish a mod to the workshop');
  assert.equal(checkEpic(tool).ok, true);
  assert.equal(checkEpic(tool.replace('A developer can publish', 'A dev can publish')).ok, true, '"dev" too');
  const notForThem = GOOD.replace('1. A player can see a caravan travel along the road', '1. A developer can publish a mod to the workshop');
  const warned = checkEpic(notForThem);
  assert.equal(warned.ok, true, 'a warning never blocks');
  assert.match(warned.warnings[0], /mentions "developer"/);
  assert.equal(checkEpic(tool).warnings, undefined, 'no warning when developers are the users');
});

test('every problem is reported, not just the first', () => {
  const result = checkEpic('# Title\n\n## Understanding the problem\n\nBecause.\n');
  assert.equal(result.problems.length, 4);
});

test('parse reads the title and sections', () => {
  const { title, sections } = parse('\n# T\n\n## A\none\n## B ##\ntwo\n');
  assert.equal(title, 'T');
  assert.deepEqual(sections.map((s) => s.heading), ['A', 'B']);
});

test('CLI exit codes: 0 valid, 1 problems, 2 usage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-structure-'));
  const good = path.join(dir, 'good.md');
  const bad = path.join(dir, 'bad.md');
  fs.writeFileSync(good, GOOD);
  fs.writeFileSync(bad, '# Only a title\n');

  const ok = spawnSync(process.execPath, [SCRIPT, 'epic', good], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).ok, true);

  const failed = spawnSync(process.execPath, [SCRIPT, 'epic', bad], { encoding: 'utf8' });
  assert.equal(failed.status, 1);
  assert.ok(JSON.parse(failed.stdout).problems.length > 0);

  for (const args of [[], ['epic'], ['saga', good], ['epic', path.join(dir, 'missing.md')]]) {
    assert.equal(spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' }).status, 2, args.join(' '));
  }
});

test('structure.js stays provider-neutral', () => {
  const source = fs.readFileSync(SCRIPT, 'utf8');
  assert.doesNotMatch(source, /github|gitlab|jira|azure|\bgh\b|pull request/i);
});

// Features

const { checkFeature } = require('../skills/cairn/structure.js');

const FEATURE = `# A player can move the camera with WASD

## Understanding the problem

A player cannot see the whole map at once, so parts of their settlement stay out of view.

## What success looks like

A player pans the camera across the map by holding W, A, S, or D.

- Holding W moves the view north; releasing it stops.
- The camera never leaves the map bounds.

## Acceptance Criteria

1. Set up the terrain scene the camera moves over
1. Add the camera input handler
`;

function featureProblems(text) {
  const result = checkFeature(text);
  assert.equal(result.ok, false, 'expected the feature to be rejected');
  return result.problems.join('\n');
}

test('feature: a well-formed feature passes', () => {
  assert.deepEqual(checkFeature(FEATURE), { ok: true, kind: 'feature', title: 'A player can move the camera with WASD' });
});

test('feature: the title must be one persona capability', () => {
  const cases = {
    'Camera movement': /is not a capability/,
    'A player can move and zoom the camera': /more than one capability/,
    'A player can pan or rotate the camera': /more than one capability/,
  };
  for (const [title, want] of Object.entries(cases)) {
    assert.match(featureProblems(FEATURE.replace('A player can move the camera with WASD', title)), want, title);
  }
});

test('feature: wording for builders warns but never blocks', () => {
  const withTitle = (title) => FEATURE.replace('A player can move the camera with WASD', title);
  const audience = 'Shoppers who buy in store.';
  for (const title of ['A store manager can cancel an eligible order', 'A package manager can resolve versions', 'A customer service manager can issue a refund']) {
    assert.deepEqual(checkFeature(withTitle(title), { audience }), { ok: true, kind: 'feature', title }, title);
  }
  const cases = {
    'A developer can wire up input': /mentions "developer"/,
    'A shopper can pay faster for engineers': /mentions "engineers"/,
    'A camera system can pan': /technical actor/,
  };
  for (const [title, want] of Object.entries(cases)) {
    const result = checkFeature(withTitle(title), { audience });
    assert.equal(result.ok, true, title);
    assert.match(result.warnings[0], want, title);
  }
  assert.equal(checkFeature(withTitle('A camera system can pan'), { audience: 'Engineers who tune cameras.' }).warnings, undefined);
});

test('feature: a developer persona passes when its epic is for developers', () => {
  const text = FEATURE.replace('A player can move the camera with WASD', 'A developer can preview a mod in the editor');
  assert.equal(checkFeature(text, { audience: 'Developers who ship game mods.' }).warnings, undefined);
  assert.equal(checkFeature(text, { audience: 'Players who manage settlements.' }).warnings.length, 1);
  assert.equal(checkFeature(text).warnings.length, 1, 'without the audience, a developer persona is worth a warning');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-structure-'));
  const draft = path.join(dir, 'feature.md');
  fs.writeFileSync(draft, text);
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, 'feature', draft, ...args], { encoding: 'utf8' }).status;
  assert.equal(run('--for', 'Developers who ship game mods.'), 0);
  assert.equal(run('--for', 'Players.'), 0, 'a warning does not fail the check');
  assert.equal(run(), 0);
  assert.equal(run('--for'), 2);
  assert.equal(run('--who', 'Developers'), 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'epic', draft, '--for', 'Developers'], { encoding: 'utf8' }).status, 2, 'only features take --for');
});

test('feature: "and" between personas is one capability, not two', () => {
  const text = FEATURE.replace('A player can move the camera with WASD', 'A borrower and an owner can see the status of a loan');
  assert.equal(checkFeature(text).ok, true);
});

test('feature: a feature written in the earlier layout still passes', () => {
  const legacy = FEATURE
    .replace(/## Understanding the problem\n\n.*\n\n## What success looks like\n\n/, 'A player pans the camera across the map.\n\n## Expected behavior\n\n');
  assert.equal(checkFeature(legacy).ok, true);
  assert.match(featureProblems(legacy.replace('A player pans the camera across the map.\n', '')), /Missing the "Understanding the problem" section/);
});

test('feature: the title names one capability, without a conjunction', () => {
  for (const word of ['but', 'nor', '&']) {
    const text = FEATURE.replace('A player can move the camera with WASD', `A player can move the camera ${word} zoom`);
    assert.match(featureProblems(text), /more than one capability/, word);
  }
});

test('feature: the problem, success, and criteria are required, in order', () => {
  assert.match(featureProblems(FEATURE.replace('## Understanding the problem', '## Notes')), /Missing the "Understanding the problem" section/);
  assert.match(featureProblems(FEATURE.replace('## What success looks like', '## Notes')), /Missing the "What success looks like" section/);
  assert.match(featureProblems(FEATURE.replace(/(## Understanding the problem\n\n).*\n/, '$1')), /"Understanding the problem" section is empty/);
  assert.match(featureProblems(FEATURE.replace(/## Acceptance Criteria[\s\S]*$/, '')), /Missing the "Acceptance Criteria" section/);
  assert.match(featureProblems(FEATURE.replace(/## Acceptance Criteria\n[\s\S]*$/, '## Acceptance Criteria\n\nLater.\n')), /has no items/);
  const swapped = FEATURE.replace(/(## Understanding the problem\n[\s\S]*?)(## What success looks like\n[\s\S]*?)(?=## Acceptance Criteria)/, '$2$1');
  assert.match(featureProblems(swapped), /Put the sections in this order/);
  // Unlike an epic, a feature may have sections after its criteria, such as Tasks.
  assert.equal(checkFeature(`${FEATURE}\n## Tasks\n\n1. #14\n`).ok, true);
});

test('feature: task criteria are free text or references', () => {
  const text = FEATURE.replace('1. Add the camera input handler', '1. #14\n1. CAM-7');
  assert.equal(checkFeature(text).ok, true);
});

test('acceptance criteria are a numbered list, not a checklist', () => {
  for (const bullet of ['- [ ] ', '- [x] ', '- ']) {
    const epic = GOOD.replace('1. A player can see a caravan', `${bullet}A player can see a caravan`);
    assert.match(problemsFor(epic), /must be a numbered list/, bullet);
    const feature = FEATURE.replace('1. Add the camera input handler', `${bullet}Add the camera input handler`);
    assert.match(featureProblems(feature), /must be a numbered list/, bullet);
  }
  assert.equal(checkEpic(GOOD.replace('1. A player can see', '2) A player can see')).ok, true, '"2)" is numbered too');
});

test('an epic for more than one persona recommends a split, without blocking', () => {
  const result = checkEpic(MULTI);
  assert.equal(result.ok, true);
  assert.match(result.warnings.join('\n'), /covers 2 personas \(Player, Raider\)\. Recommend one epic per persona/);
  assert.equal(checkEpic(GOOD).warnings, undefined, 'one persona needs no split');
});

test('an epic with many criteria recommends a split, without blocking', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => `${i + 1}. A player can do thing ${i + 1}`).join('\n');
  const result = checkEpic(withCriteria(GOOD, many(9)));
  assert.equal(result.ok, true);
  assert.match(result.warnings.join('\n'), /has 9 acceptance criteria\. More than 8/);
  assert.equal(checkEpic(withCriteria(GOOD, many(8))).warnings, undefined);
});

// Epics after decomposition

test('epic: acceptance criteria may be references to child items', () => {
  assert.equal(checkEpic(withCriteria(GOOD, '1. #2\n2. #3\n3. TRADE-12')).ok, true);
  const mixed = GOOD.replace('1. A player can see a caravan travel along the road', '1. #2 and more');
  assert.equal(checkEpic(mixed).ok, false, 'a reference with extra text is not a bare reference');
});

test('CLI checks features', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-structure-'));
  const file = path.join(dir, 'f.md');
  fs.writeFileSync(file, FEATURE);
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'feature', file], { encoding: 'utf8' }).status, 0);
  const viaStdin = spawnSync(process.execPath, [SCRIPT, 'feature', '-'], { input: '# Camera\n', encoding: 'utf8' });
  assert.equal(viaStdin.status, 1);
});

// Tasks

const { checkTask } = require('../skills/cairn/structure.js');

const TASK = `# Add the camera input handler

Read W, A, S, and D each frame and pan the camera, so the movement feature has its first working step.

## Implementation guidance

- Reuse the engine's input map; no new input library.

## Validation

- Unit test: holding W for one second moves the camera north by the configured speed.

## Done when

- [ ] Holding W, A, S, or D pans the camera.
`;

function taskProblems(text) {
  const result = checkTask(text);
  assert.equal(result.ok, false, 'expected the task to be rejected');
  return result.problems.join('\n');
}

test('task: a well-formed task passes', () => {
  assert.deepEqual(checkTask(TASK), { ok: true, kind: 'task', title: 'Add the camera input handler' });
});

test('task: the title is an engineering step, not a capability', () => {
  assert.match(taskProblems(TASK.replace('Add the camera input handler', 'A player can move the camera')), /is a persona capability, which makes it a feature/);
  assert.match(taskProblems(TASK.replace('Add the camera input handler', 'The camera input handler')), /should name an action/);
  assert.match(taskProblems(TASK.replace(/^# .*\n/, '')), /must start with a "# <title>"/);
});

test('task: the body opens with prose', () => {
  assert.match(taskProblems(TASK.replace(/Read W, A, S.*\n/, '')), /Start the body with plain prose/);
});

test('task: guidance, validation, and done criteria are required', () => {
  for (const heading of ['Implementation guidance', 'Validation', 'Done when']) {
    assert.match(taskProblems(TASK.replace(`## ${heading}`, '## Notes')), new RegExp(`Missing the "${heading}" section`), heading);
  }
  assert.match(taskProblems(TASK.replace('- Reuse the engine\'s input map; no new input library.', '')), /"Implementation guidance" section is empty/);
  assert.match(taskProblems(TASK.replace('- [ ] Holding W, A, S, or D pans the camera.', 'When it works.')), /needs at least one checklist item/);
});

test('task: alternate headings are accepted', () => {
  const text = TASK.replace('## Implementation guidance', '## How').replace('## Validation', '## Testing').replace('## Done when', '## Definition of done');
  assert.equal(checkTask(text).ok, true);
});

// Comments

const { checkComment } = require('../skills/cairn/structure.js');

const commentProblems = (text) => {
  const result = checkComment(text);
  assert.equal(result.ok, false, `expected the comment to be rejected: ${text}`);
  return result.problems.join('\n');
};

test('comment: each kind passes in its shape', () => {
  const good = {
    decision: '**Decision:** One camera module owns the view.\n\nPan and zoom must share one edge rule, and two modules would each need a copy of it.',
    question: '**Question:** Should the minimap be its own feature?',
    blocked: '**Blocked:** The branch cannot be pushed until the login has WRITE access.\n\nThe push was refused. A repository admin can grant the access.',
  };
  for (const [kind, text] of Object.entries(good)) {
    assert.deepEqual(checkComment(text), { ok: true, kind: 'comment', comment: kind }, kind);
  }
  assert.equal(checkComment('\n\n**decision:** lower case kind.\n\nIt reads the same.').ok, true, 'the kind ignores case and leading blank lines');
});

test('comment: the first line names a known kind and gives the bottom line', () => {
  assert.match(commentProblems('Pushed the camera module.'), /Start the comment with its kind/);
  assert.match(commentProblems('**Note:** Pushed it.'), /Start the comment with its kind/);
  assert.match(commentProblems('**Progress:** The camera module is pushed.'), /the kind is Decision, Question, Blocked/, 'progress is not a comment kind');
  assert.match(commentProblems('**Question:**\n\nWhich zoom range?'), /Put the bottom line on the first line/);
  assert.match(commentProblems(''), /Start the comment with its kind/);
});

test('comment: a decision says why, and a blocker says what is needed', () => {
  assert.match(commentProblems('**Decision:** One camera module.'), /A decision needs more than its first line\. After the first line, say why/);
  assert.match(commentProblems('**Blocked:** Push refused.\n\n'), /A blocked needs more than its first line\. .*what is needed to continue/);
});

test('comment: the body is prose, with no labeled lines', () => {
  assert.match(commentProblems('**Decision:** One camera module.\n\n**Why:** it is simpler.'), /Write "\*\*Why:\*\* it is simpler\." as a sentence, not a labeled line/);
  assert.match(commentProblems('**Blocked:** Push refused.\n\n**Needed:** WRITE access.'), /not a labeled line/);
  assert.equal(checkComment('**Question:** Is the check required?\n\nThe **validate** job is green.').ok, true, 'bold inside a sentence is fine');
});

test('comment: a sentence has at most 25 words', () => {
  const words = (n) => Array.from({ length: n }, () => 'word').join(' ');
  assert.equal(checkComment(`**Question:** ${words(25)}.`).ok, true);
  assert.match(commentProblems(`**Question:** ${words(26)}.`), /Split this sentence\. It has 26 words, and the limit is 25/);
  assert.match(commentProblems(`**Question:** Is it pushed?\n\n${words(30)}. Short one.`), /It has 30 words/);
  assert.equal(checkComment(`**Question:** Is it pushed?\n\n${words(20)}. ${words(20)}.`).ok, true, 'two short sentences pass');
  assert.equal(checkComment(`**Question:** Is it pushed?\n\n- ${words(15)}\n- ${words(15)}`).ok, true, 'each list item is its own sentence');
  assert.equal(checkComment(`**Question:** Is it pushed?\n\n${words(24)} \`${words(10)}\`.`).ok, true, 'a code span counts as one word');
});

test('comment: the CLI checks a comment with exit codes 0, 1, and 2', () => {
  const run = (input, ...args) => spawnSync(process.execPath, [SCRIPT, 'comment', '-', ...args], { input, encoding: 'utf8' });
  const ok = run('**Question:** Which zoom range?');
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).comment, 'question');
  assert.equal(run('Just text').status, 1);
  assert.equal(run('**Question:** Which zoom range?', '--for', 'Players').status, 2, 'only features take --for');
});

// Changes

const { checkChange } = require('../skills/cairn/structure.js');

const GOOD_CHANGE = `# Let players zoom the map

Players can now zoom the map with the plus and minus keys. The zoom stops at the edges of the map, so the view never shows empty space.

## What changed

Until now, the map had one fixed size. A player who wanted to see a whole region had to scroll across it.

The camera now has a zoom level between 0.5 and 4.

## Highlights

- The plus and minus keys change the zoom by one step.
- The zoom is clamped to the map edges.

## How to test

Run the game and press plus three times:

\`\`\`
npm start
\`\`\`

Expect the map to grow at each press and to stop at 4x.

## How it was validated

The unit tests pass.

## Trade-offs and follow-up

The mouse wheel does not zoom yet.
`;

const changeProblems = (text) => {
  const result = checkChange(text);
  assert.equal(result.ok, false, 'expected the change to be rejected');
  return result.problems.join('\n');
};

test('change: a description with an opening, detail, and test steps passes', () => {
  assert.deepEqual(checkChange(GOOD_CHANGE), { ok: true, kind: 'change', title: 'Let players zoom the map' });
  const noHighlights = GOOD_CHANGE.replace(/## Highlights[\s\S]*?(?=## How to test)/, '');
  assert.equal(checkChange(noHighlights).ok, true, 'Highlights is optional');
  const shot = GOOD_CHANGE.replace(/\`\`\`[\s\S]*?\`\`\`/, '![The zoomed map](https://example.com/zoom.png)');
  assert.equal(checkChange(shot).ok, true, 'a screenshot shows how to test a change people see');
});

test('change: the opening is the bottom line, in plain sentences', () => {
  const noOpening = GOOD_CHANGE.replace(/Players can now zoom[^\n]*\n/, '');
  assert.match(changeProblems(noOpening), /Open with the bottom line, before any heading/);
  const listOpening = GOOD_CHANGE.replace(/Players can now zoom[^\n]*\n/, '- zoom keys\n- clamping\n');
  assert.match(changeProblems(listOpening), /Write the opening as plain sentences, not as a list/);
  const longOpening = GOOD_CHANGE.replace(/Players can now zoom[^\n]*\n/, 'One. Two. Three. Four. Five.\n');
  assert.match(changeProblems(longOpening), /Shorten the opening\. It has 5 sentences, and the limit is 4/);
  const wordy = GOOD_CHANGE.replace(/Players can now zoom[^\n]*\n/, `${Array.from({ length: 26 }, () => 'word').join(' ')}.\n`);
  assert.match(changeProblems(wordy), /Split this sentence in the opening\. It has 26 words/);
  assert.match(changeProblems(GOOD_CHANGE.replace('# Let players zoom the map\n', '')), /Start the draft with "# <title>"/);
});

test('change: the sections are present, in order, and not empty', () => {
  for (const label of ['What changed', 'How to test', 'How it was validated', 'Trade-offs and follow-up']) {
    const without = GOOD_CHANGE.replace(new RegExp(`## ${label}[\\s\\S]*?(?=\\n## |$)`), '');
    assert.match(changeProblems(without), new RegExp(`Add a "## ${label}" section`), label);
  }
  const swapped = GOOD_CHANGE.replace('## How to test', '## X').replace('## How it was validated', '## How to test').replace('## X', '## How it was validated');
  assert.match(changeProblems(swapped), /so the sections are in this order/);
  assert.match(changeProblems(GOOD_CHANGE.replace('The unit tests pass.\n', '')), /"## How it was validated" is empty/);
});

test('change: the detail is prose first, and the test steps can be followed', () => {
  const listFirst = GOOD_CHANGE.replace('Until now, the map had one fixed size.', '- The map had one fixed size.');
  assert.match(changeProblems(listFirst), /Start "## What changed" with a paragraph/);
  const noSteps = GOOD_CHANGE.replace(/\`\`\`[\s\S]*?\`\`\`/, 'Start the game.');
  assert.match(changeProblems(noSteps), /Show how to test the change in "## How to test": the commands to run and the result to expect/);
  const proseHighlights = GOOD_CHANGE.replace(/- The plus and minus keys[^\n]*\n- The zoom is clamped[^\n]*\n/, 'Zoom keys and clamping.\n');
  assert.match(changeProblems(proseHighlights), /Write "## Highlights" as a short list/);
  const codeInDetail = GOOD_CHANGE.replace('The camera now has a zoom level between 0.5 and 4.', `\`\`\`\n${Array.from({ length: 40 }, () => 'word').join(' ')}\n\`\`\``);
  assert.equal(checkChange(codeInDetail).ok, true, 'a code block is not a sentence');
});

test('change: the CLI checks a change draft', () => {
  const run = (input) => spawnSync(process.execPath, [SCRIPT, 'change', '-'], { input, encoding: 'utf8' });
  assert.equal(run(GOOD_CHANGE).status, 0);
  assert.equal(run('# Title only\n').status, 1);
});
