import { test } from 'node:test';
import assert from 'node:assert/strict';
import { until } from '../support/diagram-kit.mjs';
import { notify } from '../support/events.mjs';
import { boardProvider, messages, opened, setup } from '../support/board-kit.mjs';

test('board: the first sentence is spoken alone, then sentences join until a pause, 4 sentences or the reply end, one group ahead of playback', async (t) => {
    const provider = boardProvider([
        [
            '> One.\n> Two.\n> Three.\npause 1\n> Four.\n> Five.\n> Six.\n> Seven.\n> Eight.\n> Nine.\n',
        ],
    ]);
    const speech = { warmed: 0, spoken: [], closed: 0 };
    const client = {
        warm: () => speech.warmed++,
        async speak(text, chunk) {
            speech.spoken.push(text);
            notify();
            chunk(Buffer.from(`${text} a`));
            chunk(Buffer.from(`${text} b`));
            // The last group's words cannot be matched, so it falls back to character shares.
            if (text.startsWith('Eight')) return [{ text: 'Ate', at: 0 }];
            return text.split(' ').map((word, i) => ({ text: word, at: i * 1000 + 100 }));
        },
        close: () => (speech.closed++, notify()),
    };
    const { connect } = await setup(t, provider, { app: { speech: () => client } });
    const board = connect();
    await opened(board.ws);
    board.send({ type: 'ask', text: 'Why?' });
    const of = (type, id) => board.events.filter((e) => e.type === type && (!id || e.id === id));
    await until(() => of('sentence').length === 9);
    const sentences = of('sentence');
    assert.equal(speech.warmed, 1, 'the socket opens as the turn starts');
    assert.ok(sentences.every((s) => s.voiced));
    const ids = sentences.map((s) => s.id);
    const heard = async (i) => {
        await until(() => of('audio-end', ids[i]).length);
        return of('audio', ids[i]).map((e) => e.audio);
    };
    assert.deepEqual(await heard(0), ['One. a', 'One. b']);
    assert.deepEqual(speech.spoken, ['One.'], 'the next group waits for this one to play');
    board.send({ type: 'progress', sentence: ids[0], phase: 'start' });
    assert.deepEqual(
        await heard(1),
        ['Two. Three. a', 'Two. Three. b'],
        'one clip under its first id',
    );
    assert.deepEqual(of('offsets', ids[1]), [
        { type: 'offsets', id: ids[1], ids: ids.slice(1, 3), at: [0, 1100] },
    ]);
    assert.deepEqual(speech.spoken, ['One.', 'Two. Three.'], 'a pause closes its group');
    board.send({ type: 'progress', sentence: ids[1], phase: 'start' });
    await heard(3);
    assert.equal(speech.spoken.at(-1), 'Four. Five. Six. Seven.', 'a group stops at 4');
    assert.deepEqual(of('offsets', ids[3])[0].at, [0, 1100, 2100, 3100]);
    board.send({ type: 'progress', sentence: ids[3], phase: 'start' });
    await heard(7);
    assert.equal(speech.spoken.at(-1), 'Eight. Nine.', 'the reply end closes the last');
    assert.deepEqual(of('offsets', ids[7])[0].share, [0, 6 / 11]);
    assert.equal(of('audio-end', ids[8]).length, 0, 'a joined sentence has no audio of its own');
    for (const id of ids) board.send({ type: 'progress', sentence: id, phase: 'start' });
    for (const id of ids) board.send({ type: 'progress', sentence: id, phase: 'end' });
    await board.next('state', (e) => e.state === 'idle');
    board.ws.close();
    await until(() => speech.closed);
});

test('board: cutting in during a joined group stops its speech and saves only the sentences shown', async (t) => {
    const provider = boardProvider([['> One.\n> Two.\n> Three.\n'], ['> Next.\n']]);
    const stopped = [];
    const client = {
        warm() {},
        async speak(text, chunk, signal) {
            notify();
            chunk(Buffer.from(text));
            if (text === 'One.') return [];
            await new Promise((resolve) =>
                signal.addEventListener('abort', resolve, { once: true }),
            );
            stopped.push(text);
            throw signal.reason;
        },
        close() {},
    };
    const { connect, env, id } = await setup(t, provider, { app: { speech: () => client } });
    const board = connect();
    await opened(board.ws);
    board.send({ type: 'ask', text: 'Why?' });
    const of = (type, id) => board.events.filter((e) => e.type === type && (!id || e.id === id));
    await until(() => of('sentence').length === 3);
    const [one, two] = of('sentence').map((s) => s.id);
    board.send({ type: 'progress', sentence: one, phase: 'start' });
    await until(() => of('audio', two).length);
    board.send({ type: 'progress', sentence: two, phase: 'start' });
    board.send({ type: 'ask', text: 'Wait, why?' });
    await until(() => stopped.length);
    assert.deepEqual(stopped, ['Two. Three.']);
    const reply = () => messages(env, id).find((m) => m.role === 'assistant');
    await until(() => reply().status === 'interrupted');
    assert.equal(reply().text, 'One.\nTwo.', 'one line per sentence heard');
});

