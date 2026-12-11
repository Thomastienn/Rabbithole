import { readFileSync } from 'node:fs';
import { mkdir, rm, cp, access } from 'node:fs/promises';
import { join } from 'node:path';
import { edgeNarration } from './narration.mjs';
import {
    pieceNames,
    PLAN_INSTRUCTIONS,
    EXHIBITS_NOTE,
    CLIPS_NOTE,
    MAX_SOURCE,
} from './video-plan.mjs';
import { fetchExhibit, videoReferences, cutExhibits } from './exhibits.mjs';
import { detectClips } from './clips.mjs';
import { startCuts, startCut, makeCut, cutRows } from './video-cuts.mjs';
import { CUT_STATES, cutState, playable } from './cut-state.mjs';
import { mediaCall, raced } from './media-call.mjs';
import { planBuilder, PIECES_PLAN_NOTE } from './plan-calls.mjs';
import { drawPieces, embedded } from './video-pieces.mjs';
import { sandboxProcess, REPO } from './video-sandbox.mjs';
import { detectManim, videoBrowser } from './manim.mjs';
import { sandboxManim, checkManim } from './manim-cut.mjs';
import { cutEngines } from './cut-engines.mjs';
import { attemptWork, cutWork, cutAudio, readSaved, savedPlanning } from './video-workspace.mjs';
import { videoPalette } from './video-colors.mjs';

