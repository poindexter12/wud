import { eq } from 'drizzle-orm';
import logger from '../log';
import * as schema from './db/schema';
import { getDb } from './db';

const log = logger.child({ component: 'store-rollback' });

/**
 * Update targets the docker trigger rolled back, by watcher and container
 * name (fork only). Kept in the store so that a restart does not try a
 * refused image again.
 */
export function getRolledBackTarget(key: string): string | undefined {
    try {
        const row = getDb()
            .select()
            .from(schema.rolledBackUpdates)
            .where(eq(schema.rolledBackUpdates.key, key))
            .get();
        return row?.target ?? undefined;
    } catch (e: unknown) {
        log.debug(`Unable to read the rolled-back update of ${key} (${e})`);
        return undefined;
    }
}

export function setRolledBackTarget(key: string, target: string): void {
    try {
        getDb()
            .insert(schema.rolledBackUpdates)
            .values({ key, target })
            .onConflictDoUpdate({
                target: schema.rolledBackUpdates.key,
                set: { target },
            })
            .run();
    } catch (e: unknown) {
        log.debug(`Unable to store the rolled-back update of ${key} (${e})`);
    }
}

export function deleteRolledBackTarget(key: string): void {
    try {
        getDb()
            .delete(schema.rolledBackUpdates)
            .where(eq(schema.rolledBackUpdates.key, key))
            .run();
    } catch (e: unknown) {
        log.debug(`Unable to forget the rolled-back update of ${key} (${e})`);
    }
}
