import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// The board's speech models, each from one pinned commit, their files checked against these SHA-256 hashes and sizes,
// and a recognizer's ONNX precision for each part. At Fast quality Moonshine base recognizes English and Whisper base
// every other Voice language; Accurate and Best use larger Whispers for every language; Silero detects voice
// (docs/board-spec.md).
export const MODELS = {
    'onnx-community/moonshine-base-ONNX': {
        revision: 'b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad',
        // The int8 encoder ends many clips before their first word, so an 11 s question came back empty; q8 does not.
        dtype: { encoder_model: 'q8', decoder_model_merged: 'int8' },
        files: {
            'config.json': [
                'fab7241d1e9fc6c2370c4c6dfb5da79bb54d67ed9ab6b507ac51d29d2abe01d1',
                922,
            ],
            'generation_config.json': [
                'f9b3f711b57be7def2e50a8942f64f36ee0a55fad5b84ff93a687b6c5bcc1d44',
                147,
            ],
            'preprocessor_config.json': [
                'fa43a7017ef85cd1d0fba0d9aae77c8adb16990ae6f11115631f41ec5d8aa679',
                128,
            ],
            'tokenizer.json': [
                '7b913404bdd039af4756783218af4440bc07fb7d6d8258d677e34f95b3ec416f',
                3761754,
            ],
            'tokenizer_config.json': [
                'edaee394565d428ea98a663ae7209cdcfeefc5585c42d7a570ff7c986df2cd15',
                135735,
            ],
            'onnx/encoder_model_quantized.onnx': [
                '1dd9ab0a7f987113d30affcba5a068d11c8f90fa0223caa3e491ade431ad9751',
                20513063,
            ],
            'onnx/decoder_model_merged_int8.onnx': [
                '45febab0347ffbe1326459e092ae20a2cfda10ca33ab018b3c299247284de61b',
                42427261,
            ],
        },
    },
    'onnx-community/whisper-base': {
        revision: '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
        dtype: { encoder_model: 'int8', decoder_model_merged: 'int8' },
        files: {
            'config.json': [
                'f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b',
                2243,
            ],
            'generation_config.json': [
                '61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0',
                3832,
            ],
            'preprocessor_config.json': [
                'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d',
                339,
            ],
            'tokenizer.json': [
                '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566',
                2480466,
            ],
            'tokenizer_config.json': [
                '2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573',
                282682,
            ],
            'onnx/encoder_model_int8.onnx': [
                'ca6177401f86a2c6b4dc5f7fc02fbca680678906bd0c22f6d89f0b80f124253f',
                23201297,
            ],
            'onnx/decoder_model_merged_int8.onnx': [
                'fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b',
                53693315,
            ],
        },
    },
    'onnx-community/whisper-small': {
        revision: '36050c46d777d46dc4b5f43f6d90574fc38f8732',
        dtype: { encoder_model: 'int8', decoder_model_merged: 'int8' },
        files: {
            'config.json': [
                '457854d452f17661e197d74aee12b8e74fb75ba30ebfaa7426d0d61ea1e08a18',
                2227,
            ],
            'generation_config.json': [
                'f538b28220c6a6d6f1af1458d4141cacb4ef4963df3de98a19490440c412ddf0',
                3893,
            ],
            'preprocessor_config.json': [
                'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d',
                339,
            ],
            'tokenizer.json': [
                '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566',
                2480466,
            ],
            'tokenizer_config.json': [
                '2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce',
                282683,
            ],
            'onnx/encoder_model_int8.onnx': [
                '2601c9eb2d345c5916d4576d36f663a7c96589740fb2273828c48c3fc2c7db75',
                92326127,
            ],
            'onnx/decoder_model_merged_int8.onnx': [
                'ec07c3cbb64172c39791e26ee870a65ac22b458c36722bfe2776b3dbf741e0c9',
                156750845,
            ],
        },
    },
    'onnx-community/whisper-large-v3-turbo': {
        revision: '360ebcde2559d60bb474678be3c1de9ef347d01a',
        dtype: { encoder_model: 'int8', decoder_model_merged: 'int8' },
        files: {
            'config.json': [
                '35cd83669f75bc2867f3b3a4461850392d5e308cd6ea951c3700539883c28df1',
                1332,
            ],
            'generation_config.json': [
                '16f95291d2f47c944d3c2b19390bba7965666555c1ea2a0bdc850d1fab45612f',
                3897,
            ],
            'preprocessor_config.json': [
                '7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711',
                340,
            ],
            'tokenizer.json': [
                '6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca',
                2480617,
            ],
            'tokenizer_config.json': [
                '844b642c73a91359722f47b35705f7174686df33d252695d8572cf9ac03a6389',
                282843,
            ],
            'onnx/encoder_model_int8.onnx': [
                'e44c0d5cfcc6ad283011602a738fa28dfa1ad7f7540c9503205479072a9cc1ef',
                644822094,
            ],
            'onnx/decoder_model_merged_int8.onnx': [
                '61481bd3be3a445d5a4b9070e8f8b2c6cc4fbbbbdc9f0e7ed048a132b8b84e0d',
                439936716,
            ],
        },
    },
    'onnx-community/silero-vad': {
        revision: 'e71cae966052b992a7eca6b17738916ce0eca4ec',
        files: {
            'onnx/model_int8.onnx': [
                '90b026c95f054d59d7bf79387b0ed93c8950f35a4d8b741cd78d4bb23a7d2776',
                639383,
            ],
        },
    },
};

