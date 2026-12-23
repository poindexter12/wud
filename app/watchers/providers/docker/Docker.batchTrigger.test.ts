import Docker from './Docker';
import Trigger from '../../../triggers/providers/Trigger';
import DockerTrigger, {
    resetUpdateState,
} from '../../../triggers/providers/docker/Docker';
import * as event from '../../../event';
import * as registry from '../../../registry';
import Registry from '../../../registries/Registry';
import { Container, ContainerImage } from '../../../model/container';
import { closeDatabase, initDatabase } from '../../../store/db';

jest.mock('../../../registry');
jest.mock('node-cron', () => {
    const actual = jest.requireActual('node-cron');
    return {
        __esModule: true,
        default: {
            schedule: jest.fn(() => ({ stop: jest.fn() })),
            validate: actual.validate,
        },
        validate: actual.validate,
    };
});

class RecordingTrigger extends Trigger {
    public readonly simpleCalls: Container[] = [];
    public readonly batchCalls: Container[][] = [];

    async trigger(container: Container) {
        this.simpleCalls.push(container);
    }

    async triggerBatch(containers: Container[]) {
        this.batchCalls.push(containers);
    }
}

class RecordingDockerTrigger extends DockerTrigger {
    public readonly calls: Container[] = [];

    async trigger(container: Container) {
        this.calls.push(container);
    }
}

