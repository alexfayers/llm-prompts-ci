const test = require('node:test');
const assert = require('node:assert/strict');
const { TIERS, tierResult } = require('./tiers.js');

const approvals = (owner, other) => ({ owner: async () => owner, other: async () => other });

test('a PR with no review label waits for one', async () => {
  assert.deepEqual(await tierResult(['bug'], approvals(true, true)), { state: 'pending', description: 'Needs a review:* label', tier: undefined });
});

test('review:agent passes without approvals and requests no one', async () => {
  const result = await tierResult(['review:agent'], approvals(false, false));
  assert.deepEqual([result.state, result.tier.requestOwners], ['success', false]);
});

test('review:owner needs the owner approval only', async () => {
  assert.equal((await tierResult(['review:owner'], approvals(false, true))).state, 'pending');
  assert.equal((await tierResult(['review:owner'], approvals(true, false))).state, 'success');
});

test('the owner approval wait asks for a comment on the owner PR and for a review on another author PR', async () => {
  assert.equal((await tierResult(['review:owner'], approvals(false, true))).description, 'Needs the owner to comment "approved"');
  assert.equal((await tierResult(['review:owner'], approvals(false, true), true)).description, 'Needs an approving review from the owner');
});

test('review:non-owner needs the owner and another approval, and requests the review owners', async () => {
  for (const [owner, other, state] of [[false, true, 'pending'], [true, false, 'pending'], [true, true, 'success']]) {
    const result = await tierResult(['review:non-owner'], approvals(owner, other));
    assert.deepEqual([result.state, result.tier.requestOwners], [state, true], `${owner} ${other}`);
  }
});

test('the strictest tier label wins', async () => {
  assert.equal((await tierResult(['review:agent', 'review:non-owner'], approvals(true, false))).state, 'pending');
});

test('an approval is looked up only when the tier needs it', async () => {
  const asked = [];
  await tierResult(['review:agent'], { owner: async () => asked.push('owner'), other: async () => asked.push('other') });
  await tierResult(['review:owner'], { owner: async () => asked.push('owner'), other: async () => asked.push('other') });
  assert.deepEqual(asked, ['owner']);
  assert.deepEqual(Object.keys(TIERS), ['review:agent', 'review:owner', 'review:non-owner']);
});