export const KIT = readFileSync(new URL('./video-kit.tsx', import.meta.url), 'utf8');
// The learner must name a video; the tutor's block alone never starts one.
export const asksForVideo = (text) =>
    !/\b(?:don['’]t|do not|never)\s+(?:\w+\s+){0,3}(?:make|create|generate|render|produce|show|give|animate)\b/i.test(
        text,
    ) &&
    /\b(?:make|create|generate|render|produce|show|give|want|need)\b[^.!?\n]{0,120}\b(?:video|animation|clip|movie)\b|\banimate\b|\b(?:video|animation|clip|movie)\s*,?\s+please\b/i.test(
        text,
    );

export function sandboxRender(workspace, output, signal, onProgress = () => {}, timeout) {
    const budget =
        timeout ??
        300000 +
            (JSON.parse(readFileSync(join(workspace, 'narration.json'), 'utf8')).durationInFrames /
                30) *
                30000;
    return sandboxProcess(
        workspace,
        [
            process.execPath,
            join(REPO, 'server/media/video-render.mjs'),
            workspace,
            output,
            join(REPO, 'node_modules'),
            videoBrowser(),
        ],
        signal,
        onProgress,
        budget,
    );
}

// Stills of a staged cut for its audit: server-chosen JPEG files inside the cut's private output.
export function sandboxSnapshot(workspace, stills, signal) {
    return sandboxProcess(
        workspace,
        [
            process.execPath,
            join(REPO, 'server/media/video-render.mjs'),
            workspace,
            '',
            join(REPO, 'node_modules'),
            videoBrowser(),
            JSON.stringify(stills),
        ],
        signal,
        () => {},
        300000 + stills.length * 30000,
    );
}

const OVERRUN = 'Video generation ran over two hours.';
const VIDEO_CALL = {
    role: 'video',
    bytes: MAX_SOURCE,
    overflow: 'Video composition exceeds 64 KiB.',
    incomplete: 'Video composition did not complete.',
    failed: (reason) => `Video provider failed: ${reason}`,
};

export const mediaPath = (dir, id) => join(dir, 'videos', `${id}.mp4`);

// The model call the pipeline asks, on one provider and selection; capable: the model calls tools natively.
// (instructions, input, { signal, stage, cut, onText, images, tools }): stage (plan, pieces, improve, audit, repair,
// fix or cut) and the cut it serves ride along for the usage meter; tools: { tools, mcp, runTool, textTools } for a
// call that reports through tool calls.
export const videoCall =
    (provider, selection, capable = false) =>
    (instructions, input, { tools, ...options }) =>
        mediaCall(provider, selection, VIDEO_CALL, {
            instructions,
            input,
            ...options,
            tools: tools && { ...tools, capable, reportsByTools: true },
        });

// Each kind's engine for one job ({ signal, stop, onWarning }): snapshot renders audit stills, manim is
// { detect, render, check? }.
export const videoEngines =
    ({
        snapshot = sandboxSnapshot,
        manim = { detect: detectManim, render: sandboxManim, check: checkManim },
    } = {}) =>
    (job) =>
        cutEngines({ snapshot, manim, ...job });

// The pipeline's one set of dependencies, passed as deps to every step; a missing one is the real thing.
// call and write: the smart and the chat model calls (videoCall); the chat model writes set pieces, cuts, repairs
// and fixes, the smart model plans and audits (ADR 0004). writerCapable: the chat model calls tools natively, so cut
// writers submit through submit_cut; readsImages: it reads images, so the set piece writer sees reference photos.
// engines(job): each kind's engine for this job (videoEngines). store, narrate(script, signal), and timeout: the
// clock's budget for the whole job in ms. embed: texts to look vectors, or null to save pieces without one; stills:
// renders saved or improved library pieces in the background. search: the SearXNG web search tool, with which the
// planner may name exhibits (ADR 0005); exhibit: the exhibit fetcher; clips: probes yt-dlp and ffmpeg, without which
// the planner gets no clip option. mcp: the MCP server tool calls reach. onPhase, onStage and onWarning report the
// learner's progress, log stages and warn.
const DEPS = {
    writerCapable: false,
    readsImages: false,
    engines: videoEngines(),
    narrate: edgeNarration,
    timeout: 7200000,
    embed: null,
    stills: () => {},
    search: null,
    exhibit: fetchExhibit,
    clips: detectClips,
    onPhase: () => {},
    onStage: () => {},
    onWarning: (warning) => console.warn(warning),
};

// The video pipeline, in order: the attempt's workspace and the cuts Retry keeps, then the plan, streamed: reference
// photos and set pieces start at the first cut, and each cut, once the next one or the plan's finish arrives, gets
// its engine and exhibits and is written, narrated and audited while the planner goes on; then the finished video.
// job: { dir, artifact, previous, signal }; deps: see DEPS.
export async function generateVideo({ dir, artifact, previous, signal }, given) {
    const deps = {
        ...DEPS,
        ...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)),
    };
    const workspace = attemptWork(dir, artifact.id, artifact.attempt);
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const wait = (promise, budget, message) => raced(controller, promise, budget, message);
    // Calls stop only when the model stalls (the providers' idle limit); this guards against a runaway loop.
    const deadline = Date.now() + deps.timeout;
    const overrun = (promise) => wait(promise, Math.max(1, deadline - Date.now()), OVERRUN);
    // Every model call of this job stops with the job and at its deadline.
    for (const role of ['call', 'write']) {
        const model = deps[role];
        deps[role] = (instructions, input, options) =>
            overrun(model(instructions, input, { ...options, signal: controller.signal }));
    }
    const video = {
        dir,
        artifact,
        previous,
        workspace,
        kit: KIT,
        signal: controller.signal,
        stop: (error) => controller.abort(error),
        wait,
        // Read once per job, so a Retry takes the mode set when it starts.
        saving: deps.store.videoMode() === 'saving',
    };
    // Work started while the plan streams in; the first failure stops the job.
    const work = [];
    const track = (promise) => {
        const tracked = promise.catch((error) => {
            video.stop(error);
            throw error;
        });
        tracked.catch(() => {});
        work.push(tracked);
        return tracked;
    };
    let published = false;
    try {
        controller.signal.throwIfAborted();
        await mkdir(join(workspace, 'out'), { recursive: true, mode: 0o700 });
        await mkdir(join(workspace, 'tmp'), { recursive: true, mode: 0o700 });
        const prior = previous?.source ? readSaved(previous.source) : null;
        // A plan the earlier attempt finished is used as is; an unfinished one is continued from its saved calls.
        const done = prior?.plan && !prior.planning;
        const kept = prior?.plan ? await keptCuts(video, prior) : [];
        const carried = prior?.plan ? { ...prior, cuts: kept } : {};
        // This attempt saves what it carries over at once, so a second early failure keeps it too.
        if (prior?.plan) save(video, deps, carried);
        const searching =
            !done &&
            !!deps.search &&
            deps.store.tutorTools().web_search !== false &&
            (await deps.search.ready({ signal: controller.signal }));
        const clipping = searching && deps.clips();
        const kinds = deps.engines({
            signal: controller.signal,
            stop: video.stop,
            onWarning: deps.onWarning,
        });
        // An engine that cannot run here stops a Retry before its kept cuts are saved over.
        prior?.plan?.cuts.forEach((c) => kinds[c.engine].ready());
        const from = prior?.plan && attemptWork(dir, artifact.id, previous.attempt);
        const options = {
            fetch: (planned) =>
                deps.exhibit(planned, {
                    search: deps.search,
                    signal: controller.signal,
                    clips: clipping,
                    tmp: join(workspace, 'tmp'),
                }),
            workspace,
            signal: controller.signal,
            wait: overrun,
            onWarning: deps.onWarning,
            credit: (resource) => deps.store.addResource(artifact.conversation, resource),
        };
        // The brief is complete at the first cut: the live data starts. A new plan takes the app theme the video
        // was asked in; a Retry keeps its plan's, so kept cuts still match.
        const brief = (plan, solid) => {
            video.plan = plan;
            plan.styleBrief.palette =
                prior?.plan?.styleBrief.palette || videoPalette(JSON.parse(artifact.input).theme);
            video.solid = solid;
            Object.assign(video, { engines: [], exhibits: [], references: [], names: [] });
            video.data = { plan, cuts: startCuts(video) };
            progress(video, deps);
        };
        // A new cut: the first whose engine draws pictures starts reference photos, then set pieces.
        const added = (i) => {
            const { plan, data } = video;
            if (video.drawing || !kinds[plan.cuts[i].engine].pictures) return;
            video.names = pieceNames(plan);
            if (video.names.length) data.pieces = prior?.pieces ?? null;
            video.drawing = track(
                videoReferences({
                    plan,
                    prior,
                    from,
                    // Saving mode fetches no reference photos; exhibits stay.
                    searching: searching && !video.saving,
                    ...options,
                }).then((references) => {
                    // Nor shows the ones a Retry would keep.
                    video.references = video.saving ? [] : references;
                    if (video.references.length) data.references = video.references;
                    return drawPieces(video, deps);
                }),
            );
        };
        // A final cut: its engine, chosen once (one that cannot run here stops the video), its exhibits, then the
        // cut is made, after the set pieces if it draws them.
        const release = (i) => {
            const { plan, data } = video;
            const engine = kinds[plan.cuts[i].engine];
            engine.ready();
            video.engines[i] = engine;
            startCut(video, kept);
            video.persist();
            track(
                (async () => {
                    const exhibits = await cutExhibits({ plan, cut: i, prior, ...options });
                    if (exhibits.length) {
                        video.exhibits.push(...exhibits);
                        data.exhibits = video.exhibits;
                        video.persist();
                    }
                    if (engine.pictures) await video.drawing;
                    await makeCut(video, i, deps);
                })(),
            );
        };
        // Each accepted plan call; never throws into the planner, a failure stops the job instead.
        const onCall = (calls, builder) => {
            try {
                const { name } = calls.at(-1),
                    cuts = builder.plan().cuts.length;
                if (name === 'add_cut' && cuts === 1) brief(builder.plan(), builder.threeD());
                if (!video.data) return save(video, deps, { ...carried, planning: calls });
                const finished = name === 'finish_video';
                if (finished) delete video.data.planning;
                else video.data.planning = calls;
                if (name === 'add_cut') added(cuts - 1);
                video.persist();
                if (name === 'add_cut' && cuts > 1) release(cuts - 2);
                // The count is known once the last cut is in the list, so no report has fewer rows than it.
                video.planned ||= finished;
                if (finished) release(cuts - 1);
            } catch (error) {
                video.stop(error);
            }
        };
        if (done) {
            brief(prior.plan);
            prior.plan.cuts.forEach((_, i) => {
                added(i);
                video.planned = i === prior.plan.cuts.length - 1;
                release(i);
            });
        } else
            await planVideo(
                video,
                deps,
                searching,
                clipping,
                savedPlanning(previous?.source),
                onCall,
            );
        controller.signal.throwIfAborted();
        deps.onStage('cuts', { cuts: video.plan.cuts.length });
        await Promise.all(work);
        // Piece improvements run alongside the last audits and never fail the video.
        await Promise.all(video.improving);
        const ready = finish(video, deps);
        published = true;
        deps.onStage('saved');
        return ready;
    } catch (error) {
        // Siblings fail with AbortError once one piece of work stops the job; report the first real cause.
        const cause = (controller.signal.aborted && controller.signal.reason) || error;
        controller.abort(cause);
        await Promise.allSettled(work);
        throw cause.code ? new Error('Video could not be generated.') : cause;
    } finally {
        signal.removeEventListener('abort', cancel);
        // Keep private code and timing; discard bundles, temporary clips, and audio of canceled attempts.
        // A failed or interrupted (app stopped) attempt keeps its audio so Retry can reuse the narration.
        const owner = deps.store.artifact(artifact.conversation, artifact.id);
        const canceled =
            !published &&
            signal.aborted &&
            (owner?.attempt !== artifact.attempt || owner.status === 'canceled');
        const count = video.cuts?.length ?? 0;
        await Promise.all(
            [workspace, ...Array.from({ length: count }, (_, i) => cutWork(workspace, i))].flatMap(
                (folder) =>
                    [
                        'bundle',
                        'tmp',
                        'out',
                        ...(canceled ? ['public', 'narration.json'] : []),
                        '.remotion',
                    ].map((name) => rm(join(folder, name), { recursive: true, force: true })),
            ),
        );
    }
}

