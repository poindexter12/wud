/**
 * Graceful shutdown management for WUD.
 * Handles SIGTERM and SIGINT, stops HTTP listener, deregisters components,
 * closes the store, and terminates cleanly with a fallback safety timer.
 */
import logger from '../log';
import { wudEnvVars } from '../configuration';
import {
    getUpdatesInProgress,
    refuseNewUpdates,
    waitForUpdates,
} from './updates';

const log = logger.child({ component: 'shutdown' });

export interface ShutdownOptions {
    signal?: string;
    timeoutMs?: number;
    drainTimeoutMs?: number;
    exit?: (code: number) => void;
}

let isShuttingDown = false;
let shutdownPromise: Promise<void> | undefined;
let fallbackTimer: NodeJS.Timeout | undefined;
let handlersRegistered = false;
let sigtermHandler: (() => void) | undefined;
let sigintHandler: (() => void) | undefined;

/**
 * How long to wait for updates in progress on shutdown (fork):
 * WUD_SHUTDOWN_DRAINTIMEOUT in milliseconds, 0 (no wait) by default.
 */
export function getDrainTimeoutMs(): number {
    const raw = (wudEnvVars as Record<string, string | undefined>)
        .WUD_SHUTDOWN_DRAINTIMEOUT;
    if (raw === undefined || raw === '') {
        return 0;
    }
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) {
        log.warn(
            `Ignoring WUD_SHUTDOWN_DRAINTIMEOUT=${raw} (not a whole number of milliseconds)`,
        );
        return 0;
    }
    return value;
}

/**
 * Returns true if graceful shutdown is currently executing.
 */
export function isShutdownInProgress(): boolean {
    return isShuttingDown;
}

/**
 * Perform graceful shutdown.
 */
export async function shutdown(
    signal = 'SIGTERM',
    options: ShutdownOptions = {},
): Promise<void> {
    if (isShuttingDown) {
        log.warn(`Shutdown already in progress, ignoring duplicate ${signal}`);
        return shutdownPromise;
    }

    isShuttingDown = true;
    // Fork: refuse new updates at once, then drain the running ones.
    refuseNewUpdates();
    const drainTimeoutMs = options.drainTimeoutMs ?? getDrainTimeoutMs();
    const timeoutMs = (options.timeoutMs ?? 10000) + drainTimeoutMs;
    const exit = options.exit ?? ((code: number) => process.exit(code));

    log.info(`Received ${signal}, initiating graceful shutdown`);

    // Fallback safety timer: force exit if graceful shutdown hangs
    fallbackTimer = setTimeout(() => {
        log.error(
            `Graceful shutdown timed out after ${timeoutMs}ms, forcing exit`,
        );
        exit(1);
    }, timeoutMs);

    if (typeof fallbackTimer.unref === 'function') {
        fallbackTimer.unref();
    }

    shutdownPromise = (async () => {
        // 0. Fork: stop the watchers' schedules (cron, events) but keep them,
        // their Docker clients and the store for the updates still running,
        // then wait for those up to the drain timeout.
        try {
            const registry = await import('../registry');
            const watchers = Object.values(
                registry.getState?.()?.watcher ?? {},
            ) as { deregisterComponent?: () => Promise<void> }[];
            await Promise.all(
                watchers.map(async (watcher) => {
                    try {
                        await watcher.deregisterComponent?.();
                    } catch (e: any) {
                        log.warn(`Error stopping a watcher: ${e.message}`);
                    }
                }),
            );
        } catch (e: any) {
            log.error(`Error stopping the watchers: ${e.message}`);
        }
        const inProgress = getUpdatesInProgress();
        if (inProgress.length > 0) {
            log.info(
                `Waiting up to ${drainTimeoutMs}ms for ${inProgress.length} update(s) in progress (${inProgress.join(', ')})`,
            );
            const drained = await waitForUpdates(drainTimeoutMs);
            if (drained) {
                log.info('Updates in progress finished');
            } else {
                log.warn(
                    `Updates still in progress at shutdown: ${getUpdatesInProgress().join(', ')}`,
                );
            }
        }

        // 1. Stop API server (close listeners, reject incoming requests, close active and idle sockets)
        try {
            const api = await import('../api');
            if (typeof api.close === 'function') {
                log.info('Stopping API server');
                await api.close();
            }
        } catch (e: any) {
            log.error(`Error closing API server: ${e.message}`);
        }

        // 2. Deregister all components (watchers, triggers, registries, authentications)
        try {
            const registry = await import('../registry');
            if (typeof registry.deregisterAll === 'function') {
                log.info('Deregistering all components');
                await registry.deregisterAll();
            }
        } catch (e: any) {
            log.error(`Error deregistering components: ${e.message}`);
        }

        // 3. Close database store
        try {
            const store = await import('../store');
            if (typeof store.close === 'function') {
                log.info('Closing database store');
                store.close();
            }
        } catch (e: any) {
            log.error(`Error closing database store: ${e.message}`);
        }

        if (fallbackTimer) {
            clearTimeout(fallbackTimer);
            fallbackTimer = undefined;
        }

        log.info('Graceful shutdown completed successfully');
        exit(0);
    })();

    return shutdownPromise;
}

/**
 * Register signal listeners on process for SIGTERM and SIGINT.
 */
export function registerShutdownHandlers(options?: ShutdownOptions): void {
    unregisterShutdownHandlers();

    sigtermHandler = () => {
        shutdown('SIGTERM', options).catch((err) => {
            log.error(`Error in SIGTERM shutdown handler: ${err.message}`);
        });
    };

    sigintHandler = () => {
        shutdown('SIGINT', options).catch((err) => {
            log.error(`Error in SIGINT shutdown handler: ${err.message}`);
        });
    };

    process.on('SIGTERM', sigtermHandler);
    process.on('SIGINT', sigintHandler);
    handlersRegistered = true;
}

/**
 * Remove signal listeners from process.
 */
export function unregisterShutdownHandlers(): void {
    if (!handlersRegistered) {
        return;
    }
    if (sigtermHandler) {
        process.removeListener('SIGTERM', sigtermHandler);
        sigtermHandler = undefined;
    }
    if (sigintHandler) {
        process.removeListener('SIGINT', sigintHandler);
        sigintHandler = undefined;
    }
    handlersRegistered = false;
}

/**
 * Reset shutdown state (for testing purposes).
 */
export function resetShutdownState(): void {
    unregisterShutdownHandlers();
    isShuttingDown = false;
    shutdownPromise = undefined;
    if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = undefined;
    }
}
