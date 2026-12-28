import fs from 'fs';
import os from 'os';
import path from 'path';
import { wudEnvVars } from '../configuration';
import {
    beginUpdate,
    clearUpdateMarker,
    endUpdate,
    getUpdateMarkerPath,
    getUpdatesInProgress,
    isRefusingUpdates,
    refuseNewUpdates,
    resetUpdates,
    waitForUpdates,
} from './updates';

const env = wudEnvVars as Record<string, string | undefined>;

describe('updates in progress (fork)', () => {
    let dir: string;
    let marker: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wud-updates-'));
        marker = path.join(dir, 'updating');
        env.WUD_UPDATE_MARKER = marker;
    });

    afterEach(() => {
        resetUpdates();
        delete env.WUD_UPDATE_MARKER;
        delete env.WUD_STORE_PATH;
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const read = () => JSON.parse(fs.readFileSync(marker, 'utf8'));

    test('the marker path defaults to updating in the store folder', () => {
        delete env.WUD_UPDATE_MARKER;
        expect(getUpdateMarkerPath()).toBe('/store/updating');
        env.WUD_STORE_PATH = dir;
        expect(getUpdateMarkerPath()).toBe(marker);
    });

    test('the marker lists the updates while any runs and is removed after the last', () => {
        expect(fs.existsSync(marker)).toBe(false);
        expect(
            beginUpdate('local_web', { watcher: 'local', container: 'web' }),
        ).toBe(true);
        const first = read();
        expect(first).toMatchObject({
            pid: process.pid,
            updates: [{ key: 'local_web', watcher: 'local', container: 'web' }],
        });
        expect(Date.parse(first.since)).not.toBeNaN();

        expect(
            beginUpdate('local_db', { watcher: 'local', container: 'db' }),
        ).toBe(true);
        const second = read();
        expect(second.since).toBe(first.since);
        expect(second.updates.map((u: { key: string }) => u.key)).toEqual([
            'local_web',
            'local_db',
        ]);

        endUpdate('local_web');
        expect(read().updates.map((u: { key: string }) => u.key)).toEqual([
            'local_db',
        ]);
        endUpdate('local_db');
        expect(fs.existsSync(marker)).toBe(false);
        // No temporary file is left behind.
        expect(fs.readdirSync(dir)).toEqual([]);
    });

    test('a second update under the same key is refused', () => {
        expect(beginUpdate('local_web', { container: 'web' })).toBe(true);
        expect(beginUpdate('local_web', { container: 'web' })).toBe(false);
        expect(getUpdatesInProgress()).toEqual(['local_web']);
    });

    test('a marker left by a previous process is removed at startup', () => {
        fs.writeFileSync(marker, '{"pid":1}\n');
        clearUpdateMarker();
        expect(fs.existsSync(marker)).toBe(false);
        // And without one, nothing happens.
        expect(() => clearUpdateMarker()).not.toThrow();
    });

    test('no marker is written when its folder does not exist', () => {
        env.WUD_UPDATE_MARKER = path.join(dir, 'missing', 'updating');
        expect(beginUpdate('local_web', { container: 'web' })).toBe(true);
        expect(fs.existsSync(env.WUD_UPDATE_MARKER)).toBe(false);
    });

    test('waitForUpdates resolves when the updates end, or false at the timeout', async () => {
        expect(await waitForUpdates(0)).toBe(true);
        beginUpdate('local_web', { container: 'web' });
        expect(await waitForUpdates(0)).toBe(false);
        expect(await waitForUpdates(20)).toBe(false);
        const waiting = waitForUpdates(5000);
        setTimeout(() => endUpdate('local_web'), 10);
        expect(await waiting).toBe(true);
    });

    test('refuseNewUpdates is remembered until reset', () => {
        expect(isRefusingUpdates()).toBe(false);
        refuseNewUpdates();
        expect(isRefusingUpdates()).toBe(true);
        resetUpdates();
        expect(isRefusingUpdates()).toBe(false);
    });
});
