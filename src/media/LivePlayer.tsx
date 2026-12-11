import { useEffect, useRef, useState } from 'react';
import { serverFetch } from '../serverAccess';

type LiveCuts = {
    palette: Record<string, string>;
    paletteRoles: Record<string, string>;
    trueColors?: Record<string, string>;
    pieces: string | null;
    exhibits?: { id: string; media: boolean }[];
    cuts: {
        engine: string;
        playable: boolean;
        code: string | null;
        // A clip's version: a fix's render replaces the draft's.
        clip?: number;
        timing: unknown;
        emphasis: unknown[];
    }[];
};

// Plays a pending video's ready cuts inside the opaque-origin player frame. The app fetches cut code, narration
// and clips from its own API and hands them over as data; the frame itself has no network.
// A saved video's cuts never change, so it fetches them once; a pending one polls for new cuts.
export default function LivePlayer({
    cuts,
    title,
    pending,
}: {
    cuts: string;
    title: string;
    pending: boolean;
}) {
    const frame = useRef<HTMLIFrameElement>(null);
    const [loaded, setLoaded] = useState(false);
    useEffect(() => {
        if (!loaded) return;
        let stopped = false,
            last = '';
        const base = cuts,
            blobs = new Map<string, Blob>();
        // key names the blob; path, when given, is where it is fetched from.
        const blob = async (key: string, path = key) => {
            if (blobs.has(key)) return;
            const response = await serverFetch(`${base}/${path}`);
            if (response.ok) blobs.set(key, await response.blob());
        };
        (async () => {
            while (!stopped) {
                try {
                    const response = await serverFetch(base);
                    if (response.ok) {
                        const data: LiveCuts = await response.json();
                        await Promise.all([
                            ...data.cuts.flatMap((cut, i) =>
                                !cut.playable
                                    ? []
                                    : [
                                          blob(`${i}/narration`),
                                          // A cut played from its clip arrives without code.
                                          ...(cut.code
                                              ? []
                                              : [blob(`${i}/clip@${cut.clip}`, `${i}/clip`)]),
                                      ],
                            ),
                            ...(data.exhibits ?? []).flatMap((e, i) =>
                                e.media ? [blob(`${i}/exhibit`)] : [],
                            ),
                        ]);
                        const key = JSON.stringify(data) + [...blobs.keys()].join();
                        if (!stopped && key !== last) {
                            last = key;
                            frame.current?.contentWindow?.postMessage(
                                {
                                    type: 'cuts',
                                    palette: data.palette,
                                    paletteRoles: data.paletteRoles,
                                    trueColors: data.trueColors,
                                    pieces: data.pieces,
                                    exhibits: (data.exhibits ?? []).map((e, i) => ({
                                        ...e,
                                        blob: blobs.get(`${i}/exhibit`),
                                    })),
                                    cuts: data.cuts.map((cut, i) => ({
                                        ...cut,
                                        audio: blobs.get(`${i}/narration`),
                                        clip: blobs.get(`${i}/clip@${cut.clip}`),
                                    })),
                                },
                                '*',
                            );
                        }
                        if (!pending) return;
                    }
                } catch {}
                await new Promise((resolve) => setTimeout(resolve, 1000));
            }
        })();
        return () => {
            stopped = true;
        };
    }, [loaded, cuts, pending]);
    return (
        <iframe
            ref={frame}
            className="video-frame video-live"
            src="/player.html"
            sandbox="allow-scripts"
            allowFullScreen
            title={`Live video: ${title}`}
            onLoad={() => setLoaded(true)}
        />
    );
}