test('board: a key sentence is said at -15%, one drawing math or an equation at -10%, one that is both at -15%, the rest at +0%, and a change of rate ends a joined group', async (t) => {
    const provider = boardProvider([
        [
            '> Plain.\n!> Key.\n> Math.\nm1 math "x^2" at 400,450\n!> Both.\nm2 math "y^2" at 1200,450\n' +
                '> Formula.\np1 page\nx1 equation "E = m c^2" at 800,450\n> Symbol.\ny1 symbol "E" means="energy" in x1\n',
        ],
    ]);
    const rates = [];
    const client = {
        warm() {},
        async speak(text, chunk, signal, rate) {
            rates.push([text, rate]);
            notify();
            chunk(Buffer.from(text));
        },
        close() {},
    };
    const { connect } = await setup(t, provider, { app: { speech: () => client } });
    const board = connect();
    await opened(board.ws);
    board.send({ type: 'ask', text: 'Why?' });
    const sentences = [];
    // The groups voiced by each sentence's start: Formula and Symbol share a rate, so they join.
    const groups = [1, 2, 3, 4, 5, 5];
    for (let i = 0; i < 6; i++) {
        const sentence = await board.next('sentence');
        sentences.push(sentence);
        await until(() => rates.length >= groups[i]);
        for (const phase of ['start', 'end'])
            board.send({ type: 'progress', sentence: sentence.id, phase });
    }
    await board.next('state', (e) => e.state === 'idle');
    assert.deepEqual(rates, [
        ['Plain.', 0],
        ['Key.', -15],
        ['Math.', -10],
        ['Both.', -15],
        ['Formula. Symbol.', -10],
    ]);
    assert.deepEqual(
        sentences.map((s) => [s.key, s.rate]),
        [
            [undefined, 0],
            [true, -15],
            [undefined, -10],
            [true, -15],
            [undefined, -10],
            [undefined, -10],
        ],
        'the board gets the key mark and rate for its pause and caption estimate',
    );
});

test('board: failed speech is retried once, then the turn carries on in captions with a notice', async (t) => {
    const provider = boardProvider([['> One.\n> Two.\n> Three.\npause 1\n> Four.\n']]);
    const spoken = [];
    // One fails once then speaks; the group of Two and Three fails both tries.
    const failures = { 'One.': 1, 'Two. Three.': 2 };
    const client = {
        warm() {},
        async speak(text, chunk) {
            spoken.push(text);
            notify();
            if (failures[text]-- > 0) throw new Error('edge-tts sent no audio within 2500 ms');
            chunk(Buffer.from(`${text} a`));
        },
        close() {},
    };
    const { connect } = await setup(t, provider, { app: { speech: () => client } });
    const board = connect();
    await opened(board.ws);
    board.send({ type: 'ask', text: 'Why?' });
    const of = (type, id) => board.events.filter((e) => e.type === type && (!id || e.id === id));
    await until(() => of('sentence').length === 4);
    const [one, two, three, four] = of('sentence').map((s) => s.id);
    await until(() => of('audio-end', one).length);
    assert.deepEqual(
        of('audio', one).map((e) => e.audio),
        ['One. a'],
        'the retry speaks',
    );
    assert.equal(of('notice').length, 0);
    board.send({ type: 'progress', sentence: one, phase: 'start' });
    await until(() => of('audio-end', three).length);
    assert.equal(of('audio', two).length, 0, 'it shows as captions only');
    assert.equal(of('audio-end', two).length, 1, 'each of its sentences plays by its estimate');
    assert.deepEqual(
        of('notice').map((e) => e.notice),
        ['The voice is unavailable, so the tutor carries on in captions.'],
    );
    board.send({ type: 'progress', sentence: two, phase: 'start' });
    await until(() => of('audio-end', four).length);
    assert.deepEqual(
        spoken,
        ['One.', 'One.', 'Two. Three.', 'Two. Three.'],
        'the rest of the turn stays silent',
    );
    for (const id of [one, two, three, four]) {
        board.send({ type: 'progress', sentence: id, phase: 'start' });
        board.send({ type: 'progress', sentence: id, phase: 'end' });
    }
    await until(() => of('state').at(-1)?.state === 'idle');
    assert.equal(of('notice').length, 1, 'one notice per turn');
});

