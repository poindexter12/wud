import Dockerode from 'dockerode';
import { Logger } from 'pino';
import { Container } from '../../../model/container';
import {
    wudRollbackEnable,
    wudRollbackGrace,
    wudRollbackInterval,
    wudRollbackMode,
    wudRollbackWindow,
} from '../../../watchers/providers/docker/label';
import { HealthVerdict, smokeTest, waitForHealthy } from './health';

/**
 * Resolved rollback configuration for a single container.
 */
export type RollbackMode = 'rollback' | 'notify';

export interface RollbackConfig {
    enabled: boolean;
    window: number;
    interval: number;
    grace: number;
    /** What a failed gate does (fork); rollback when unset. */
    mode?: RollbackMode;
    /** The mode comes from the container's label, which nothing overrides. */
    labelMode?: boolean;
    /** The mode of a container without HEALTHCHECK, unless its label says. */
    noHealthMode?: RollbackMode;
}

/**
 * Trigger-level rollback defaults (Joi-validated trigger configuration).
 */
export interface RollbackTriggerDefaults {
    rollback: boolean;
    rollbackwindow: number;
    rollbackinterval: number;
    rollbackgrace: number;
    rollbackmode?: string;
    rollbackmodenohealth?: string;
}

/**
 * Parse a rollback mode (`rollback` | `notify`, case-insensitive).
 */
export function parseRollbackMode(value: unknown): RollbackMode | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const normalized = value.trim().toLowerCase();
    return normalized === 'rollback' || normalized === 'notify'
        ? normalized
        : undefined;
}

/**
 * Details about a failed rollback step.
 */
export interface RollbackError {
    step?: string;
    message?: string;
    code?: string;
}

/**
 * Outcome of a rename-first swap, optionally health-gated.
 */
export interface SwapOutcome {
    rolledBack: boolean;
    reason?: HealthVerdict | string;
    durationMs: number;
    archiveName?: string;
    status: 'succeeded' | 'failed';
    error?: RollbackError;
    containerId?: string;
    cause?: unknown;
}

/**
 * Parse a `"true" | "false"` label value (case-insensitive).
 */
export function parseRollbackBoolean(value: unknown): boolean | undefined {
    if (typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === 'true') {
            return true;
        }
        if (normalized === 'false') {
            return false;
        }
    }
    return undefined;
}

/**
 * Parse a finite strictly-positive integer label value.
 */
export function parseRollbackInteger(value: unknown): number | undefined {
    if (typeof value === 'number') {
        return Number.isInteger(value) && value > 0 ? value : undefined;
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
    }
    return undefined;
}

/**
 * Resolve the effective rollback configuration: per-container label wins over
 * the trigger-level default.
 */
export function resolveRollbackConfig(
    container: Container,
    triggerDefaults: RollbackTriggerDefaults,
): RollbackConfig {
    const labels = container.labels || {};
    const labelMode = parseRollbackMode(labels[wudRollbackMode]);
    const noHealthMode = parseRollbackMode(
        triggerDefaults.rollbackmodenohealth,
    );
    return {
        mode:
            labelMode ??
            parseRollbackMode(triggerDefaults.rollbackmode) ??
            'rollback',
        labelMode: labelMode !== undefined,
        ...(noHealthMode ? { noHealthMode } : {}),
        enabled:
            parseRollbackBoolean(labels[wudRollbackEnable]) ??
            triggerDefaults.rollback === true,
        window:
            parseRollbackInteger(labels[wudRollbackWindow]) ??
            triggerDefaults.rollbackwindow,
        interval:
            parseRollbackInteger(labels[wudRollbackInterval]) ??
            triggerDefaults.rollbackinterval,
        grace:
            parseRollbackInteger(labels[wudRollbackGrace]) ??
            triggerDefaults.rollbackgrace,
    };
}

/**
 * Build the archive name keeping the old container as the rollback source.
 */
export function buildArchiveName(containerName: string): string {
    return `${containerName}-wud-old-${Date.now()}`;
}

