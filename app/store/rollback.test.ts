import { initDatabase, closeDatabase, getSqlite } from './db';
import {
    deleteRolledBackTarget,
    getRolledBackTarget,
    setRolledBackTarget,
} from './rollback';

describe('store/rollback (fork)', () => {
    beforeEach(() => {
        closeDatabase();
        initDatabase(':memory:');
    });

    afterEach(() => {
        closeDatabase();
    });

    test('stores, replaces and forgets a rolled-back update target', () => {
        const key = 'local/web';
        expect(getRolledBackTarget(key)).toBeUndefined();

        setRolledBackTarget(key, 'example/web:1.0.1@sha256:aaa');
        expect(getRolledBackTarget(key)).toBe('example/web:1.0.1@sha256:aaa');

        // A second rollback of the same container replaces the target.
        setRolledBackTarget(key, 'example/web:1.0.2@sha256:bbb');
        expect(getRolledBackTarget(key)).toBe('example/web:1.0.2@sha256:bbb');
        const rows = getSqlite()
            .prepare('SELECT key, target FROM fork_rolled_back_updates')
            .all();
        expect(rows).toEqual([{ key, target: 'example/web:1.0.2@sha256:bbb' }]);

        deleteRolledBackTarget(key);
        expect(getRolledBackTarget(key)).toBeUndefined();
    });

    test('keeps targets of other containers apart', () => {
        setRolledBackTarget('local/a', 'example/a:2');
        setRolledBackTarget('local/b', 'example/b:3');
        deleteRolledBackTarget('local/a');
        expect(getRolledBackTarget('local/a')).toBeUndefined();
        expect(getRolledBackTarget('local/b')).toBe('example/b:3');
    });

    test('a target survives closing and reopening the database file', () => {
        const file = `${require('node:os').tmpdir()}/wud-rollback-${process.pid}-${Date.now()}.sqlite`;
        closeDatabase();
        initDatabase(file);
        setRolledBackTarget('local/web', 'example/web:9');
        closeDatabase();
        initDatabase(file);
        expect(getRolledBackTarget('local/web')).toBe('example/web:9');
        closeDatabase();
        require('node:fs').rmSync(file, { force: true });
        require('node:fs').rmSync(`${file}-wal`, { force: true });
        require('node:fs').rmSync(`${file}-shm`, { force: true });
    });
});