test('board: an opening filler is written by quick thinking as the turn starts, plays only when the first audio is over 1 s late, and is not saved', async (t) => {
    const provider = boardProvider([['> One.\n'], ['> Two.\n'], ['> Three.\n']]);
    let release = Promise.withResolvers();
    const client = {
        warm() {},
        async speak(text, chunk) {
            if (['One.', 'Two.'].includes(text)) await release.promise;
            chunk(Buffer.from(text));
        },
        close() {},
    };
    // A fake clock: the test says when 1 s has passed.
    const timers = [];
    const boardClock = {
        setTimeout: (run) => (timers.push(run), run),
        clearTimeout: (run) => timers.includes(run) && timers.splice(timers.indexOf(run), 1),
    };
    const prompts = [];
    const words = ['Ah, hyphae.', 'Right, the branches.', 'Okay, spores.'];
    const fillers = async (tree, prompt) => (prompts.push(prompt), words[prompts.length - 1]);
    const { env, id, connect } = await setup(t, provider, {
        app: { speech: () => client, fillers, boardClock },
    });
    const board = connect();
    await opened(board.ws);
    // Every filler frame the board receives, which board.next would otherwise splice away.
    const played = [];
    board.ws.on('message', (data, binary) => {
        if (binary && data.subarray(1, 1 + data[0]).toString() === 'filler')
            played.push(data.subarray(1 + data[0]).toString());
    });
    const turn = async (question, slow) => {
        board.send({ type: 'ask', text: question });
        await board.next('state', (e) => e.state === 'thinking');
        const sentence = await board.next('sentence');
        if (!slow) await board.next('audio-end', (e) => e.id === sentence.id);
        timers.splice(0).forEach((run) => run());
        if (slow) {
            await board.next('audio-end', (e) => e.id === 'filler');
            release.resolve();
            release = Promise.withResolvers();
            await board.next('audio-end', (e) => e.id === sentence.id);
        }
        board.send({ type: 'progress', sentence: sentence.id, phase: 'start' });
        board.send({ type: 'progress', sentence: sentence.id, phase: 'end' });
        await board.next('state', (e) => e.state === 'idle');
    };
    await turn('Why?', true);
    await turn('And then?', true);
    await turn('Last?', false);
    assert.deepEqual(
        played,
        ['Ah, hyphae.', 'Right, the branches.'],
        'one filler per slow turn, none once audio has started',
    );
    assert.equal(prompts.length, 3, 'each turn writes its opening filler as it starts');
    assert.match(prompts[0], /"Why\?"[\s\S]*If the topic is clear/);
    assert.match(
        prompts[1],
        /Learner: "Why\?"\nYou: "One\."[\s\S]*Do not repeat your last words, "Ah, hyphae\."/,
    );
    assert.deepEqual(
        messages(env, id)
            .filter((m) => m.role === 'assistant')
            .map((m) => m.text),
        ['One.', 'Two.', 'Three.'],
        'fillers are not saved in the reply',
    );
});