// The previous attempt's cuts for Retry. Copy, never share, the old cut folder; timing counts only if its audio
// came along.
async function keptCuts({ dir, artifact, previous, workspace }, prior) {
    const kept = [];
    for (const [i, cut] of prior.cuts.entries()) {
        const from = cutWork(attemptWork(dir, artifact.id, previous.attempt), i),
            to = cutWork(workspace, i);
        const timing =
            cut.timing &&
            (await cp(from, to, { recursive: true })
                .then(() => access(cutAudio(to)))
                .then(
                    () => cut.timing,
                    () => rm(to, { recursive: true, force: true }).then(() => null),
                ));
        kept.push({ ...cut, timing });
    }
    return kept;
}

// The attempt's live data; a job that no longer owns its row stops.
function save({ artifact, stop }, { store }, data) {
    if (!store.videoData(artifact.conversation, artifact.id, artifact.attempt, data))
        stop(new Error('Video job no longer owns this output.'));
}

const PARTIAL_PLAN_NOTE =
    '\npartialPlan in the task is the plan so far, from your accepted calls of an earlier attempt. Do not repeat them: add only what is missing through the tools and end with finish_video.';
const CURRENT_PLAN_NOTE =
    '\ncurrentPlan in the task is the plan of the video the learner has now. Plan the whole new version from it through the tools.';

