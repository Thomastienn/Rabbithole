import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../server/store.mjs';
import { createApp } from '../../server/app.mjs';
import { edgeVoices } from '../../server/board/speech.mjs';

const LIST = [
    {
        ShortName: 'en-US-AriaNeural',
        DisplayName: 'Aria',
        LocaleName: 'English (United States)',
        Gender: 'Female',
        Locale: 'en-US',
    },
    {
        ShortName: 'en-GB-RyanNeural',
        DisplayName: 'Ryan',
        LocaleName: 'English (United Kingdom)',
        Gender: 'Male',
        Locale: 'en-GB',
    },
    {
        ShortName: 'de-DE-KatjaNeural',
        DisplayName: 'Katja',
        LocaleName: 'German (Germany)',
        Gender: 'Female',
        Locale: 'de-DE',
    },
];

// A stand-in for the Edge client that counts its calls.
function fakeClient() {
    const client = { lists: 0, spoken: [] };
    client.getVoices = async () => (client.lists++, LIST);
    client.generate = async (text, voice) => (
        client.spoken.push([text, voice]),
        { audio: new Uint8Array([1, 2, 3]) }
    );
    return client;
}

test('voice settings list a Voice language’s Edge voices, play samples and save only a listed voice', async (t) => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), 'tt-voices-')), 'trees.sqlite'));
    const client = fakeClient();
    const app = createApp({
        store,
        auth: { status: () => ({ connected: false }) },
        log: () => {},
        voices: edgeVoices(client),
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        await app.stop();
        store.close();
    });
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    const { csrf } = await (await fetch(`${origin}/api/state`)).json();
    const save = (body) =>
        fetch(`${origin}/api/settings/voices`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Rabbithole-CSRF': csrf },
            body: JSON.stringify(body),
        });

    const english = await (await fetch(`${origin}/api/settings/voices?lang=en`)).json();
    assert.equal(english.voice, 'en-US-AriaNeural', 'the default until one is chosen');
    assert.deepEqual(
        english.voices.map((v) => v.name),
        ['en-US-AriaNeural', 'en-GB-RyanNeural'],
    );
    assert.deepEqual(english.voices[1], {
        name: 'en-GB-RyanNeural',
        label: 'Ryan',
        locale: 'English (United Kingdom)',
        gender: 'Male',
    });
    assert.equal((await fetch(`${origin}/api/settings/voices?lang=xx`)).status, 400);

    const sample = await fetch(`${origin}/api/settings/voice-sample?voice=de-DE-KatjaNeural`);
    assert.equal(sample.headers.get('content-type'), 'audio/mpeg');
    assert.deepEqual([...new Uint8Array(await sample.arrayBuffer())], [1, 2, 3]);
    await fetch(`${origin}/api/settings/voice-sample?voice=de-DE-KatjaNeural`);
    assert.deepEqual(
        client.spoken,
        [['Hallo, ich bin dein Tutor. Lass uns das gemeinsam herausfinden.', 'de-DE-KatjaNeural']],
        'a sample is made once, in its language',
    );
    assert.equal(client.lists, 1, 'the voice list is fetched once');
    assert.equal(
        (
            await fetch(
                `${origin}/api/settings/voice-sample?voice=${encodeURIComponent('en-US-Aria"/>')}`,
            )
        ).status,
        400,
    );
    assert.equal(store.voice('en'), null, 'a sample chooses nothing');

    // Only a voice listed for that language is saved; anything else would reach the speech service.
    for (const bad of [
        { lang: 'en', voice: 'de-DE-KatjaNeural' },
        { lang: 'en', voice: 'en-US-Nobody"/><x' },
        { lang: ['en'], voice: 'en-GB-RyanNeural' },
        { lang: 'xx', voice: 'en-GB-RyanNeural' },
    ])
        assert.equal((await save(bad)).status, 400, JSON.stringify(bad));
    assert.deepEqual(await (await save({ lang: 'en', voice: 'en-GB-RyanNeural' })).json(), {
        voice: 'en-GB-RyanNeural',
    });
    assert.equal(store.voice('en'), 'en-GB-RyanNeural');
    assert.equal(store.voice('de'), null, 'each Voice language keeps its own voice');
    assert.equal(
        (await (await fetch(`${origin}/api/settings/voices?lang=en`)).json()).voice,
        'en-GB-RyanNeural',
    );
});

test('voice settings report an unreachable voice service and fetch the list again next time', async (t) => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), 'tt-voices-off-')), 'trees.sqlite'));
    const client = fakeClient();
    let offline = true;
    const getVoices = client.getVoices;
    client.getVoices = async () => {
        if (offline) throw new Error('offline');
        return getVoices();
    };
    const app = createApp({
        store,
        auth: { status: () => ({ connected: false }) },
        log: () => {},
        voices: edgeVoices(client),
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        await app.stop();
        store.close();
    });
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    const down = await fetch(`${origin}/api/settings/voices?lang=en`);
    assert.equal(down.status, 502);
    assert.match((await down.json()).error, /Check your connection/);
    offline = false;
    assert.equal((await fetch(`${origin}/api/settings/voices?lang=en`)).status, 200);
});