/**
 * Check whether an error returned by `container.stop()` indicates that the
 * container is already stopped (Docker Engine HTTP 304 Not Modified, or
 * Podman / daemon messages reporting `'already stopped'` / `'not running'`).
 */
export function isContainerAlreadyStoppedError(err: unknown): boolean {
    if (
        typeof err === 'object' &&
        err !== null &&
        'statusCode' in err &&
        (err as { statusCode?: unknown }).statusCode === 304
    ) {
        return true;
    }
    const message = (
        err instanceof Error ? err.message : String(err ?? '')
    ).toLowerCase();
    return (
        message.includes('already stopped') || message.includes('not running')
    );
}

/**
 * Return true when a Docker error says the container does not exist.
 */
export function isNoSuchContainerError(err: unknown): boolean {
    const statusCode = (err as { statusCode?: number })?.statusCode;
    const message = err instanceof Error ? err.message : String(err ?? '');
    return statusCode === 404 || /no such container/i.test(message);
}

/**
 * Return false only when Docker says the container is gone: any other
 * inspect failure is left to the rollback steps to report.
 */
async function containerExists(
    container: Dockerode.Container,
): Promise<boolean> {
    if (typeof container?.inspect !== 'function') {
        return true;
    }
    try {
        await container.inspect();
        return true;
    } catch (e) {
        return !isNoSuchContainerError(e);
    }
}

export interface ReplaceContainerOptions {
    /** The container currently running (the rollback source when archiving). */
    currentContainer: Dockerode.Container;
    /** Its inspected spec (used for the original name). */
    currentContainerSpec: Dockerode.ContainerInspectInfo;
    /** Create options for the replacement (already pointing at the new image). */
    createOptions: Dockerode.ContainerCreateOptions;
    /** Original container name. */
    containerName: string;
    /** Whether the container was running before the swap. */
    wasRunning: boolean;
    /** Resolved gate configuration (window/interval/grace). */
    gate: RollbackConfig;
    /** Keep the old container as `<name>-wud-old-<ts>` instead of removing it. */
    archive?: boolean;
    /** Keep the archive after a healthy verdict (caller commits/reverts later). */
    keepArchive?: boolean;
    /** Gate the replacement health; defaults to true. */
    gateHealth?: boolean;
    /** Emit rollback warning/reporting; defaults to true. */
    emitRollback?: boolean;
    /** Create the replacement container (provider helper, incl. multi-network fallback). */
    createNewContainer: (
        options: Dockerode.ContainerCreateOptions,
    ) => Promise<Dockerode.Container>;
    /** Look a container up by name (used to find the archive again). */
    findContainer?: (
        name: string,
    ) => Dockerode.Container | Promise<Dockerode.Container>;
    /** Archive name builder (injectable for tests). */
    buildArchiveName?: (containerName: string) => string;
    log: Logger;
}

interface RollbackStepOptions {
    opts: ReplaceContainerOptions;
    newContainer: Dockerode.Container;
    archiveName: string;
    verdict: HealthVerdict | string;
    startTime: number;
    cause?: unknown;
}

/**
 * Whether a created container declares a health check (its own or its
 * image's; `NONE` switches it off), or undefined when it cannot be told.
 */
async function hasHealthcheck(
    container: Dockerode.Container,
): Promise<boolean | undefined> {
    try {
        const inspect = await container.inspect();
        if (!inspect?.Config) {
            return undefined;
        }
        const test = inspect.Config.Healthcheck?.Test;
        return Array.isArray(test) && test.length > 0 && test[0] !== 'NONE';
    } catch {
        return undefined;
    }
}

/**
 * Restore the archived container under its original name.
 *
 * Strictly ordered (S0 check the archive still exists, S1 stop new,
 * S2 remove new, S3 rename archive back, S4 start restored) so the rollback source is consumed only as the last
 * renaming step: a failure aborts before the next step, leaving the
 * container/archive state unchanged (no half-revert).
 */