// The smart model builds the plan through calls; one stop without a valid finish gets a retry with the problem that
// keeps the accepted calls, so cuts already started stay valid. With saved pieces and an embedder, the planner looks
// up the nearest pieces by name and role before each look. onCall(calls, builder) gets every accepted call as it
// arrives; seed: an earlier attempt's saved calls, which run again before the planner is asked to continue.
async function planVideo(video, deps, searching, clipping, seed, onCall) {
    const { artifact, signal } = video;
    const pieces =
        deps.embed && deps.store.hasPieces()
            ? async (query) => {
                  try {
                      const [vector] = await embedded([query], deps, signal);
                      return vector ? deps.store.nearestPieces(vector) : [];
                  } catch (error) {
                      signal.throwIfAborted();
                      deps.onWarning(`WARN video piece library unavailable: ${error.message}`);
                      return [];
                  }
              }
            : null;
    const input = JSON.parse(artifact.input);
    // A new version plans from the one it replaced, now in the previous slot.
    const currentPlan =
        input.differentVersion && artifact.previous
            ? readSaved(JSON.parse(artifact.previous).source)?.plan
            : undefined;
    let accepted = 0;
    const builder = planBuilder({
        exhibits: searching,
        clips: !!clipping?.ready,
        pieces,
        onCall: (calls) => {
            accepted = calls.length;
            onCall(calls, builder);
        },
    });
    // Planning reports stop once cuts are being made, whose reports take over.
    const planning = (characters) =>
        video.data || deps.onPhase('planning', undefined, { characters });
    const planned = async (note = '') => {
        const partialPlan = accepted ? builder.plan() : undefined;
        let characters = 0;
        const answer = await deps.call(
            PLAN_INSTRUCTIONS +
                (searching ? EXHIBITS_NOTE : '') +
                (clipping?.ready ? CLIPS_NOTE : '') +
                (pieces ? PIECES_PLAN_NOTE : '') +
                (currentPlan ? CURRENT_PLAN_NOTE : '') +
                (partialPlan ? PARTIAL_PLAN_NOTE : '') +
                (input.instruction
                    ? '\nUse the instruction field in the task for the changes the learner asks for.'
                    : input.differentVersion
                      ? '\nCreate a different version: take a different approach than the previous version while explaining the same request.'
                      : '') +
                note,
            currentPlan || partialPlan
                ? JSON.stringify({ ...input, currentPlan, partialPlan })
                : artifact.input,
            {
                stage: 'plan',
                onText: planning,
                tools: {
                    tools: builder.tools,
                    textTools: builder.textTools,
                    mcp: deps.mcp,
                    runTool: (name, input) => {
                        const result = builder.run(name, input);
                        characters += JSON.stringify(input).length;
                        planning(characters);
                        return result;
                    },
                },
            },
        );
        builder.read(answer);
    };
    // A saved plan whose finish_video was accepted needs no model call.
    await builder.seed(seed ?? []);
    if (builder.problem()) await planned();
    if (builder.problem())
        await planned(
            `\nYour previous attempt stopped without a valid finish: ${builder.problem()}. ${accepted ? 'Continue from partialPlan' : 'Plan the whole video'} through the tools and end with finish_video.`,
        );
    if (builder.problem()) throw new Error(`Video plan is incomplete: ${builder.problem()}.`);
}

