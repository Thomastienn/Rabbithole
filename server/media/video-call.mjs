import { MAX_SOURCE } from './video-plan.mjs';
import { mediaCall } from './media-call.mjs';

const VIDEO_CALL = {
    role: 'video',
    bytes: MAX_SOURCE,
    overflow: 'Video composition exceeds 64 KiB.',
    incomplete: 'Video composition did not complete.',
    failed: (reason) => `Video provider failed: ${reason}`,
};
// A plan grows with the video, as text calls or as text beside native ones, so only a runaway one is stopped.
const PLAN_CALL = {
    ...VIDEO_CALL,
    bytes: 4 * MAX_SOURCE,
    items: 512,
    overflow: VIDEO_CALL.incomplete,
};

// The model call the pipeline asks, on one provider and selection; capable: the model calls tools natively.
// (instructions, input, { signal, stage, cut, onText, images, tools }): stage (plan, pieces, improve, audit, repair,
// fix or cut) and the cut it serves ride along for the usage meter; tools: { tools, mcp, runTool, textTools } for a
// call that reports through tool calls.
export const videoCall =
    (provider, selection, capable = false) =>
    (instructions, input, { tools, ...options }) =>
        mediaCall(provider, selection, options.stage === 'plan' ? PLAN_CALL : VIDEO_CALL, {
            instructions,
            input,
            ...options,
            tools: tools && { ...tools, capable, reportsByTools: true },
        });
