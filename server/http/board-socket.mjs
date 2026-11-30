import http from 'node:http';
import { WebSocketServer } from 'ws';
import { boardSession } from '../board/session.mjs';
import { VOICES } from '../board/speech.mjs';
import { SPEECH_QUALITIES } from '../board/hearing.mjs';

// One WebSocket per open board at /api/trees/<id>/board (docs/board-spec.md); chat replies stay on server-sent events.
export function boardSockets(ctx, server) {
    // A question's files come base64 in its ask message: chat's 50 MB upload cap, plus a third for the encoding.
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 70 * 1024 * 1024 });
    server.on('upgrade', (req, socket, head) => {
        socket.on('error', () => {});
        const refuse = (status) =>
            socket.end(
                `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`,
            );
        const origin = ctx.origin();
        const url = URL.parse(req.url, origin);
        const id = url?.pathname.match(/^\/api\/trees\/([^/]+)\/board$/)?.[1];
        if (!id || ctx.stopping) return refuse(404);
        // A socket opens the board like a POST would: from this app's own page, with its CSRF token in the address.
        if (
            req.headers.host !== new URL(origin).host ||
            req.headers.origin !== origin ||
            url.searchParams.get('csrf') !== ctx.csrf
        )
            return refuse(403);
        if (!ctx.store.header(id)) return refuse(404);
        // The board's Voice language from Settings, English unless it names one in the voice table.
        const lang = Object.hasOwn(VOICES, url.searchParams.get('lang'))
            ? url.searchParams.get('lang')
            : 'en';
        const checkIns = ['off', 'often'].includes(url.searchParams.get('check-ins'))
            ? url.searchParams.get('check-ins')
            : 'sometimes';
        const quality = SPEECH_QUALITIES.includes(url.searchParams.get('stt'))
            ? url.searchParams.get('stt')
            : 'fast';
        sockets.handleUpgrade(req, socket, head, (ws) =>
            boardSession(
                ctx,
                id,
                ws,
                lang,
                url.searchParams.get('mode') === 'guided',
                checkIns,
                quality,
            ),
        );
    });
}
