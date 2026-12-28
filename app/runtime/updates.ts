/**
 * Updates in progress (fork only).
 *
 * The docker trigger registers each container update here for its whole
 * span (hooks, pull, swap, health gate). While at least one runs, a marker
 * file lists them so that something outside the process (a deploy) can see
 * it; the marker is removed when the last one ends and at startup (nothing
 * can be in progress in a fresh process). On shutdown, new updates are
 * refused and the running ones can be waited for (drain).
 */
import fs from 'fs';
import path from 'path';
import logger from '../log';
import { getStoreConfiguration, wudEnvVars } from '../configuration';

const log = logger.child({ component: 'updates' });

export const UPDATE_MARKER_FILE = 'updating';

interface UpdateInProgress {
    watcher?: string;
    container: string;
    startedAt: string;
    done: Promise<void>;
    resolve: () => void;
}

const updates = new Map<string, UpdateInProgress>();
let nonEmptySince: string | undefined;
let refusing = false;

/**
 * Path of the marker file: WUD_UPDATE_MARKER, or `updating` in the store
 * folder (WUD_STORE_PATH, /store by default).
 */
export function getUpdateMarkerPath(): string {
    const explicit = (wudEnvVars as Record<string, string | undefined>)
        .WUD_UPDATE_MARKER;
    if (explicit) {
        return explicit;
    }
    const storePath =
        (getStoreConfiguration() as { path?: string } | undefined)?.path ||
        '/store';
    return path.join(storePath, UPDATE_MARKER_FILE);
}

function removeMarker(markerPath: string): boolean {
    try {
        fs.unlinkSync(markerPath);
        return true;
    } catch (e: any) {
        if (e?.code !== 'ENOENT') {
            log.warn(
                `Unable to remove the update marker ${markerPath} (${e.message})`,
            );
        }
        return false;
    }
}

function writeMarker(): void {
    const markerPath = getUpdateMarkerPath();
    if (updates.size === 0) {
        removeMarker(markerPath);
        return;
    }
    // No store folder (tests, oneshot): nothing outside can read it anyway.
    if (!fs.existsSync(path.dirname(markerPath))) {
        log.debug(`No folder for the update marker ${markerPath}`);
        return;
    }
    const content = {
        pid: process.pid,
        since: nonEmptySince,
        updates: [...updates.entries()].map(([key, update]) => ({
            key,
            watcher: update.watcher,
            container: update.container,
            startedAt: update.startedAt,
        })),
    };
    const temporaryPath = `${markerPath}.${process.pid}.tmp`;
    try {
        fs.writeFileSync(temporaryPath, `${JSON.stringify(content)}\n`);
        fs.renameSync(temporaryPath, markerPath);
    } catch (e: any) {
        log.warn(
            `Unable to write the update marker ${markerPath} (${e.message})`,
        );
        removeMarker(temporaryPath);
    }
}

/**
 * Remove a marker left by a previous process (called at startup).
 */
export function clearUpdateMarker(): void {
    const markerPath = getUpdateMarkerPath();
    if (removeMarker(markerPath)) {
        log.info(
            `Removed the update marker ${markerPath} left by a previous run`,
        );
    }
}

/**
 * Register an update; false when one already runs under this key.
 */
export function beginUpdate(
    key: string,
    details: { watcher?: string; container: string },
): boolean {
    if (updates.has(key)) {
        return false;
    }
    let resolve: () => void = () => {};
    const done = new Promise<void>((resolveDone) => {
        resolve = resolveDone;
    });
    if (updates.size === 0) {
        nonEmptySince = new Date().toISOString();
    }
    updates.set(key, {
        ...details,
        startedAt: new Date().toISOString(),
        done,
        resolve,
    });
    writeMarker();
    return true;
}

/**
 * End an update registered with beginUpdate.
 */
export function endUpdate(key: string): void {
    const update = updates.get(key);
    if (!update) {
        return;
    }
    updates.delete(key);
    if (updates.size === 0) {
        nonEmptySince = undefined;
    }
    writeMarker();
    update.resolve();
}

export function isUpdateInProgress(key: string): boolean {
    return updates.has(key);
}

export function getUpdatesInProgress(): string[] {
    return [...updates.keys()];
}

/**
 * Refuse every update from now on (shutdown).
 */
export function refuseNewUpdates(): void {
    refusing = true;
}

export function isRefusingUpdates(): boolean {
    return refusing;
}

/**
 * Wait until no update is in progress, or the timeout.
 * @returns true when none is left
 */
export async function waitForUpdates(timeoutMs: number): Promise<boolean> {
    if (updates.size === 0) {
        return true;
    }
    if (timeoutMs <= 0) {
        return false;
    }
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
    });
    const drained = (async () => {
        while (updates.size > 0) {
            await Promise.all([...updates.values()].map((u) => u.done));
        }
        return true;
    })();
    try {
        return await Promise.race([drained, timedOut]);
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}

/**
 * Forget every update and the refusal (tests only); removes the marker.
 */
export function resetUpdates(): void {
    const pending = [...updates.values()];
    updates.clear();
    nonEmptySince = undefined;
    refusing = false;
    removeMarker(getUpdateMarkerPath());
    pending.forEach((update) => update.resolve());
}
