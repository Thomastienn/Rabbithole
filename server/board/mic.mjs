import { formatLog, errorCause } from '../log.mjs';
import { FRAME, utterances } from './hearing.mjs';

const SPEECH_FAILED =
    "The speech model didn't download. Check your connection, then press the mic to try again.";
const SPEECH_UNAVAILABLE = 'Voice questions are unavailable here, so type your question.';
const NOT_HEARD = "I didn't catch that. Hold the mic and say it again.";
// Goes before a spoken question in the prompt only; the saved and shown question is what was heard.
export const SPOKEN =
    "(Transcribed from the learner's speech, so words may be misheard: read it for the meaning they intended.)\n\n";

// A board session's mic: off as the board opens; on once the learner asks for it and the speech models are ready.
// It listens while the tutor thinks or speaks (busy): about 150 ms of speech cuts the tutor off.
// The tutor's own voice from the speakers is left to the browser's echo cancellation (src/board/mic.ts).
// Push-to-talk: hold(true) stops the tutor and keeps the audio that follows, without voice detection;
// hold(false) asks what was said. The browser sends audio only while held then.
// While held, the audio so far is recognized about once a second, one pass at a time, and sent as
// { type: 'partial', text }, so the learner sees their words as they speak.
// lang is the board's Voice language, which picks the recognizer (server/board/hearing.mjs).
export function boardMic(hearing, lang, { send, log, ask, stop, busy, closed }) {
    let ears = null,
        mic = null,
        scoring = Promise.resolve(),
        held = null,
        heldSamples = 0,
        guessedAt = 0,
        guessing = null,
        kept = null,
        rest = new Float32Array(0);
    const on = async () => {
        if (mic) return send({ type: 'mic', status: 'on' });
        if (!hearing) {
            send({ type: 'notice', notice: SPEECH_UNAVAILABLE });
            return send({ type: 'mic', status: 'off' });
        }
        const asked = (ears = {});
        try {
            const models = await hearing((loaded, total) => {
                if (ears === asked) send({ type: 'mic', status: 'loading', loaded, total });
            }, lang);
            if (ears !== asked || closed()) return;
            mic = { models, score: models.detector(), cut: utterances() };
            send({ type: 'mic', status: 'on' });
            // A hold let go while the models loaded is asked now.
            const said = kept;
            kept = null;
            if (said) void hear(mic, said, true);
        } catch (error) {
            if (ears !== asked) return;
            ears = held = kept = null;
            log(formatLog('warn', 'board', 'speech model failed', { cause: errorCause(error) }));
            send({ type: 'notice', notice: SPEECH_FAILED });
            send({ type: 'mic', status: 'off' });
        }
    };
    const off = () => {
        ears = mic = held = kept = null;
        rest = new Float32Array(0);
        send({ type: 'mic', status: 'off' });
    };
    // A hold that comes back empty says so; hands-free, an empty result is noise the detector let through.
    const hear = async (current, said, held = false) => {
        // One recognition at a time: the last partial finishes first.
        await guessing;
        const text = await current.models.recognize(said).catch((error) => {
            log(formatLog('warn', 'board', 'recognition failed', { cause: errorCause(error) }));
            return '';
        });
        if (mic !== current || closed()) return;
        if (!text) {
            if (!held) return;
            log(formatLog('info', 'board', 'heard nothing', { seconds: said.length / 16000 }));
            return send({ type: 'notice', notice: NOT_HEARD });
        }
        // A question typed during recognition already started a turn; this one must not cut it.
        if (busy()) return;
        send({ type: 'heard', text });
        ask(text);
    };
    const joined = (parts, length) => {
        const all = new Float32Array(length);
        parts.reduce((at, s) => (all.set(s, at), at + s.length), 0);
        return all;
    };
    // A partial is dropped once its hold is let go, so it never replaces the question sent.
    const guess = (current, hold) => {
        guessedAt = heldSamples;
        guessing = current.models
            .recognize(joined(hold, heldSamples))
            .then(
                (text) =>
                    text && held === hold && mic === current && send({ type: 'partial', text }),
                () => {},
            )
            .finally(() => (guessing = null));
    };
    // Held audio never meets voice detection, even while the last question is still recognized.
    const hold = (down) => {
        const current = mic;
        // While the models load (ears, no mic yet) a hold still keeps its audio, asked once they are ready.
        if (!current && !ears) return;
        if (down) {
            if (held) return;
            held = [];
            heldSamples = guessedAt = 0;
            send({ type: 'hearing', on: true });
            if (busy()) stop(busy());
            return;
        }
        if (!held) return;
        const said = joined(held, heldSamples);
        held = null;
        send({ type: 'hearing', on: false });
        if (!said.length) return;
        if (current) return void hear(current, said, true);
        // A second hold while the models load joins the first, so neither is lost.
        if (!kept) return void (kept = said);
        const both = new Float32Array(kept.length + said.length);
        both.set(kept);
        both.set(said, kept.length);
        kept = both;
    };
    // Mic audio: 16 kHz mono float32 samples, cut into Silero frames and scored one at a time.
    const listen = (samples) => {
        // A hold keeps at most a minute of speech.
        if (held) {
            if (heldSamples + samples.length > 60 * 16000) return;
            heldSamples += samples.length;
            held.push(samples.slice());
            if (mic && !guessing && heldSamples - guessedAt >= 16000) guess(mic, held);
            return;
        }
        const current = mic;
        if (!current) return;
        // Audio heard during recognition queues behind it on scoring, so the rest of a sentence is not lost.
        const all = new Float32Array(rest.length + samples.length);
        all.set(rest);
        all.set(samples, rest.length);
        let at = 0;
        for (; at + FRAME <= all.length; at += FRAME) {
            const frame = all.slice(at, at + FRAME);
            scoring = scoring
                .then(async () => {
                    if (mic !== current) return;
                    const said = current.cut.push(frame, (await current.score(frame)) > 0.5);
                    if (said === 'start') return send({ type: 'hearing', on: true });
                    if (said === 'speech') return busy() && stop(busy());
                    if (!said) return;
                    send({ type: 'hearing', on: false });
                    if (said !== 'end') await hear(current, said);
                })
                .catch((error) => {
                    log(
                        formatLog('warn', 'board', 'voice detection failed', {
                            cause: errorCause(error),
                        }),
                    );
                });
        }
        rest = all.slice(at);
    };
    // Only whole float32 samples, at most a second at a time.
    const audio = (data) => {
        if (data.length % 4 || data.length > 16000 * 4) return;
        const bytes = new Uint8Array(data);
        listen(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4));
    };
    // A new speech quality from Settings: a mic that is on or loading loads the new models; a hold meanwhile waits for them.
    const reload = () => {
        if (!ears) return;
        mic = null;
        rest = new Float32Array(0);
        void on();
    };
    return { on, off, audio, hold, reload };
}
