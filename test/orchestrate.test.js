import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORCHESTRATE_RULES } from '../src/index.js';

test('the orchestrate rules carry every section in order and every rule line', () => {
  const headings = ['## Time', '## Calls', '## Specs', '## Cycle', '## Decisions', '## Sending', '## Deciding', '## Keeping iterations short', '## Host', '## Session start'];
  let at = 0;
  for (const heading of headings) {
    const found = ORCHESTRATE_RULES.indexOf(heading, at);
    assert.ok(found > at || (found === 0 && at === 0), heading);
    at = found;
  }
  const rules = ORCHESTRATE_RULES.split('\n').filter((line) => /^(- |\d+\. )/.test(line));
  assert.ok(rules.length >= 58, String(rules.length));
  assert.doesNotMatch(ORCHESTRATE_RULES, /hyperagent/i);
});
