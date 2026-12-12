import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { fakeRender, job, planFor, planText } from '../support/video-kit.mjs';

test('a 40-cut video planned as over 64 KiB of text finishes, making at most 16 cuts at once', async () => {
    const plan = planFor(undefined, 40);
    for (const cut of plan.cuts) cut.narration = 'Winners advance. '.repeat(120).trim();
    assert.ok(Buffer.byteLength(planText(plan)) > 64 * 1024);
    let active = 0,
        peak = 0;
    const { result, published, row } = await job(fakeRender, null, undefined, 40, {
        plan,
        slow: async () => {
            peak = Math.max(peak, ++active);
            await tick();
            active--;
        },
    });
    assert.equal(result, null);
    assert.equal(published, true);
    const { cuts } = JSON.parse(row.source);
    assert.equal(cuts.length, 40);
    assert.ok(cuts.every((c) => c.status === 'written'));
    assert.equal(peak, 16);
});