async function rollbackToArchive({
    opts,
    newContainer,
    archiveName,
    verdict,
    startTime,
    cause,
}: RollbackStepOptions): Promise<SwapOutcome> {
    const { log, containerName } = opts;
    const durationMs = () => Date.now() - startTime;

    const fail = (step: string, err: unknown): SwapOutcome => {
        const error: RollbackError = {
            step,
            message: err instanceof Error ? err.message : String(err),
            code: (err as { code?: string })?.code,
        };
        log.error(
            {
                event: 'rollback-failed',
                containerName,
                archiveName,
                step,
                error,
            },
            `Rollback failed at ${step} (${error.message}); ` +
                `container/archive state left unchanged. ` +
                `Archive kept as ${archiveName} for manual recovery.`,
        );
        return {
            rolledBack: true,
            reason: verdict,
            durationMs: durationMs(),
            status: 'failed',
            error,
            archiveName,
            ...(cause !== undefined ? { cause } : {}),
        };
    };

    // S0 - make sure the rollback source still exists before the
    // replacement is touched: without it, removing the replacement would
    // leave the service with no container at all.
    let source = opts.currentContainer;
    if (!(await containerExists(source))) {
        const byName = await opts.findContainer?.(archiveName);
        if (byName && (await containerExists(byName))) {
            source = byName;
        } else {
            return fail(
                'S0',
                new Error(
                    `The archived container ${archiveName} no longer exists; the replacement is kept`,
                ),
            );
        }
    }

    // S1 - stop the broken replacement.
    try {
        await newContainer.stop();
    } catch (e: unknown) {
        if (isContainerAlreadyStoppedError(e)) {
            log.warn('Replacement was already stopped before rollback');
        } else {
            return fail('S1', e);
        }
    }

    // S2 - remove it to free the original name.
    try {
        await newContainer.remove({ force: true });
    } catch (e) {
        return fail('S2', e);
    }

    // S3 - restore the archive under the original name (consumes the source).
    try {
        await source.rename({ name: containerName });
    } catch (e) {
        // The source may have been renamed since S0: look it up by its
        // archive name once before giving up.
        try {
            const byName = isNoSuchContainerError(e)
                ? await opts.findContainer?.(archiveName)
                : undefined;
            if (!byName) {
                throw e;
            }
            await byName.rename({ name: containerName });
            source = byName;
        } catch {
            return fail('S3', e);
        }
    }

    // S4 - restore liveness when it was running before the swap.
    if (opts.wasRunning) {
        try {
            await source.start();
        } catch (e) {
            return fail('S4', e);
        }
    }

    if (opts.emitRollback !== false) {
        log.warn(
            `Rollback succeeded: ${containerName} restored (reason: ${verdict})`,
        );
    } else {
        log.warn(
            `Restored previous container ${containerName} after replacement failure (reason: ${verdict})`,
        );
    }
    return {
        rolledBack: true,
        reason: verdict,
        durationMs: durationMs(),
        status: 'succeeded',
        archiveName,
        containerId: source.id,
        ...(cause !== undefined ? { cause } : {}),
    };
}

/**
 * Replace a container, optionally gating the replacement on its health and
 * rolling back to the previous container when it does not prove healthy.
 *
 * With `archive` (rename-first), the old container is renamed
 * `<name>-wud-old-<ts>` before the replacement is created under the original
 * name, so it stays available as the rollback source until the verdict.
 */