// Saving and progress: video.persist saves the live data and reports the phase from real cut state; cuts 1 and 2
// (every cut when there are two or fewer) decide when playback can start, so the learner rarely waits at the first
// join; saving needs every cut playable. video.onDrawing reports set piece drawing. The cut count is reported once
// the plan is finished; until then the cut list grows.
function progress(video, deps) {
    const { plan, artifact, signal, data } = video,
        count = () => (video.planned ? plan.cuts.length : undefined);
    let writtenCuts = 0,
        narratedCuts = 0,
        playableStage = false,
        live,
        drawing;
    const report = () => {
        // Per-cut rows and set piece drawing ride along with every phase report.
        const say = (phase, progress, detail) =>
            deps.onPhase(phase, progress, {
                ...detail,
                cutRows: cutRows(live.cuts, plan),
                ...(live.pieces === null && drawing && { drawing }),
            });
        const ready = live.cuts.filter(playable).length;
        if (live.pieces === null) return say('pieces');
        const waiting = live.cuts.slice(0, 2).find((c) => !playable(c));
        const phase = waiting && CUT_STATES[cutState(waiting)].phase;
        // The player opens only once the plan is finished, so it knows where the video ends.
        if (phase === 'writing' || (!waiting && !video.planned))
            return say('writing', undefined, {
                cut: live.cuts.filter((c) => c.code).length,
                cuts: count(),
            });
        if (phase === 'auditing')
            return say(phase, undefined, {
                cut: live.cuts.filter((c) => c.audited).length,
                cuts: count(),
            });
        // A failed cut reports no phase; its rows still update.
        if (waiting) return say(phase);
        if (!playableStage) deps.onStage('playable', { cut: ready, cuts: count() });
        playableStage = true;
        say('playable', undefined, { cut: ready, cuts: count() });
    };
    video.onDrawing = (value) => {
        drawing = value;
        if (live) report();
    };
    video.persist = () => {
        signal.throwIfAborted();
        const written = data.cuts.filter((c) => c.status === 'written').length;
        if (written > writtenCuts) deps.onStage('cuts written', { cut: written, cuts: count() });
        writtenCuts = Math.max(writtenCuts, written);
        const narrated = data.cuts.filter((c) => c.timing).length;
        if (narrated > narratedCuts) deps.onStage('narration', { cut: narrated, cuts: count() });
        narratedCuts = Math.max(narratedCuts, narrated);
        if (!deps.store.videoData(artifact.conversation, artifact.id, artifact.attempt, data))
            throw new Error('Video job no longer owns this output.');
        live = data;
        report();
    };
}

// The saved video is its playable cuts; an MP4 is rendered only when the learner exports it.
function finish({ plan, artifact, signal, cuts }, { store, onPhase }) {
    onPhase('saving');
    const owner = store.artifact(artifact.conversation, artifact.id);
    if (owner?.attempt !== artifact.attempt || owner.status !== 'pending' || signal.aborted)
        throw new Error('Video job no longer owns this output.');
    let ready;
    try {
        ready = store.finishVideo(artifact.conversation, artifact.id, artifact.attempt, {
            title: plan.title,
            description: plan.description,
            duration: cuts.reduce((n, c) => n + c.timing.durationInFrames, 0) / 30,
        });
    } catch {}
    if (ready?.status !== 'ready') throw new Error('Video could not be saved.');
    return ready;
}
