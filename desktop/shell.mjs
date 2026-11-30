import { cpSync, existsSync, readdirSync, renameSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve, win32 } from 'node:path';

// The shell's decisions, free of Electron so node --test checks them without opening a window.

// The server prints `Rabbithole: <url>` once it listens on loopback.
export function serverUrl(line) {
    return /^Rabbithole: (http:\/\/127\.0\.0\.1:\d+)$/.exec(line.trimEnd())?.[1] ?? null;
}

// The window stays on the server's origin; other web links go to the default browser and other schemes nowhere.
export function navigation(url, origin) {
    let target;
    try {
        target = new URL(url);
    } catch {
        return 'refuse';
    }
    if (target.origin === origin) return 'allow';
    return target.protocol === 'http:' || target.protocol === 'https:' ? 'external' : 'refuse';
}

// The app's own page gets the mic for the board's voice questions with no prompt; other pages, and the camera, never.
// Other permissions keep Electron's default grant.
export function permitted(permission, url, origin, mediaTypes = []) {
    if (permission !== 'media') return true;
    return navigation(url, origin) === 'allow' && mediaTypes.every((type) => type === 'audio');
}

// Shown in the window when the server exits before printing its address.
export function startError(output, code, signal) {
    return (
        output.trim() ||
        `Rabbithole's server stopped before it started (${signal ?? `exit code ${code}`}).`
    );
}

// Asks the page to write its pending map layout, waiting at most `ms` for a hung page.
export function saveLayout(run, ms = 3000) {
    return Promise.race([
        run('globalThis.rabbitholeSaveLayout?.()').catch(() => {}),
        new Promise((done) => setTimeout(done, ms).unref()),
    ]);
}

// Add-ons install into a tools folder in the server's data folder (server/main.mjs, resolved from the server's cwd),
// so the app never writes into its own, read-only folder and an app update keeps them.
const dataFolder = (cwd, env, dataDir) => resolve(cwd, env.RABBITHOLE_DATA_DIR ?? dataDir());
export const toolsDir = (cwd, env, dataDir) => join(dataFolder(cwd, env, dataDir), 'tools');

// The server creates its database on its first start, so a data folder without one means a first launch.
export const firstLaunch = (cwd, env, dataDir) =>
    !existsSync(join(dataFolder(cwd, env, dataDir), 'trees.sqlite'));

// The installed Windows app keeps the learner's data, its add-ons and Electron's profile in a data folder inside the
// install folder (ADR 0025), beside Rabbithole.exe; Linux and unpackaged runs keep the server's default.
export const installedDataDir = (platform, packaged, execPath) =>
    platform === 'win32' && packaged ? win32.join(win32.dirname(execPath), 'data') : null;

// An AppImage registers nowhere by itself, so the app writes its own launcher entry (rofi, GNOME, KDE menus read it).
// Exec quotes the path and escapes it twice, as the Desktop Entry spec applies string escapes before quoting.
export function launcherEntry(appImage, icon) {
    const quoted = `"${appImage.replace(/[\\"`$]/g, '\\$&')}"`.replace(/\\/g, '\\\\').replace(/%/g, '%%');
    return [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Rabbithole',
        'Comment=Rabbithole desktop app',
        // --no-sandbox as in the entry electron-builder puts inside the AppImage.
        `Exec=${quoted} --no-sandbox %U`,
        `Icon=${icon}`,
        'Terminal=false',
        'StartupWMClass=Rabbithole',
        'Categories=Education;',
        '',
    ].join('\n');
}

// Same entries with the same sizes, so a copy is known complete before its source is deleted.
const sameFiles = (a, b) =>
    readdirSync(a, { recursive: true }).every((entry) => {
        const [x, y] = [statSync(join(a, entry)), statSync(join(b, entry), { throwIfNoEntry: false })];
        return y && x.isDirectory() === y.isDirectory() && (x.isDirectory() || x.size === y.size);
    });