export async function replaceContainerWithHealthGate(
    opts: ReplaceContainerOptions,
): Promise<SwapOutcome> {
    const { log, containerName } = opts;
    const startTime = Date.now();
    const gateHealth = opts.gateHealth !== false && opts.wasRunning;
    const verdictOptions = {
        window: opts.gate.window,
        interval: opts.gate.interval,
    };

    // No archive: plain replacement (no rollback source available).
    if (opts.archive !== true) {
        if (opts.wasRunning) {
            await opts.currentContainer.stop();
        }
        await opts.currentContainer.remove({ force: true });
        const newContainer = await opts.createNewContainer(opts.createOptions);
        if (opts.wasRunning) {
            await newContainer.start();
        }
        return {
            rolledBack: false,
            durationMs: Date.now() - startTime,
            status: 'succeeded',
            containerId: newContainer.id,
        };
    }

    const archiveName = (opts.buildArchiveName || buildArchiveName)(
        containerName,
    );

    // Stop the old container before renaming if it was running, avoiding port collisions.
    if (opts.wasRunning) {
        await opts.currentContainer.stop();
    }

    // Rename the old container out of the way; the archive is the
    // rollback source for the whole gate.
    await opts.currentContainer.rename({ name: archiveName });

    let newContainer: Dockerode.Container;
    try {
        newContainer = await opts.createNewContainer(opts.createOptions);
    } catch (e) {
        // Nothing started yet: restore the archive name and rethrow.
        log.warn(
            `Unable to create the replacement for ${containerName}; restoring the previous container`,
        );
        try {
            await opts.currentContainer.rename({ name: containerName });
            if (opts.wasRunning) {
                await opts.currentContainer.start();
            }
        } catch (restoreError) {
            log.error(
                { err: restoreError },
                `Unable to restore the original name ${containerName} (still archived as ${archiveName})`,
            );
        }
        throw e;
    }

    // The mode follows whether the replacement has a health check at all,
    // not the verdict: a container without one that crashes at once is
    // still in the no-healthcheck mode.
    let mode: RollbackMode = opts.gate.mode ?? 'rollback';
    let healthcheckKnown = false;
    if (gateHealth && !opts.gate.labelMode && opts.gate.noHealthMode) {
        const declared = await hasHealthcheck(newContainer);
        if (declared !== undefined) {
            healthcheckKnown = true;
            if (!declared) {
                mode = opts.gate.noHealthMode;
            }
        }
    }

    if (opts.wasRunning) {
        try {
            await newContainer.start();
        } catch (e) {
            return rollbackToArchive({
                opts,
                newContainer,
                archiveName,
                verdict: 'crashed',
                startTime,
                cause: e,
            });
        }
    }

    let verdict: HealthVerdict = 'healthy';
    // Notify mode keeps no rollback source: the previous container goes as
    // soon as the replacement runs, and a failed check is only reported.
    let archiveRemoved = false;
    const removeArchive = async () => {
        if (archiveRemoved || opts.keepArchive === true) {
            return;
        }
        archiveRemoved = true;
        try {
            await opts.currentContainer.remove({ force: true });
        } catch (e) {
            log.warn(
                `Unable to remove the archived container ${archiveName} (${e})`,
            );
        }
    };
    if (gateHealth) {
        if (mode === 'notify') {
            await removeArchive();
        }
        verdict = await waitForHealthy(newContainer, verdictOptions, log);
        if (verdict === 'no-healthcheck') {
            if (
                !healthcheckKnown &&
                !opts.gate.labelMode &&
                opts.gate.noHealthMode
            ) {
                mode = opts.gate.noHealthMode;
                if (mode === 'notify') {
                    await removeArchive();
                }
            }
            verdict = await smokeTest(
                newContainer,
                { grace: opts.gate.grace, interval: opts.gate.interval },
                log,
            );
        }
    }

    if (verdict !== 'healthy' && mode === 'notify') {
        log.warn(
            `The new container ${containerName} failed its check (${verdict}); it is kept (rollback mode notify)`,
        );
        return {
            rolledBack: false,
            reason: verdict,
            durationMs: Date.now() - startTime,
            status: 'failed',
            error: { step: 'gate', message: verdict },
            containerId: newContainer.id,
        };
    }

    if (verdict === 'healthy') {
        if (archiveRemoved) {
            return {
                rolledBack: false,
                durationMs: Date.now() - startTime,
                status: 'succeeded',
                containerId: newContainer.id,
            };
        }
        if (opts.keepArchive !== true) {
            try {
                await opts.currentContainer.remove({ force: true });
            } catch (e) {
                log.warn(
                    `Unable to remove the archived container ${archiveName} (${e})`,
                );
            }
        }
        return {
            rolledBack: false,
            durationMs: Date.now() - startTime,
            status: 'succeeded',
            archiveName: opts.keepArchive === true ? archiveName : undefined,
            containerId: newContainer.id,
        };
    }

    return rollbackToArchive({
        opts,
        newContainer,
        archiveName,
        verdict,
        startTime,
    });
}