const RATE = 16000;
// Silero reads 512 samples, 32 ms, at a time.
export const FRAME = 512;
// About 800 ms of silence ends a question, so a pause between phrases does not split it; under 160 ms of speech is a click, not a question.
const END_FRAMES = Math.ceil((0.8 * RATE) / FRAME);
const MIN_FRAMES = 5;
// Kept from before speech starts, so the first syllable is not clipped.
const LEAD_FRAMES = 3;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Streams one file, reporting each chunk's size.
async function fetchFile(url, chunk) {
    const response = await fetch(url, { redirect: 'follow' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const parts = [];
    for await (const part of response.body) {
        parts.push(part);
        chunk(part.length);
    }
    return Buffer.concat(parts);
}

// Puts every model file under root; a cached file is kept only while its hash matches.
// progress(loaded, total) follows the download in bytes; nothing cached means no download.
export async function speechFiles(root, progress, download = fetchFile, models = MODELS) {
    const all = Object.entries(models).flatMap(([model, { revision, files }]) =>
        Object.entries(files).map(([name, [hash, size]]) => ({
            model,
            revision,
            name,
            hash,
            size,
        })),
    );
    const total = all.reduce((sum, f) => sum + f.size, 0);
    let loaded = 0;
    for (const { model, revision, name, hash, size } of all) {
        const path = join(root, model, name);
        const cached = await readFile(path).catch(() => null);
        if (cached && sha256(cached) === hash) {
            loaded += size;
            continue;
        }
        const bytes = await download(
            `https://huggingface.co/${model}/resolve/${revision}/${name}`,
            (n) => progress((loaded += n), total),
        ).catch((error) => {
            throw new Error(`Speech model download failed (${name}): ${error.message}`);
        });
        if (sha256(bytes) !== hash)
            throw new Error(`Speech model file ${name} does not match its recorded hash.`);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        const part = `${path}.part-${randomUUID()}`;
        await writeFile(part, bytes);
        await rename(part, path).catch((error) =>
            rm(part, { force: true }).then(() => Promise.reject(error)),
        );
    }
    return root;
}

const VAD = 'onnx-community/silero-vad';
const MOONSHINE = 'onnx-community/moonshine-base-ONNX';
// Speech quality from Settings: Fast keeps the small models, the others trade download size and time for accuracy.
const LARGER = {
    accurate: 'onnx-community/whisper-small',
    best: 'onnx-community/whisper-large-v3-turbo',
};
export const SPEECH_QUALITIES = ['fast', ...Object.keys(LARGER)];
// The recognizer for a Voice language at a speech quality.
const recognizer = (lang, quality) =>
    Object.hasOwn(LARGER, quality)
        ? LARGER[quality]
        : lang === 'en'
          ? MOONSHINE
          : 'onnx-community/whisper-base';
const modelsFor = (asrModel) => ({ [asrModel]: MODELS[asrModel], [VAD]: MODELS[VAD] });

// The local ears: load(progress, lang, quality) resolves to { detector(), recognize(audio) } once the models for that
// Voice language and speech quality are ready; load.downloaded(lang, quality) says whether they are on this
// computer, by size, without hashing, and load.size(lang, quality) how many bytes they are.
// A detector scores one FRAME of 16 kHz audio for voice, 0 to 1, keeping its own state across frames.
// Loading is shared by every board; a failure is retried on the next load.
export function localHearing(dir, download) {
    const root = join(dir, 'models');
    const loads = new Map();
    const load = async (asrModel, listeners) => {
        await speechFiles(
            root,
            (loaded, total) => listeners.forEach((l) => l(loaded, total)),
            download,
            modelsFor(asrModel),
        );
        const { pipeline, AutoModel, Tensor, env } = await import('@huggingface/transformers');
        env.allowRemoteModels = false;
        env.localModelPath = root;
        env.useFSCache = false;
        const [vad, asr] = await Promise.all([
            AutoModel.from_pretrained(VAD, {
                config: { model_type: 'custom' },
                dtype: 'int8',
            }),
            pipeline('automatic-speech-recognition', asrModel, { dtype: MODELS[asrModel].dtype }),
        ]);
        const sr = new Tensor('int64', [BigInt(RATE)], []);
        return {
            detector() {
                let state = new Tensor('float32', new Float32Array(256), [2, 1, 128]);
                return async (frame) => {
                    const out = await vad({
                        input: new Tensor('float32', frame, [1, FRAME]),
                        sr,
                        state,
                    });
                    state = out.stateN;
                    return out.output.data[0];
                };
            },
            asr,
        };
    };
    const hearing = (progress, lang = 'en', quality = 'fast') => {
        const asrModel = recognizer(lang, quality);
        if (!loads.has(asrModel)) {
            const listeners = new Set();
            const loading = load(asrModel, listeners).catch((error) => {
                loads.delete(asrModel);
                throw error;
            });
            loads.set(asrModel, { loading, listeners });
        }
        const { loading, listeners } = loads.get(asrModel);
        listeners.add(progress);
        return loading
            .then(({ detector, asr }) => ({
                detector,
                // Whisper is told the language, so it neither guesses nor translates; it hears 30 s at a
                // time, and a push-to-talk question may run to 60 s.
                // Moonshine's default cap is 6 tokens per whole second, so 1.8 s of speech got 6 tokens and under 1 s none.
                recognize: async (audio) =>
                    (
                        await asr(
                            audio,
                            asrModel === MOONSHINE
                                ? { max_new_tokens: Math.ceil((audio.length / RATE) * 6) + 8 }
                                : { language: lang, task: 'transcribe', chunk_length_s: 30 },
                        )
                    ).text.trim(),
            }))
            .finally(() => listeners.delete(progress));
    };
    hearing.downloaded = async (lang, quality) => {
        for (const [model, { files }] of Object.entries(modelsFor(recognizer(lang, quality))))
            for (const [name, [, size]] of Object.entries(files)) {
                const found = await stat(join(root, model, name)).catch(() => null);
                if (found?.size !== size) return false;
            }
        return true;
    };
    hearing.size = (lang, quality) =>
        Object.values(modelsFor(recognizer(lang, quality)))
            .flatMap(({ files }) => Object.values(files))
            .reduce((sum, [, size]) => sum + size, 0);
    return hearing;
}

// Cuts a stream of scored frames into utterances: push(frame, speech) returns 'start' as speech begins,
// 'speech' once MIN_FRAMES of it are heard, then 'end' for a click or the utterance's audio once END_FRAMES of silence follow it, else nothing.
export function utterances() {
    let frames = [],
        voiced = 0,
        silent = 0;
    return {
        push(frame, speech) {
            if (!voiced) {
                frames = [...frames, frame].slice(-LEAD_FRAMES - 1);
                if (!speech) return;
                voiced = 1;
                silent = 0;
                return 'start';
            }
            frames.push(frame);
            if (speech) {
                silent = 0;
                return ++voiced === MIN_FRAMES ? 'speech' : undefined;
            }
            if (++silent < END_FRAMES) return;
            const heard = voiced >= MIN_FRAMES ? frames : null;
            frames = [];
            voiced = 0;
            if (!heard) return 'end';
            const audio = new Float32Array(heard.length * FRAME);
            heard.forEach((f, i) => audio.set(f, i * FRAME));
            return audio;
        },
    };
}
