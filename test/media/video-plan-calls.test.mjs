import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../server/store.mjs';
import { generateVideo, videoEngines } from '../../server/media/videos.mjs';
import { planBuilder, PIECES_PLAN_NOTE } from '../../server/media/plan-calls.mjs';
import { fakeNarration } from '../support/fake-narration.mjs';
import {
    planFor,
    planCalls,
    complete,
    composition,
    noSnapshot,
    models,
    themed,
} from '../support/video-kit.mjs';

// A planner that calls tools natively: each attempt's calls go through tree.runTool, whose errors it reads back; a
// function step runs between calls, so a test can wait on the work the plan started. pieces are saved to the library
// first; embed is the embedder; retry: Retry the job once after it fails; broken: the first attempt's Remotion engine
// cannot run; writer(tree, emit, retried): answers the other model calls, each also logged in events as its stage
// and cut; phases: every phase report.
async function plan(
    attempts,
    {
        pieces = [],
        embed,
        retry = false,
        broken = false,
        writer = (t, emit) => complete(emit, composition),
        events = [],
        phases = [],
    } = {},
) {
    const dir = mkdtempSync(join(tmpdir(), 'tt-plan-calls-'));
    const store = new Store(join(dir, 'trees.sqlite'));
    const ids = pieces.map((piece) => store.savePiece(piece));
    const tree = store.create('Video', 'codex');
    const message = store.message(tree.id, 'assistant', 'Reply.', 'completed');
    const artifact = store.pendingArtifact(
        tree.id,
        message,
        'Title',
        'Planned.',
        'video',
        '{"request":"Make a video."}',
    );
    const plans = [],
        tasks = [],
        results = [];
    const run = (artifact, previous) =>
        generateVideo(
            { dir, artifact, previous, signal: new AbortController().signal },
            {
                ...models(
                    {
                        generate: async (t, _text, emit) => {
                            if (t.stage !== 'plan') {
                                events.push(t.stage === 'cut' ? `cut ${t.cut}` : t.stage);
                                return writer(t, emit, !!previous);
                            }
                            plans.push(t);
                            tasks.push(JSON.parse(_text));
                            for (const step of attempts[plans.length - 1] ?? []) {
                                if (typeof step === 'function') {
                                    await step();
                                    continue;
                                }
                                const [name, input = {}] = step;
                                try {
                                    results.push(await t.runTool(name, input));
                                } catch (e) {
                                    results.push(`Error: ${e.message}`);
                                }
                            }
                            complete(emit, '');
                        },
                    },
                    { capable: true },
                ),
                store,
                engines: (job) => {
                    const engines = videoEngines({ snapshot: noSnapshot })(job);
                    if (broken && !previous)
                        engines.remotion.ready = () => {
                            throw new Error('Remotion cannot run.');
                        };
                    return engines;
                },
                narrate: fakeNarration,
                embed,
                onPhase: (phase, _progress, detail) => phases.push({ phase, ...detail }),
            },
        ).then(
            () => null,
            (e) => e.message,
        );
    let error = await run(artifact);
    // As the app does, a failed job is saved failed.
    if (error) store.finishVideo(tree.id, artifact.id, artifact.attempt, {}, error);
    const failed = store.artifact(tree.id, artifact.id);
    if (retry) error = await run(store.retryVideo(tree.id, artifact.id), failed);
    const row = store.artifact(tree.id, artifact.id);
    return {
        error,
        row,
        failed,
        plans,
        tasks,
        results,
        ids,
        saved: row.source && JSON.parse(row.source).plan,
    };
}

test('a plan built through valid native calls produces a video as before', async () => {
    const want = planFor(composition, 2);
    const { error, row, plans, saved } = await plan([planCalls(want)]);
    assert.equal(error, null);
    assert.equal(row.status, 'ready');
    assert.equal(plans.length, 1);
    assert.ok(plans[0].tools.some((t) => t.name === 'add_cut'));
    assert.ok(
        !plans[0].instructions.includes('<tool_call>'),
        'native planners get no text-call note',
    );
    assert.deepEqual(saved, themed(want));
    // An empty library offers no piece lookup.
    assert.ok(!plans[0].tools.some((t) => t.name === 'find_pieces'));
    assert.ok(!plans[0].instructions.includes(PIECES_PLAN_NOTE));
});