// An upgrade from a version that kept data (and Electron's profile) in `from` moves it into `to` before the server
// starts: a rename on one drive, otherwise a checked copy, then the old folder goes. Returns the folder to use: `from`
// when the move failed, which stays untouched. The copy lands in a staging folder first, so a half-finished one never
// leaves a database in `to` that would stop the next launch from trying again.
export function moveOldData(from, to, log = console.error, rename = renameSync) {
    if (existsSync(join(to, 'trees.sqlite')) || !existsSync(from)) return to;
    const staging = `${to}.moving`;
    try {
        // Only an empty data folder gives way; one with files but no database is left alone.
        if (existsSync(to)) rmdirSync(to);
        try {
            rename(from, to);
            return to;
        } catch (error) {
            if (error.code !== 'EXDEV') throw error;
        }
        rmSync(staging, { recursive: true, force: true });
        cpSync(from, staging, { recursive: true });
        if (!sameFiles(from, staging)) throw new Error(`the copy in ${staging} does not match`);
        renameSync(staging, to);
    } catch (error) {
        log(`Rabbithole could not move its data from ${from} to ${to}, so it uses ${from}: ${error.message}`);
        // Best effort, so startup goes on: the next launch clears the staging folder before it copies again.
        try {
            rmSync(staging, { recursive: true, force: true });
        } catch {}
        return from;
    }
    try {
        rmSync(from, { recursive: true });
    } catch (error) {
        log(`Rabbithole moved its data to ${to} but could not delete ${from}: ${error.message}`);
    }
    return to;
}

// The update banner's state: null (nothing to show), then available, downloading, ready or failed, and restarting;
// current when the check found nothing newer, which only Settings shows.
// A failed check stays null, so being offline shows nothing; only a failed download is shown, with its reason.
export function updateState(state, event) {
    switch (event.type) {
        case 'available':
            return { stage: 'available', version: event.version, current: event.current };
        case 'not-available':
            return { stage: 'current', version: event.current, current: event.current };
        case 'install':
            return state?.stage === 'available' || state?.stage === 'failed'
                ? { ...state, stage: 'downloading', percent: 0, transferred: 0, total: 0 }
                : state;
        case 'progress':
            return state?.stage === 'downloading'
                ? {
                      ...state,
                      percent: Math.floor(event.percent),
                      transferred: event.transferred,
                      total: event.total,
                  }
                : state;
        case 'downloaded':
            return state && { ...state, stage: 'ready' };
        case 'restart':
            return state?.stage === 'ready' ? { ...state, stage: 'restarting' } : state;
        case 'error':
            return state?.stage === 'downloading'
                ? { ...state, stage: 'failed', reason: updateFailure(event.message) }
                : state;
        default:
            return state;
    }
}

// electron-updater's errors carry URLs and stack-like detail; the banner shows one short sentence.
function updateFailure(message = '') {
    return /net::|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|socket|network/i.test(message)
        ? 'The connection dropped. Check it, then retry.'
        : 'Something went wrong while downloading. Try again.';
}

// Discord Rich Presence: the local client listens on discord-ipc-0..9, under the runtime folder on Linux and macOS,
// including the Flatpak and Snap Discord sandboxes, and as a named pipe on Windows.
export function discordSockets(platform, env) {
    const ids = [...Array(10).keys()];
    if (platform === 'win32') return ids.map((i) => `\\\\?\\pipe\\discord-ipc-${i}`);
    const roots = [env.XDG_RUNTIME_DIR, env.TMPDIR, env.TMP, env.TEMP, '/tmp'].filter(Boolean);
    const boxes = ['', 'app/com.discordapp.Discord', 'snap.discord'];
    return [...new Set(roots.flatMap((root) => boxes.flatMap((box) => ids.map((i) => join(root, box, `discord-ipc-${i}`)))))];
}

// Each IPC frame is a little-endian opcode and byte length, then the JSON payload.
export function discordFrame(op, payload) {
    const body = Buffer.from(JSON.stringify(payload));
    const head = Buffer.alloc(8);
    head.writeInt32LE(op, 0);
    head.writeInt32LE(body.length, 4);
    return Buffer.concat([head, body]);
}

// Discord caps the details line at 128 characters; with no open tree only the app and its timer show.
export function discordActivity(title, start) {
    const base = { timestamps: { start }, assets: { large_image: 'logo', large_text: 'Rabbithole' } };
    if (!title) return base;
    const details = `Learning about ${title}`;
    return { ...base, details: details.length > 128 ? `${details.slice(0, 127)}…` : details };
}