describe('Docker reconciliation & event batch trigger dispatch (#1657)', () => {
    const dockerApi = {
        listContainers: jest.fn(),
        getContainer: jest.fn(),
        getImage: jest.fn(),
    };

    let docker: Docker;
    let simpleTrigger: RecordingTrigger;
    let batchTrigger: RecordingTrigger;
    let registeredReportHandlers: Array<(report: unknown) => unknown>;
    let registeredReportsHandlers: Array<(reports: unknown) => unknown>;

    function makeMockContainerInfo(
        id: string,
        name: string,
        image = 'ghcr.io/example/demo:1.0.0',
    ) {
        const imageSha = `sha256:${id.padEnd(64, '0').slice(0, 64)}`;
        return {
            listInfo: {
                Id: id,
                Image: image,
                ImageID: imageSha,
                Names: [`/${name}`],
                State: 'running',
                Labels: {},
            },
            inspectInfo: {
                Id: id,
                Name: `/${name}`,
                Image: imageSha,
                State: { Status: 'running' },
                Config: {
                    Image: image,
                    Labels: {},
                },
            },
            imageInspectInfo: {
                Id: imageSha,
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: [image],
                Config: { Labels: {} },
            },
        };
    }

    function configureContainers(
        specs: Array<ReturnType<typeof makeMockContainerInfo>>,
    ) {
        const byId = new Map(specs.map((s) => [s.inspectInfo.Id, s]));
        const byImage = new Map(
            specs.map((s) => [s.imageInspectInfo.Id, s.imageInspectInfo]),
        );

        dockerApi.listContainers.mockResolvedValue(
            specs.map((s) => s.listInfo),
        );
        dockerApi.getContainer.mockImplementation((id: string) => ({
            inspect: async () => {
                const spec = byId.get(id);
                if (!spec) {
                    const err = new Error(
                        `No such container: ${id}`,
                    ) as Error & {
                        statusCode?: number;
                    };
                    err.statusCode = 404;
                    throw err;
                }
                return spec.inspectInfo;
            },
        }));
        dockerApi.getImage.mockImplementation((ref: string) => ({
            inspect: async () => {
                const img = byImage.get(ref);
                if (!img) {
                    return {
                        Id: ref,
                        Architecture: 'amd64',
                        Os: 'linux',
                        RepoTags: ['ghcr.io/example/demo:1.0.0'],
                        Config: { Labels: {} },
                    };
                }
                return img;
            },
        }));
    }

    beforeEach(async () => {
        jest.clearAllMocks();
        initDatabase(':memory:');

        registeredReportHandlers = [];
        registeredReportsHandlers = [];

        const origRegisterReport = event.registerContainerReport;
        const origRegisterReports = event.registerContainerReports;
        jest.spyOn(event, 'registerContainerReport').mockImplementation(
            (handler) => {
                registeredReportHandlers.push(handler);
                return origRegisterReport(handler);
            },
        );
        jest.spyOn(event, 'registerContainerReports').mockImplementation(
            (handler) => {
                registeredReportsHandlers.push(handler);
                return origRegisterReports(handler);
            },
        );

        const mockRegistry = {
            getId: () => 'ghcr',
            match: () => true,
            normalizeImage: (image: ContainerImage) => ({
                ...image,
                registry: {
                    ...image.registry,
                    url: image.registry?.url || 'https://ghcr.io/v2',
                },
            }),
            shouldWatchDigest: () => false,
            getTags: jest.fn().mockResolvedValue(['1.0.0', '2.0.0']),
            getImageManifestDigest: jest.fn(),
        } as unknown as Registry;

        jest.mocked(registry.getRegistries).mockReturnValue({
            ghcr: mockRegistry,
        });
        jest.mocked(registry.getState).mockReturnValue({
            registry: { ghcr: mockRegistry },
            watcher: {},
            trigger: {},
            authentication: {},
        });

        simpleTrigger = new RecordingTrigger();
        await simpleTrigger.register('trigger', 'mock', 'simple-once', {
            mode: 'simple',
            once: true,
            auto: true,
        });

        batchTrigger = new RecordingTrigger();
        await batchTrigger.register('trigger', 'mock', 'batch-once', {
            mode: 'batch',
            once: true,
            auto: true,
        });

        configureContainers([]);

        docker = new Docker();
        jest.spyOn(docker, 'initWatcher').mockImplementation(() => {
            docker.dockerApi = dockerApi as unknown as Docker['dockerApi'];
        });
        await docker.register('watcher', 'docker', 'local', {
            watchatstart: false,
            watchevents: false,
        });
        // Drain initial startup reconciliation on empty store
        await docker.reconcileStoreContainers('startup');
    });

    afterEach(async () => {
        for (const handler of registeredReportHandlers) {
            event.unregisterContainerReport(handler);
        }
        for (const handler of registeredReportsHandlers) {
            event.unregisterContainerReports(handler);
        }
        jest.restoreAllMocks();
        await docker.deregisterComponent();
        closeDatabase();
    });

    test('Docker start event for unstored container triggers batch-mode trigger once without duplicate on subsequent cron', async () => {
        const app = makeMockContainerInfo('c-start-1', 'demo');
        configureContainers([app]);

        await docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'start',
                    id: 'c-start-1',
                }),
            ),
        );
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(simpleTrigger.simpleCalls[0]).toMatchObject({
            id: 'c-start-1',
            name: 'demo',
            updateAvailable: true,
        });
        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0]).toHaveLength(1);
        expect(batchTrigger.batchCalls[0][0]).toMatchObject({
            id: 'c-start-1',
            name: 'demo',
            updateAvailable: true,
        });

        // Subsequent cron watch sees changed=false and must not re-fire once=true triggers
        await docker.watchFromCron();
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
    });

    test('startup reconciliation groups newly indexed containers into one batch without duplicate on subsequent cron', async () => {
        const web = makeMockContainerInfo('c-startup-web', 'web');
        const api = makeMockContainerInfo('c-startup-api', 'api');
        configureContainers([web, api]);

        await docker.reconcileStoreContainers('startup');
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(2);
        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0].map((c) => c.id).sort()).toEqual([
            'c-startup-api',
            'c-startup-web',
        ]);

        // Subsequent cron watch sees changed=false and must not re-fire once=true triggers
        await docker.watchFromCron();
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(2);
        expect(batchTrigger.batchCalls).toHaveLength(1);
    });

    test('reconnect reconciliation fires batch-mode trigger once for containers missed while disconnected', async () => {
        const worker = makeMockContainerInfo('c-reconnect-1', 'worker');
        configureContainers([worker]);

        await docker.reconcileStoreContainers('reconnect');
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0][0]).toMatchObject({
            id: 'c-reconnect-1',
            name: 'worker',
            updateAvailable: true,
        });

        await docker.watchFromCron();
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
    });

    test('unstored rename event followed by start and cron fires simple and batch triggers exactly once', async () => {
        const app = makeMockContainerInfo('c-rename-1', 'renamed-app');
        configureContainers([app]);

        await docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'rename',
                    Actor: {
                        ID: 'c-rename-1',
                        Attributes: { name: 'renamed-app' },
                    },
                }),
            ),
        );
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0][0]).toMatchObject({
            id: 'c-rename-1',
            name: 'renamed-app',
            updateAvailable: true,
        });

        // Follow-up start event for the already-stored container sees changed=false
        await docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'start',
                    id: 'c-rename-1',
                }),
            ),
        );
        await event.waitForPendingEvents();

        // Subsequent cron watch sees changed=false
        await docker.watchFromCron();
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
    });

    test('startup reconciliation with mixed updated and up-to-date containers dispatches only updates in one batch', async () => {
        const outdated = makeMockContainerInfo(
            'c-mix-outdated',
            'outdated',
            'ghcr.io/example/demo:1.0.0',
        );
        const upToDate = makeMockContainerInfo(
            'c-mix-current',
            'current',
            'ghcr.io/example/demo:2.0.0',
        );
        configureContainers([outdated, upToDate]);

        await docker.reconcileStoreContainers('startup');
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(simpleTrigger.simpleCalls[0].id).toBe('c-mix-outdated');
        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0].map((c) => c.id)).toEqual([
            'c-mix-outdated',
        ]);
    });

    test('direct reconcileContainer call does not emit batch reports while start event triggers both once=true and once=false batch triggers', async () => {
        const onceFalseBatch = new RecordingTrigger();
        await onceFalseBatch.register('trigger', 'mock', 'batch-always', {
            mode: 'batch',
            once: false,
            auto: true,
        });

        const app = makeMockContainerInfo('c-direct-1', 'direct-app');
        configureContainers([app]);

        // Direct reconcileContainer (e.g. post-update/post-rollback trigger sync) does not emit containerReports
        await docker.reconcileContainer('c-direct-1');
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(0);
        expect(onceFalseBatch.batchCalls).toHaveLength(0);

        // Subsequent start event on already-stored container has changed=false: once=true ignores it, once=false fires
        await docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'start',
                    id: 'c-direct-1',
                }),
            ),
        );
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(0);
        expect(onceFalseBatch.batchCalls).toHaveLength(1);
        expect(onceFalseBatch.batchCalls[0][0].id).toBe('c-direct-1');
    });

    test('startup reconciliation drops a reconciled container destroyed before batch emission', async () => {
        const first = makeMockContainerInfo('c-race-1', 'race-one');
        const second = makeMockContainerInfo('c-race-2', 'race-two');
        configureContainers([first, second]);

        const origReconcile = docker.reconcileContainer.bind(docker);
        jest.spyOn(docker, 'reconcileContainer').mockImplementation(
            async (id, options) => {
                const report = await origReconcile(id, options);
                if (id === 'c-race-2') {
                    await docker.onDockerEvent(
                        Buffer.from(
                            JSON.stringify({
                                Action: 'destroy',
                                Actor: { ID: 'c-race-1' },
                            }),
                        ),
                    );
                }
                return report;
            },
        );

        await docker.reconcileStoreContainers('startup');
        await event.waitForPendingEvents();

        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0].map((c) => c.id)).toEqual([
            'c-race-2',
        ]);
    });

    // The same local image under a new container id.
    const recreated = (
        previous: ReturnType<typeof makeMockContainerInfo>,
        id: string,
    ) => {
        const next = makeMockContainerInfo(id, 'svc');
        next.listInfo.ImageID = previous.listInfo.ImageID;
        next.inspectInfo.Image = previous.inspectInfo.Image;
        next.imageInspectInfo = previous.imageInspectInfo;
        return next;
    };

    const startEvent = (id: string) =>
        Buffer.from(JSON.stringify({ Action: 'start', id }));
    const destroyEvent = (id: string) =>
        Buffer.from(JSON.stringify({ Action: 'destroy', Actor: { ID: id } }));

    test('a container recreated under its name with the same pending update is not reported again', async () => {
        const first = makeMockContainerInfo('c-recreate-1', 'svc');
        configureContainers([first]);
        await docker.onDockerEvent(startEvent('c-recreate-1'));
        await event.waitForPendingEvents();
        expect(simpleTrigger.simpleCalls).toHaveLength(1);

        // Recreated by hand or by a deploy: same name, same image, new id.
        await docker.onDockerEvent(destroyEvent('c-recreate-1'));
        const second = recreated(first, 'c-recreate-2');
        configureContainers([second]);
        await docker.onDockerEvent(startEvent('c-recreate-2'));
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
    });

    test('a recreated container with another pending update is reported', async () => {
        const first = makeMockContainerInfo('c-other-1', 'svc');
        configureContainers([first]);
        await docker.onDockerEvent(startEvent('c-other-1'));
        await event.waitForPendingEvents();

        await docker.onDockerEvent(destroyEvent('c-other-1'));
        const second = recreated(first, 'c-other-2');
        configureContainers([second]);
        const ghcr = jest.mocked(registry.getRegistries)().ghcr as unknown as {
            getTags: jest.Mock;
        };
        ghcr.getTags.mockResolvedValue(['1.0.0', '2.0.0', '3.0.0']);
        await docker.onDockerEvent(startEvent('c-other-2'));
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(2);
        expect(simpleTrigger.simpleCalls[1].result?.tag).toBe('3.0.0');
    });

    test('a container restored by a rollback is not reported again', async () => {
        const original = makeMockContainerInfo('c-orig', 'svc');
        configureContainers([original]);
        await docker.onDockerEvent(startEvent('c-orig'));
        await event.waitForPendingEvents();
        expect(simpleTrigger.simpleCalls).toHaveLength(1);

        // The trigger archives the original and starts a replacement on the
        // new image: its start event supersedes the original's row.
        const replacement = makeMockContainerInfo(
            'c-new',
            'svc',
            'ghcr.io/example/demo:2.0.0',
        );
        configureContainers([replacement]);
        await docker.onDockerEvent(startEvent('c-new'));
        await event.waitForPendingEvents();

        // The replacement fails its health gate: it is removed and the
        // original is renamed back and reconciled by the trigger.
        await docker.onDockerEvent(destroyEvent('c-new'));
        configureContainers([original]);
        await docker.reconcileContainer('c-orig', { forceRefresh: true });
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
    });

    test('TRIGGERATSTART=false records containers found at startup and reports them at the next watch', async () => {
        docker.configuration.triggeratstart = false;
        const web = makeMockContainerInfo('c-defer-1', 'web');
        configureContainers([web]);

        await docker.reconcileStoreContainers('startup');
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(0);
        expect(batchTrigger.batchCalls).toHaveLength(0);

        await docker.watchFromCron();
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(simpleTrigger.simpleCalls[0].id).toBe('c-defer-1');
        expect(batchTrigger.batchCalls).toHaveLength(1);

        await docker.watchFromCron();
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
    });

    test('TRIGGERATSTART defaults to reporting containers found at startup', async () => {
        expect(docker.configuration.triggeratstart).toBe(true);
    });

    describe('cool-down released after a delay change and a restart', () => {
        const HOUR = 3600 * 1000;

        // Recreate the watcher on the same store with another configuration.
        async function restartWatcher(configuration: Record<string, unknown>) {
            await docker.deregisterComponent();
            docker = new Docker();
            jest.spyOn(docker, 'initWatcher').mockImplementation(() => {
                docker.dockerApi = dockerApi as unknown as Docker['dockerApi'];
            });
            await docker.register('watcher', 'docker', 'local', {
                watchatstart: false,
                watchevents: false,
                ...configuration,
            });
            await docker.reconcileStoreContainers('startup');
        }

        async function watch() {
            await docker.watchFromCron();
            await event.waitForPendingEvents();
        }

        const withRoleFilter = (
            spec: ReturnType<typeof makeMockContainerInfo>,
            role: 'update' | 'notify',
        ) => {
            const labels = { [`wud.${role}.tag.include`]: '^1\\.0\\.\\d+$' };
            spec.listInfo.Labels = labels;
            spec.inspectInfo.Config.Labels = labels;
            return spec;
        };
        const withPatchTags = () =>
            (
                jest.mocked(registry.getRegistries)().ghcr as unknown as {
                    getTags: jest.Mock;
                }
            ).getTags.mockResolvedValue(['1.0.0', '1.0.1', '2.0.0']);

        test('a patch held by a cool-down is installed by the docker trigger at the first watch after the delay is lowered', async () => {
            resetUpdateState();
            const dockerTrigger = new RecordingDockerTrigger();
            await dockerTrigger.register('trigger', 'docker', 'held', {
                auto: true,
            });
            registeredReportHandlers.push(
                ...jest
                    .mocked(event.registerContainerReport)
                    .mock.calls.map(([handler]) => handler)
                    .filter((h) => !registeredReportHandlers.includes(h)),
            );
            withPatchTags();
            configureContainers([
                withRoleFilter(
                    makeMockContainerInfo('c-cd-r1', 'j9'),
                    'update',
                ),
            ]);
            await restartWatcher({ delay: '3650d', delayfrom: 'detected' });
            await watch();
            expect(dockerTrigger.calls).toHaveLength(0);

            await restartWatcher({
                delay: '0s',
                delayfrom: 'detected',
                triggeratstart: false,
            });
            await watch();
            expect(dockerTrigger.calls).toHaveLength(1);
            expect(dockerTrigger.calls[0].result?.tag).toBe('1.0.1');
            resetUpdateState();
        });

        test('a patch held by a cool-down with a notify filter is announced exactly once when released', async () => {
            withPatchTags();
            configureContainers([
                withRoleFilter(
                    makeMockContainerInfo('c-cd-r2', 'j9n'),
                    'notify',
                ),
            ]);
            await restartWatcher({ delay: '3650d', delayfrom: 'detected' });
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(0);

            await restartWatcher({ delay: '0s', delayfrom: 'detected' });
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);
            expect(simpleTrigger.simpleCalls[0].result?.tag).toBe('1.0.1');

            await watch();
            await restartWatcher({ delay: '0s', delayfrom: 'detected' });
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);
        });

        test('a new tag outside the update filter does not delay a pending patch past that scheduled watch', async () => {
            const ghcr = withPatchTags();
            configureContainers([
                withRoleFilter(
                    makeMockContainerInfo('c-cd-r3', 'j9o'),
                    'update',
                ),
            ]);
            // Watched before the docker trigger was set up: known, not installed.
            await watch();
            resetUpdateState();
            const dockerTrigger = new RecordingDockerTrigger();
            await dockerTrigger.register('trigger', 'docker', 'overall', {
                auto: true,
            });
            registeredReportHandlers.push(
                ...jest
                    .mocked(event.registerContainerReport)
                    .mock.calls.map(([handler]) => handler)
                    .filter((h) => !registeredReportHandlers.includes(h)),
            );
            expect(dockerTrigger.calls).toHaveLength(0);

            // A major comes out: the default result changes, the patch does not.
            ghcr.mockResolvedValue(['1.0.0', '1.0.1', '2.0.0', '3.0.0']);
            await watch();
            expect(dockerTrigger.calls).toHaveLength(1);
            expect(dockerTrigger.calls[0].result?.tag).toBe('1.0.1');
            resetUpdateState();
        });

        test('an update held under 1d is reported once after the delay is lowered to 0s and WUD restarts', async () => {
            configureContainers([makeMockContainerInfo('c-cd-1', 'prowlarr')]);
            await restartWatcher({ delay: '1d', delayfrom: 'detected' });
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(0);

            await restartWatcher({ delay: '0s', delayfrom: 'detected' });
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);
            expect(simpleTrigger.simpleCalls[0].result?.tag).toBe('2.0.0');

            await watch();
            await restartWatcher({ delay: '0s', delayfrom: 'detected' });
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);
        });

        test('an update held under 1d is reported once after the delay is lowered to 1h and the hour has passed', async () => {
            configureContainers([makeMockContainerInfo('c-cd-2', 'prowlarr')]);
            await restartWatcher({ delay: '1d', delayfrom: 'detected' });
            await watch();

            await restartWatcher({ delay: '1h', delayfrom: 'detected' });
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(0);

            const now = Date.now();
            jest.spyOn(Date, 'now').mockReturnValue(now + 2 * HOUR);
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);

            await restartWatcher({ delay: '1h', delayfrom: 'detected' });
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);
        });

        test('an update held under 1h and raised to 1d is reported once after the day', async () => {
            configureContainers([makeMockContainerInfo('c-cd-3', 'prowlarr')]);
            await restartWatcher({ delay: '1h', delayfrom: 'detected' });
            await watch();

            await restartWatcher({ delay: '1d', delayfrom: 'detected' });
            const now = Date.now();
            const clock = jest.spyOn(Date, 'now');
            clock.mockReturnValue(now + 2 * HOUR);
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(0);

            clock.mockReturnValue(now + 25 * HOUR);
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);
        });

        test('a released update is not reported again when the delay is raised afterwards', async () => {
            configureContainers([makeMockContainerInfo('c-cd-4', 'prowlarr')]);
            await restartWatcher({ delay: '0s', delayfrom: 'detected' });
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);

            await restartWatcher({ delay: '1d', delayfrom: 'detected' });
            await watch();
            const now = Date.now();
            jest.spyOn(Date, 'now').mockReturnValue(now + 25 * HOUR);
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);
        });

        test('control: an update never held by a cool-down is not reported again after a restart', async () => {
            configureContainers([makeMockContainerInfo('c-cd-5', 'prowlarr')]);
            await restartWatcher({});
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);

            await watch();
            await restartWatcher({});
            await watch();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);
        });
    });

    describe('pending updates and the docker trigger', () => {
        let dockerTrigger: RecordingDockerTrigger;

        beforeEach(async () => {
            resetUpdateState();
            dockerTrigger = new RecordingDockerTrigger();
            await dockerTrigger.register('trigger', 'docker', 'local', {
                auto: true,
            });
            registeredReportHandlers.push(
                ...jest
                    .mocked(event.registerContainerReport)
                    .mock.calls.map(([handler]) => handler)
                    .filter((h) => !registeredReportHandlers.includes(h)),
            );
            docker.configuration.triggeratstart = false;
        });

        afterEach(() => resetUpdateState());

        const recreatedService = (
            previous: ReturnType<typeof makeMockContainerInfo>,
            id: string,
        ) => {
            const next = makeMockContainerInfo(id, 'pihole');
            next.listInfo.ImageID = previous.listInfo.ImageID;
            next.inspectInfo.Image = previous.inspectInfo.Image;
            next.imageInspectInfo = previous.imageInspectInfo;
            return next;
        };

        test('(a) a patch found at startup and recreated by a deploy is installed at the next scheduled watch', async () => {
            const first = makeMockContainerInfo('c-pi-1', 'pihole');
            configureContainers([first]);
            await docker.reconcileStoreContainers('startup');
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(0);

            // A deploy recreates the service before the first scheduled watch.
            await docker.onDockerEvent(
                Buffer.from(
                    JSON.stringify({
                        Action: 'destroy',
                        Actor: { ID: 'c-pi-1' },
                    }),
                ),
            );
            const second = recreatedService(first, 'c-pi-2');
            configureContainers([second]);
            await docker.onDockerEvent(
                Buffer.from(JSON.stringify({ Action: 'start', id: 'c-pi-2' })),
            );
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(0);
            expect(simpleTrigger.simpleCalls).toHaveLength(0);

            await docker.watchFromCron();
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(1);
            expect(dockerTrigger.calls[0].id).toBe('c-pi-2');
            expect(simpleTrigger.simpleCalls).toHaveLength(1);

            // ONCE still holds for notifications.
            await docker.watchFromCron();
            await event.waitForPendingEvents();
            expect(simpleTrigger.simpleCalls).toHaveLength(1);
        });

        test('(a2) a patch known before WUD restarts is installed at the next scheduled watch, not at start', async () => {
            const first = makeMockContainerInfo('c-pi-3', 'pihole');
            configureContainers([first]);
            await docker.reconcileStoreContainers('startup');

            // WUD restarts before the first scheduled watch: what it deferred
            // in memory is gone, the row is in the store.
            await docker.deregisterComponent();
            docker = new Docker();
            jest.spyOn(docker, 'initWatcher').mockImplementation(() => {
                docker.dockerApi = dockerApi as unknown as Docker['dockerApi'];
            });
            await docker.register('watcher', 'docker', 'local', {
                watchatstart: false,
                watchevents: false,
                triggeratstart: false,
            });
            await docker.reconcileStoreContainers('startup');
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(0);

            await docker.watchFromCron();
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(1);
        });

        test('(b) a patch found at startup with no recreate is installed at the next scheduled watch', async () => {
            configureContainers([makeMockContainerInfo('c-pi-4', 'pihole')]);
            await docker.reconcileStoreContainers('startup');
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(0);

            await docker.watchFromCron();
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(1);
        });

        test('an unchanged update reported by an event is not installed outside the schedule', async () => {
            const first = makeMockContainerInfo('c-pi-5', 'pihole');
            configureContainers([first]);
            await docker.watchFromCron();
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(1);

            await docker.reconcileContainer('c-pi-5', { forceRefresh: true });
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(1);
        });

        const withUpdateFilter = (
            spec: ReturnType<typeof makeMockContainerInfo>,
            include: string,
        ) => {
            const labels = { 'wud.update.tag.include': include };
            spec.listInfo.Labels = labels;
            spec.inspectInfo.Config.Labels = labels;
            return spec;
        };

        test('a patch allowed only by the update filter is installed at a scheduled watch while unchanged', async () => {
            const ghcr = jest.mocked(registry.getRegistries)()
                .ghcr as unknown as {
                getTags: jest.Mock;
            };
            ghcr.getTags.mockResolvedValue(['1.0.0', '1.0.1', '2.0.0']);
            configureContainers([
                withUpdateFilter(
                    makeMockContainerInfo('c-pm-1', 'patchmon'),
                    '^1\\.0\\.\\d+$',
                ),
            ]);
            // Already watched: the store holds the result, nothing changes.
            await docker.watchFromCron();
            await event.waitForPendingEvents();
            const before = dockerTrigger.calls.length;

            await docker.watchFromCron();
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(before + 1);
            expect(dockerTrigger.calls.at(-1)?.result?.tag).toBe('1.0.1');
        });

        test('an unchanged report whose update filter allows nothing newer is not installed', async () => {
            configureContainers([
                withUpdateFilter(
                    makeMockContainerInfo('c-pm-2', 'patchmon'),
                    '^1\\.0\\.\\d+$',
                ),
            ]);
            await docker.watchFromCron();
            await docker.watchFromCron();
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(0);
        });

        test('an update rolled back before a restart is not installed again at the next scheduled watch', async () => {
            configureContainers([makeMockContainerInfo('c-pi-6', 'pihole')]);
            await docker.watchFromCron();
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(1);
            const reported = dockerTrigger.calls[0];

            // The docker trigger rolled it back: remembered in the store, and
            // the in-memory state is gone with a restart.
            const store = await import('../../../store/rollback');
            const { getUpdateKey, getUpdateTarget } =
                await import('../../../triggers/providers/docker/Docker');
            store.setRolledBackTarget(
                getUpdateKey(reported),
                getUpdateTarget(reported),
            );
            resetUpdateState();

            await docker.watchFromCron();
            await event.waitForPendingEvents();
            expect(dockerTrigger.calls).toHaveLength(1);
        });
    });
});