test('with saved pieces the planner looks up the 5 nearest by name and role, without source, before writing a look', async () => {
    const saved = Array.from({ length: 6 }, (_, i) => ({
        name: `Saved${i}`,
        look: `look ${i}`,
        props: ['x', 'y'],
        source: `export function Saved${i}() { return null; }`,
        roles: [],
        embedding: [1, i],
    }));
    const queries = [];
    const embed = async (texts) => {
        queries.push(...texts);
        return texts.map(() => [1, 0]);
    };
    const want = planFor(composition, 1);
    const winner = { name: 'Winner', position: 'centre', colorRole: 'winner', look: 'look 0' };
    const calls = planCalls(want).flatMap((c) =>
        c[0] === 'add_object'
            ? [
                  ['add_object', winner],
                  ['find_pieces', { name: 'Winner', role: 'the crowned finalist' }],
                  ['add_object', { ...winner, piece: 'Saved5' }],
                  ['add_object', { ...winner, piece: 'Saved0' }],
              ]
            : [c],
    );
    const { plans, results, ids, saved: stored } = await plan([calls], { pieces: saved, embed });
    assert.ok(plans[0].instructions.includes(PIECES_PLAN_NOTE));
    assert.match(PIECES_PLAN_NOTE, /adopt the saved piece's look and name it as piece/);
    const at = calls.findIndex((c) => c[0] === 'add_object');
    assert.equal(
        results[at],
        'Error: call find_pieces with its name and role before giving it a look.',
    );
    assert.deepEqual(
        JSON.parse(results[at + 1]),
        [0, 1, 2, 3, 4].map((i) => ({ name: `Saved${i}`, look: `look ${i}` })),
    );
    assert.ok(queries.includes('Winner: the crowned finalist'));
    assert.equal(
        results[at + 2],
        'Error: piece must name a saved piece find_pieces returned for this object.',
    );
    assert.deepEqual(
        stored.styleBrief.recurringObjects,
        [{ ...winner, piece: 'Saved0', pieceId: ids[0] }],
        'the plan keeps the adopted piece for the piece writer',
    );

    // Text-mode calls get no result back, so they keep today's tools and need no lookup.
    const builder = planBuilder({ pieces: async () => [] });
    assert.ok(!builder.textTools.includes('find_pieces"'));
    assert.ok(!builder.textTools.includes('"piece"'));
    const { colorRole, ...plain } = winner;
    builder.read(
        `<tool_call>${JSON.stringify({ name: 'add_object', arguments: plain })}</tool_call>`,
    );
    assert.deepEqual(builder.plan().styleBrief.recurringObjects, [plain]);
});

test('a bad field gets an error naming it, the corrected call is accepted and a bad join becomes a scene change', async () => {
    const want = planFor(composition, 2);
    const calls = planCalls(want);
    const at = calls.findIndex(([name]) => name === 'add_cut');
    calls.splice(at, 0, ['add_cut', { ...calls[at][1], engine: 'flash' }]);
    calls[at + 2] = ['add_cut', { ...calls[at + 2][1], join: 'jump', transition: 'dissolve' }];
    const { error, row, results, saved } = await plan([calls]);
    assert.equal(results[at], 'Error: engine must be "remotion" or "manim".');
    assert.equal(results[at + 1], 'Cut 1 added.');
    assert.equal(error, null);
    assert.equal(row.status, 'ready');
    assert.equal(saved.cuts.length, 2);
    assert.equal(saved.cuts[1].join, 'scene');
    assert.equal(saved.cuts[1].transition, undefined);
});

test('a plan with no cuts gets one retry with the problem stated, then fails naming it', async () => {
    const empty = [
        ['start_video', { title: 'T', description: 'D.', threeD: false }],
        ['finish_video'],
    ];
    const { error, plans, results } = await plan([empty, empty]);
    assert.equal(plans.length, 2);
    assert.match(results[1], /^Error: The plan has no cuts;/);
    assert.match(plans[1].instructions, /stopped without a valid finish: the plan has no cuts\./);
    assert.equal(error, 'Video plan is incomplete: the plan has no cuts.');
    // The retry itself can still succeed.
    const recovered = await plan([empty, planCalls(planFor())]);
    assert.equal(recovered.error, null);
    assert.equal(recovered.row.status, 'ready');
});

test('a plan that fails after accepted calls is saved unfinished, and Retry finishes it from them', async () => {
    const want = planFor(composition, 2);
    const calls = planCalls(want);
    const split = calls.findIndex(([name]) => name === 'add_cut') + 1;
    // The planner stops after cut 1 twice, then on Retry adds only the rest.
    const { error, failed, plans, tasks, row, saved } = await plan(
        [calls.slice(0, split), [], calls.slice(split)],
        { retry: true },
    );
    assert.equal(failed.status, 'failed');
    const stored = JSON.parse(failed.source);
    // Its live data started at cut 1, but keeps the calls, so it is never read as a finished plan.
    assert.equal(stored.plan.cuts.length, 1);
    assert.deepEqual(
        stored.planning.map((c) => c.name),
        calls.slice(0, split).map(([name]) => name),
    );
    assert.equal(plans.length, 3);
    assert.equal(tasks[2].partialPlan.title, want.title);
    assert.equal(tasks[2].partialPlan.cuts.length, 1);
    assert.equal(error, null);
    assert.equal(row.status, 'ready');
    assert.deepEqual(saved, themed(want));
});

test('a saved plan whose finish was accepted is used on Retry without planning again', async () => {
    const want = planFor(composition, 1);
    // finish_video is accepted and saved, then the job fails before its one cut starts: the engine cannot run.
    const { failed, plans, row } = await plan([planCalls(want)], { retry: true, broken: true });
    const stored = JSON.parse(failed.source);
    assert.equal(failed.status, 'failed');
    assert.ok(stored.plan && !stored.planning, 'the finished plan is saved without its calls');
    assert.equal(plans.length, 1);
    assert.equal(row.status, 'ready');
});

test('text-mode calls are read in order and a rejected one is named in the problem', () => {
    const builder = planBuilder();
    builder.read(
        '<tool_call>{"name": "start_video", "arguments": {"title": "", "description": "D."}}</tool_call>',
    );
    assert.equal(
        builder.problem(),
        'the plan has no valid title (call start_video); rejected calls: start_video: title must be a short title, at most 160 characters.',
    );
    assert.equal(planBuilder().problem(), 'no plan calls were made');
});

// Resolves once seen() holds, polling; fails the test after two seconds.
const waitFor = async (seen, what) => {
    for (let i = 0; i < 200 && !seen(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(seen(), `timed out waiting for ${what}`);
};

const look = 'A rounded box 240x120 px with a crown on top.';
const pieces = `import { palette } from './kit';
export function Winner({ x, y }) {
  return <div style={{ position: 'absolute', left: x - 120, top: y - 60, width: 240, height: 120, background: palette.raised }}>Winner</div>;
}`;

test('the plan streams: set pieces start before finish_video, and cut 1 is written once cut 2 arrives', async () => {
    const want = planFor(composition, 3);
    want.styleBrief = {
        ...want.styleBrief,
        recurringObjects: [{ ...want.styleBrief.recurringObjects[0], look }],
    };
    want.cuts[1].join = 'continue';
    want.cuts[2] = { ...want.cuts[2], join: 'scene', transition: 'wipe' };
    const calls = planCalls(want);
    const cutAt = (n) => calls.filter(([name]) => name === 'add_cut')[n - 1];
    const before = calls.slice(0, calls.indexOf(cutAt(1)));
    const events = [],
        phases = [];
    const written = (n) => events.includes(`cut ${n}`);
    const { error, row } = await plan(
        [
            [
                ...before,
                cutAt(1),
                () => waitFor(() => events.includes('pieces'), 'set pieces'),
                // Cut 1 is not final yet, so its writer waits.
                () => new Promise((r) => setTimeout(r, 50)),
                () => assert.ok(!written(1), 'cut 1 waits for add_cut 2'),
                cutAt(2),
                () => waitFor(() => written(1), 'cut 1 writer'),
                () => assert.ok(!written(2), 'cut 2 waits for add_cut 3'),
                cutAt(3),
                () => waitFor(() => written(2), 'cut 2 writer'),
                // Cuts 1 and 2 ready mid-plan still do not open the player: the video's end is not known yet.
                () =>
                    waitFor(
                        () =>
                            phases.some(
                                (p) => p.cutRows?.filter((r) => r.state === 'ready').length >= 2,
                            ),
                        'cuts 1 and 2 ready',
                    ),
                () =>
                    assert.ok(!phases.some((p) => p.phase === 'playable'), 'no playable mid-plan'),
                ['finish_video'],
            ],
        ],
        {
            events,
            phases,
            writer: (t, emit) => complete(emit, t.stage === 'pieces' ? pieces : composition),
        },
    );
    assert.equal(error, null);
    assert.equal(row.status, 'ready');
    assert.ok(events.indexOf('pieces') < events.indexOf('cut 1'));
    // Cut rows grow with the plan; the count is reported only once the plan is finished.
    const rows = phases.filter((p) => p.cutRows).map((p) => p.cutRows.length);
    assert.deepEqual([...new Set(rows)], [0, 1, 2, 3]);
    const counted = phases.filter((p) => p.cuts !== undefined);
    assert.ok(counted.length && counted.every((p) => p.cuts === 3 && p.cutRows.length === 3));
    // Each cut's exit is the next cut's join; the last fades out at the end.
    assert.deepEqual(
        JSON.parse(row.source).cuts.map((c) => c.timing.exit),
        [
            { join: 'continue' },
            { join: 'scene', transition: 'wipe' },
            { join: 'scene', transition: 'fade' },
        ],
    );
});

test('a cut that fails while the plan streams stops the job, and Retry continues the saved plan and cuts', async () => {
    const want = planFor(composition, 3);
    const calls = planCalls(want);
    const split = calls.indexOf(calls.filter(([name]) => name === 'add_cut')[2]);
    const events = [];
    const { error, failed, plans, tasks, row } = await plan(
        [
            [
                ...calls.slice(0, split),
                // Cut 1 fails while the planner still writes; the planner never gets to finish.
                () => new Promise(() => {}),
            ],
            calls.slice(split),
        ],
        {
            retry: true,
            events,
            // Every answer for cut 1 of the first attempt is empty.
            writer: (t, emit, retried) =>
                complete(emit, t.cut === 1 && !retried ? '' : composition),
        },
    );
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /^Cut 1: /, 'a mid-plan failure names no total yet');
    const stored = JSON.parse(failed.source);
    assert.ok(stored.planning, 'the unfinished plan keeps its calls');
    assert.equal(stored.plan.cuts.length, 2);
    assert.equal(plans.length, 2);
    assert.equal(tasks[1].partialPlan.cuts.length, 2);
    assert.equal(error, null);
    assert.equal(row.status, 'ready');
    assert.deepEqual(JSON.parse(row.source).plan, themed(want));
});

test('an exhibit for an earlier cut and a 3D cut start_video did not declare are rejected', () => {
    const want = planFor(composition, 2);
    const calls = planCalls(want);
    const { run } = planBuilder({ exhibits: true });
    for (const [name, input] of calls.filter(([name]) => name !== 'finish_video')) run(name, input);
    assert.throws(
        () =>
            run('add_exhibit', {
                cut: 1,
                kind: 'quote',
                text: 'It weaves algebraic patterns.',
                by: 'Ada Lovelace',
                url: 'https://archive.example/notes',
            }),
        /^Error: Exhibits follow their cut: add each right after its add_cut, before the next cut\./,
    );
    assert.throws(
        () => run('add_cut', { ...want.cuts[0], dimension: '3d' }),
        /dimension "3d" contradicts start_video, which declared no 3D cuts/,
    );
});
