import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { planFor, composition, fixerTask, patchOf } from '../support/video-kit.mjs';
import { writeSetPieces } from '../../server/media/video-pieces.mjs';

test('each object is drawn in its own call, all at once; an invalid module is retried alone; the combined module exports every piece once', async () => {
    const plan = planFor(composition, 1);
    plan.cuts[0].dimension = '3d';
    plan.styleBrief = {
        ...plan.styleBrief,
        recurringObjects: [
            { name: 'winner', position: 'left', look: 'crowned box' },
            { name: 'loser', position: 'right', look: 'plain box' },
        ],
    };
    // Both modules declare the same helper and the same part.
    const module = (name) => `import { palette } from './kit';
const size = 10;
export function Dot({ x, y }) { return <div style={{ left: x, top: y, width: size, background: palette.raised }} />; }
export function Dot3D() { return <group />; }
export function ${name}({ x, y }) { return <Dot x={x} y={y} />; }
export function ${name}3D() { return <group />; }`;
    let release;
    const held = new Promise((resolve) => (release = resolve));
    const calls = { Winner: [], Loser: [] },
        started = [],
        progress = [];
    const pending = writeSetPieces({
        plan,
        names: ['Winner', 'Loser'],
        matches: async () => [],
        signal: new AbortController().signal,
        onDrawing: (p) => progress.push(p.drawn),
        write: async (_rules, text) => {
            const task = fixerTask(text),
                [name] = task.names;
            calls[name].push(task);
            if (!task.parts) {
                started.push(name);
                await held;
                return JSON.stringify({ parts: [{ name: 'Dot', look: 'a dot' }] });
            }
            if (task.failedCode !== undefined) return patchOf(task.failedCode, module(name));
            // The loser's first module misses its 3D form.
            return name === 'Loser' && calls.Loser.length === 2
                ? module(name).replace('export function Loser3D', 'function Gone')
                : module(name);
        },
    });
    await new Promise(setImmediate);
    assert.deepEqual(started, ['Winner', 'Loser'], 'every call starts before any finishes');
    release();
    const result = await pending;
    assert.equal(calls.Winner.length, 2, 'the valid object is not rewritten');
    assert.equal(calls.Loser.length, 3);
    assert.match(calls.Loser[2].validationError, /missing export Loser3D/);
    assert.deepEqual(calls.Loser[2].names, ['Loser']);
    assert.deepEqual(progress, [0, 1, 2]);
    assert.deepEqual(result.parts, [{ name: 'Dot', look: 'a dot' }], 'a shared part is kept once');
    const run = (source) => {
        const exports = {};
        new Function(
            'exports',
            'require',
            ts.transpileModule(source, {
                compilerOptions: {
                    module: ts.ModuleKind.CommonJS,
                    jsx: ts.JsxEmit.ReactJSX,
                    target: ts.ScriptTarget.ES2022,
                },
            }).outputText,
        )(exports, () => ({}));
        return exports;
    };
    assert.throws(() => run(result.modules.map((m) => m.source).join('\n')), SyntaxError);
    assert.deepEqual(Object.keys(run(result.source)).sort(), [
        'Dot',
        'Dot3D',
        'Loser',
        'Loser3D',
        'Winner',
        'Winner3D',
    ]);
});