test('board: a later sentence the board reports late gets a written connector that follows the last sentence, not saved', async (t) => {
    const provider = boardProvider([['> One.\n> Two.\n']]);
    const release = Promise.withResolvers();
    const client = {
        warm() {},
        async speak(text, chunk) {
            if (text === 'Two.') await release.promise;
            chunk(Buffer.from(text));
        },
        close() {},
    };
    // A clock that never fires: only the board's late reports bring fillers here.
    const boardClock = { setTimeout: () => null, clearTimeout() {} };
    const prompts = [];
    const fillers = async (tree, prompt) => (prompts.push(prompt), `And so ${prompts.length}`);
    const { env, id, connect } = await setup(t, provider, {
        app: { speech: () => client, fillers, boardClock },
    });
    const board = connect();
    await opened(board.ws);
    const played = [];
    board.ws.on('message', (data, binary) => {
        if (binary && data.subarray(1, 1 + data[0]).toString() === 'filler')
            played.push(data.subarray(1 + data[0]).toString());
    });
    board.send({ type: 'ask', text: 'Why?' });
    const one = await board.next('sentence');
    await board.next('audio-end', (e) => e.id === one.id);
    board.send({ type: 'progress', sentence: one.id, phase: 'start' });
    const two = await board.next('sentence');
    board.send({ type: 'progress', sentence: one.id, phase: 'end' });
    for (let i = 0; i < 2; i++) {
        board.send({ type: 'progress', sentence: two.id, phase: 'late' });
        await board.next('audio-end', (e) => e.id === 'filler');
    }
    release.resolve();
    await board.next('audio-end', (e) => e.id === two.id);
    board.send({ type: 'progress', sentence: two.id, phase: 'start' });
    board.send({ type: 'progress', sentence: two.id, phase: 'end' });
    await board.next('state', (e) => e.state === 'idle');
    // prompts[0] is the turn's opening filler, which never played: the first audio came at once.
    assert.deepEqual(played, ['And so 2', 'And so 3']);
    assert.match(prompts[1], /said so far in this reply .*"One\."[\s\S]*next sentence is "Two\."/);
    assert.deepEqual(
        messages(env, id)
            .filter((m) => m.role === 'assistant')
            .map((m) => m.text),
        ['One.\nTwo.'],
        'fillers are not saved in the reply',
    );
});

test('board: tutor tools show on the board and in the transcript; the sentence before a call is spoken at once, and a call with none gets a filler', async (t) => {
    const tool = (id, status) => ({
        type: 'tool',
        tool: {
            id,
            name: 'read_page',
            input: { url: 'https://example.com' },
            status,
            output: status === 'done' ? 'page text' : null,
            elapsed: 5,
        },
    });
    const provider = boardProvider([
        [
            '> One.\n> Let me read that page.',
            tool('t1', 'running'),
            tool('t1', 'done'),
            tool('t2', 'running'),
            tool('t2', 'done'),
            '> It says hi.\n> Done.\n',
        ],
    ]);
    const spoken = [];
    const client = {
        warm() {},
        async speak(text, chunk) {
            spoken.push(text);
            notify();
            chunk(Buffer.from(text));
        },
        close() {},
    };
    const prompts = [];
    const fillers = async (tree, prompt) => (prompts.push(prompt), 'Reading it now.');
    const boardClock = { setTimeout: () => null, clearTimeout() {} };
    const { env, id, connect } = await setup(t, provider, {
        app: { speech: () => client, fillers, boardClock },
    });
    const board = connect();
    await opened(board.ws);
    board.send({ type: 'ask', text: 'What does the page say?' });
    await until(() => board.events.filter((e) => e.type === 'sentence').length === 4);
    const { options } = provider.boards[0];
    assert.deepEqual(options.nativeTools, ['web_search', 'read_page'], 'as a chat turn gets them');
    assert.match(
        options.system,
        /Before each tool call, say two short spoken lines in your own words: what you are checking, and why it matters/,
    );
    assert.doesNotMatch(options.system, /Do not use tools/);
    const order = board.events
        .filter((e) => e.type === 'sentence' || e.type === 'tool')
        .map((e) => (e.type === 'tool' ? `${e.tool.id} ${e.tool.status}` : e.text));
    assert.deepEqual(order.slice(0, 3), ['One.', 'Let me read that page.', 't1 running']);
    const tools = board.events.filter((e) => e.type === 'tool');
    assert.ok(
        tools.every((e) => !('output' in e.tool)),
        'the board gets no tool output',
    );
    await until(() => played().length);
    assert.match(
        prompts.at(-1),
        /your read_page tool with .*example\.com/,
        'a call with no sentence',
    );
    const ids = board.events.filter((e) => e.type === 'sentence').map((e) => e.id);
    // Fillers share the fake voice: the opening one is voiced as the turn starts, even though it never plays.
    const said = () => spoken.filter((text) => text !== 'Reading it now.');
    for (const sentence of ids) board.send({ type: 'progress', sentence, phase: 'start' });
    await until(() => said().length === 3);
    assert.deepEqual(
        said(),
        ['One.', 'Let me read that page.', 'It says hi. Done.'],
        'the sentence before a call closes its group',
    );
    for (const sentence of ids) board.send({ type: 'progress', sentence, phase: 'end' });
    await board.next('state', (e) => e.state === 'idle');
    const reply = messages(env, id).at(-1);
    assert.deepEqual(
        env.store.toolCalls(reply.id).map((c) => [c.id, c.status]),
        [
            ['t1', 'done'],
            ['t2', 'done'],
        ],
    );
    function played() {
        return board.events.filter((e) => e.type === 'audio' && e.id === 'filler');
    }
});

