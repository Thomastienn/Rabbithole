import test from 'node:test';
import assert from 'node:assert/strict';
import { cost, costLine, usd } from '../../src/usage/cost.ts';

const million = { input: 1e6, output: 1e6, cacheRead: 1e6 };

test('each Claude and Codex tier has its own API price, for aliases and full model names', () => {
    for (const [provider, model, dollars] of [
        ['claude', 'opus', 28.2],
        ['claude', 'claude-sonnet-5-5', 14.1],
        ['claude', 'haiku', 0.71],
        ['codex', 'gpt-6.2-sol', 12.1],
        ['codex', 'gpt-6.1-terra', 6.05],
        ['codex', 'gpt-6-luna', 0.61],
    ])
        assert.equal(+cost({ provider, model, ...million }).toFixed(6), dollars, model);
});

test('a call without counts or a known price has no cost, and a sum over it says so', () => {
    const priced = { provider: 'claude', model: 'haiku', ...million };
    const local = { ...priced, provider: 'openai:local', model: 'claude-sonnet' };
    assert.equal(cost(local), null, 'another provider never borrows a tier price');
    assert.equal(cost({ ...priced, model: null }), null);
    assert.equal(cost({ ...priced, input: null, output: null, cacheRead: null }), null);
    assert.equal(costLine([priced, priced]), '$1.42');
    assert.equal(costLine([priced, local]), 'at least $0.71');
    assert.equal(costLine([priced, null]), 'at least $0.71');
    assert.equal(costLine([local, null]), null);
    assert.deepEqual([0, 0.00001, 0.0123, 1234.5].map(usd), [
        '$0.00',
        '<$0.0001',
        '$0.0123',
        '$1,234.50',
    ]);
});