test('board: while a tool the tutor announced runs, wait fillers play 1.5 s after the intent ends and after the first filler ends, two at most', async (t) => {
    const provider = boardProvider([
        [
            '> Let me check the docs.',
            { type: 'tool', tool: { id: 't1', name: 'web_search', input: {}, status: 'running' } },
        ],
    ]);
    const client = {
        warm() {},
        async speak(text, chunk) {
            chunk(Buffer.from(text));
            return [{ text: 'docs.', at: 900, end: 1200 }];
        },
        close() {},
    };
    const timers = [];
    const boardClock = {
        setTimeout: (run, ms) => (timers.push({ run, ms }), notify(), run),
        clearTimeout() {},
    };
    const prompts = [];
    const fillers = async (tree, prompt) => (
        prompts.push(prompt),
        notify(),
        `Line ${prompts.length}`
    );
    const { connect } = await setup(t, provider, {
        app: { speech: () => client, fillers, boardClock },
    });
    const board = connect();
    await opened(board.ws);
    await until(() => provider.boards[0]);
    provider.boards[0].hold = new Promise(() => {});
    board.send({ type: 'ask', text: 'How do dicts work?' });
    const sentence = await board.next('sentence');
    const end = await board.next('audio-end', (e) => e.id === sentence.id);
    assert.equal(end.spoken, 1200, 'the clip’s last word end, for the player’s pauses');
    await until(() => prompts.some((p) => /Your last words were/.test(p)));
    board.send({ type: 'progress', sentence: sentence.id, phase: 'start' });
    board.send({ type: 'progress', sentence: sentence.id, phase: 'end' });
    const waits = () => timers.filter((x) => x.ms === 1500);
    await until(() => waits().length === 1);
    waits()[0].run();
    await board.next('audio-end', (e) => e.id === 'filler');
    board.send({ type: 'progress', sentence: 'filler', phase: 'end' });
    await until(() => waits().length === 2);
    waits()[1].run();
    await board.next('audio-end', (e) => e.id === 'filler');
    board.send({ type: 'progress', sentence: 'filler', phase: 'end' });
    board.send({ type: 'leave' });
    await until(() => provider.boards[0].closed);
    assert.equal(waits().length, 2, 'two wait fillers at most');
    assert.match(prompts.at(-1), /"Let me check the docs\."[^\n]*do not restate this/);
    assert.match(prompts.at(-1), /Do not repeat your last words, "Line \d"/);
});

test('board: a Voice language other than English speaks, prompts and recognizes in it', async (t) => {
    const provider = boardProvider([]);
    const asked = { speech: [], hearing: [], downloaded: [] };
    const hearing = (progress, lang) => {
        asked.hearing.push(lang);
        return Promise.resolve({ detector: () => async () => 0, recognize: async () => '' });
    };
    hearing.downloaded = async (lang) => (asked.downloaded.push(lang), false);
    const client = { warm() {}, async speak() {}, close() {} };
    const { env, connect } = await setup(t, provider, {
        app: {
            speech: (lang) => (asked.speech.push(lang), client),
            hearing,
        },
    });
    const { csrf } = await (await env.get('/api/state')).json();
    const board = connect(`?csrf=${csrf}&lang=de`);
    await opened(board.ws);
    await until(() => provider.boards[0]);
    assert.match(
        provider.boards[0].options.system,
        /VOICE LANGUAGE: the learner speaks German\. Say every sentence and write every board label in German\./,
    );
    board.send({ type: 'mic', on: true });
    assert.equal((await board.next('mic')).status, 'on');
    assert.deepEqual(asked, { speech: ['de'], hearing: ['de'], downloaded: [] });

    // A language outside the voice table is English, with no language line in the prompt.
    const other = connect(`?csrf=${csrf}&lang=xx`);
    await opened(other.ws);
    await until(() => provider.boards[1]);
    assert.deepEqual(asked.speech, ['de', 'en']);
    assert.doesNotMatch(provider.boards[1].options.system, /VOICE LANGUAGE/);

    // Settings asks whether the language's speech models are on this computer.
    const status = await (await env.get('/api/settings/voice-models?lang=de')).json();
    assert.deepEqual([status, asked.downloaded], [{ downloaded: false, bytes: 0 }, ['de']]);
});
