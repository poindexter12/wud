import { ValidationError } from 'joi';
import Command from './Command';
import Trigger, { RollbackReport } from '../Trigger';
import { Container } from '../../../model/container';

const command = new Command();

const configurationValid = {
    cmd: 'echo "hello"',
    timeout: 60000,
    shell: '/bin/sh',
    threshold: 'all',
    mode: 'simple',
    once: true,
    auto: true,
    simpletitle:
        'New ${container.updateKind.kind} found for container ${container.name}',
    simplebody:
        'Container ${container.name} running with ${container.updateKind.kind} ${container.updateKind.localValue} can be updated to ${container.updateKind.kind} ${container.updateKind.remoteValue}${digestVersions}${container.result && container.result.link ? "\\n" + container.result.link : ""}',
    batchtitle: '${containers.length} updates available',
};

beforeEach(async () => {
    jest.resetAllMocks();
});

test('validateConfiguration should return validated configuration when valid', async () => {
    const validatedConfiguration =
        command.validateConfiguration(configurationValid);
    expect(validatedConfiguration).toStrictEqual({
        ...configurationValid,
        preload: false,
        rollbacktitle: Trigger.DEFAULT_ROLLBACK_TITLE,
        events: ['available'],
        successtitle: 'Update SUCCESS for ${container.name}',
        successbody:
            'Container ${container.name} has been successfully updated.',
        failuretitle: 'Update FAILED for ${container.name}',
        failurebody: 'Container ${container.name} update failed: ${error}',
        rollbackbody: Trigger.DEFAULT_ROLLBACK_BODY,
    });
});

test('validateConfiguration should apply_default_configuration', async () => {
    const validatedConfiguration = command.validateConfiguration({
        cmd: configurationValid.cmd,
    });
    expect(validatedConfiguration).toStrictEqual({
        ...configurationValid,
        preload: false,
        rollbacktitle: Trigger.DEFAULT_ROLLBACK_TITLE,
        events: ['available'],
        successtitle: 'Update SUCCESS for ${container.name}',
        successbody:
            'Container ${container.name} has been successfully updated.',
        failuretitle: 'Update FAILED for ${container.name}',
        failurebody: 'Container ${container.name} update failed: ${error}',
        rollbackbody: Trigger.DEFAULT_ROLLBACK_BODY,
    });
});

test('validateConfiguration should throw error when invalid', async () => {
    const configuration = {
        command: 123456789,
    };
    expect(() => {
        command.validateConfiguration(configuration);
    }).toThrow(ValidationError);
});

test('should trigger with container', async () => {
    const cmd = new Command();
    await cmd.register('trigger', 'command', 'test', { cmd: 'echo test' });
    const logSpy = jest.spyOn(cmd.log, 'info');

    const container = { name: 'test', id: '123' } as unknown as Container;
    await cmd.trigger(container);

    expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('Command echo test'),
    );
});

test('should trigger batch with containers', async () => {
    const cmd = new Command();
    await cmd.register('trigger', 'command', 'test', { cmd: 'echo batch' });
    const logSpy = jest.spyOn(cmd.log, 'info');

    const containers = [
        { name: 'test1' },
        { name: 'test2' },
    ] as unknown as Container[];
    await cmd.triggerBatch(containers);

    expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('Command echo batch'),
    );
});

test('should handle command execution error', async () => {
    const cmd = new Command();
    await cmd.register('trigger', 'command', 'test', {
        cmd: 'invalid-command',
    });
    const logSpy = jest.spyOn(cmd.log, 'warn');

    const container = { name: 'test' } as unknown as Container;
    await cmd.trigger(container);

    expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('execution error'),
    );
});

test('should log stderr when present on successful command', async () => {
    const cmd = new Command();
    await cmd.register('trigger', 'command', 'test', {
        cmd: 'echo warning >&2',
    });
    const logSpy = jest.spyOn(cmd.log, 'warn');

    const container = { name: 'test' } as unknown as Container;
    await cmd.trigger(container);

    expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('stderr warning'),
    );
});

test('should log both stdout and stderr when command fails', async () => {
    const cmd = new Command();
    await cmd.register('trigger', 'command', 'test', {
        cmd: 'sh -c "echo error_out; echo error_err >&2; exit 1"',
        auto: false,
    });
    const logInfoSpy = jest.spyOn(cmd.log, 'info');
    const logWarnSpy = jest.spyOn(cmd.log, 'warn');

    const container = { name: 'test' } as unknown as Container;
    await cmd.trigger(container);

    expect(logWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('execution error'),
    );
    expect(logInfoSpy).toHaveBeenCalledWith(
        expect.stringContaining('stdout error_out'),
    );
    expect(logWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('stderr error_err'),
    );
});

test('should log stdout only when command fails with stdout and no stderr', async () => {
    const cmd = new Command();
    await cmd.register('trigger', 'command', 'test', {
        cmd: 'sh -c "echo only_stdout; exit 2"',
        auto: false,
    });
    const logInfoSpy = jest.spyOn(cmd.log, 'info');
    const logWarnSpy = jest.spyOn(cmd.log, 'warn');

    const container = { name: 'test' } as unknown as Container;
    await cmd.trigger(container);

    expect(logWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('execution error'),
    );
    expect(logInfoSpy).toHaveBeenCalledWith(
        expect.stringContaining('stdout only_stdout'),
    );
    // stderr should not have been logged since it's empty
    expect(logWarnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('stderr'),
    );
});

test('should log stderr only when command fails with stderr and no stdout', async () => {
    const cmd = new Command();
    await cmd.register('trigger', 'command', 'test', {
        cmd: 'sh -c "echo only_stderr >&2; exit 3"',
        auto: false,
    });
    const logInfoSpy = jest.spyOn(cmd.log, 'info');
    const logWarnSpy = jest.spyOn(cmd.log, 'warn');

    const container = { name: 'test' } as unknown as Container;
    await cmd.trigger(container);

    expect(logWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('execution error'),
    );
    expect(logWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('stderr only_stderr'),
    );
    expect(logInfoSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('stdout'),
    );
});

test('should inject compose_project and WUD_CONTAINER_COMPOSE_PROJECT when container has stack', async () => {
    const cmd = new Command();
    await cmd.register('trigger', 'command', 'test', {
        cmd: 'echo "proj=$compose_project,wud_proj=$WUD_CONTAINER_COMPOSE_PROJECT"',
        auto: false,
    });
    const logInfoSpy = jest.spyOn(cmd.log, 'info');

    const container = {
        name: 'web',
        stack: 'homelab',
    } as unknown as Container;
    await cmd.trigger(container);

    expect(logInfoSpy).toHaveBeenCalledWith(
        expect.stringContaining('proj=homelab,wud_proj=homelab'),
    );
});

test('should inject compose_project and WUD_CONTAINER_COMPOSE_PROJECT when container has com.docker.compose.project label', async () => {
    const cmd = new Command();
    await cmd.register('trigger', 'command', 'test', {
        cmd: 'echo "proj=$compose_project,wud_proj=$WUD_CONTAINER_COMPOSE_PROJECT"',
        auto: false,
    });
    const logInfoSpy = jest.spyOn(cmd.log, 'info');

    const container = {
        name: 'web',
        labels: {
            'com.docker.compose.project': 'docker-compose-stack',
        },
    } as unknown as Container;
    await cmd.trigger(container);

    expect(logInfoSpy).toHaveBeenCalledWith(
        expect.stringContaining(
            'proj=docker-compose-stack,wud_proj=docker-compose-stack',
        ),
    );
});

test('should prefer container.stack when both stack and com.docker.compose.project label are present', async () => {
    const cmd = new Command();
    await cmd.register('trigger', 'command', 'test', {
        cmd: 'echo "proj=$compose_project,wud_proj=$WUD_CONTAINER_COMPOSE_PROJECT"',
        auto: false,
    });
    const logInfoSpy = jest.spyOn(cmd.log, 'info');

    const container = {
        name: 'web',
        stack: 'preferred-stack',
        labels: {
            'com.docker.compose.project': 'ignored-label',
        },
    } as unknown as Container;
    await cmd.trigger(container);

    expect(logInfoSpy).toHaveBeenCalledWith(
        expect.stringContaining(
            'proj=preferred-stack,wud_proj=preferred-stack',
        ),
    );
});

test('should not inject compose_project env vars when container is not part of a compose project', async () => {
    const cmd = new Command();
    await cmd.register('trigger', 'command', 'test', {
        cmd: 'echo "proj=${compose_project:-unset},wud_proj=${WUD_CONTAINER_COMPOSE_PROJECT:-unset}"',
        auto: false,
    });
    const logInfoSpy = jest.spyOn(cmd.log, 'info');

    const container = {
        name: 'standalone',
    } as unknown as Container;
    await cmd.trigger(container);

    expect(logInfoSpy).toHaveBeenCalledWith(
        expect.stringContaining('proj=unset,wud_proj=unset'),
    );
});

describe('rollback', () => {
    const rollbackReport = {
        scope: 'container',
        status: 'succeeded',
        reason: 'unhealthy',
        oldImageRef: 'test/web:1.0.0',
        newImageRef: 'test/web:2.0.0',
        container: {
            id: '123',
            name: 'web',
            stack: 'homelab',
            image: { tag: { value: '1.0.0' } },
        },
    } as unknown as RollbackReport;

    test('should support rollback notifications', () => {
        expect(new Command().supportsRollbackNotifications()).toBe(true);
    });

    test('should not run on rollbacks unless its events include rollback', async () => {
        const cmd = new Command();
        await cmd.register('trigger', 'command', 'test', {
            cmd: 'echo test',
            auto: false,
        });
        expect(cmd.configuration.events).toEqual(['available']);
        expect(cmd.shouldNotifyRollback(rollbackReport)).toBe(false);

        const subscribed = new Command();
        await subscribed.register('trigger', 'command', 'test', {
            cmd: 'echo test',
            auto: false,
            events: 'available,rollback',
        });
        expect(subscribed.shouldNotifyRollback(rollbackReport)).toBe(true);
    });

    test('triggerRollback should run the command with the rollback report', async () => {
        const cmd = new Command();
        await cmd.register('trigger', 'command', 'test', {
            cmd: 'echo "event=$update_event name=$name status=$rollback_status reason=$rollback_reason old=$rollback_old_image new=$rollback_new_image tag=$image_tag_value proj=$compose_project"; echo "$rollback_json"; echo "$container_json"',
            auto: false,
            events: 'rollback',
        });
        const logInfoSpy = jest.spyOn(cmd.log, 'info');

        await cmd.triggerRollback(rollbackReport);

        const stdout = logInfoSpy.mock.calls.map(([line]) => line).join('\n');
        expect(stdout).toContain(
            'event=rollback name=web status=succeeded reason=unhealthy old=test/web:1.0.0 new=test/web:2.0.0 tag=1.0.0 proj=homelab',
        );
        expect(stdout).toContain(JSON.stringify(rollbackReport));
        expect(stdout).toContain(JSON.stringify(rollbackReport.container));
    });

    test('triggerRollback should run for a project rollback without a container', async () => {
        const cmd = new Command();
        await cmd.register('trigger', 'command', 'test', {
            cmd: 'echo "name=$name scope=$rollback_scope status=$rollback_status step=$rollback_error_step file=$rollback_compose_file"',
            auto: false,
            events: 'rollback',
        });
        const logInfoSpy = jest.spyOn(cmd.log, 'info');

        await cmd.triggerRollback({
            scope: 'project',
            status: 'failed',
            composeFile: '/stack/compose.yml',
            error: { step: 'S3', message: 'rename failed' },
        } as RollbackReport);

        expect(logInfoSpy).toHaveBeenCalledWith(
            expect.stringContaining(
                'name=/stack/compose.yml scope=project status=failed step=S3 file=/stack/compose.yml',
            ),
        );
    });

    test('triggerRollback should log a failing command as an execution error', async () => {
        const cmd = new Command();
        await cmd.register('trigger', 'command', 'test', {
            cmd: 'exit 3',
            auto: false,
            events: 'rollback',
        });
        const logWarnSpy = jest.spyOn(cmd.log, 'warn');

        await cmd.triggerRollback(rollbackReport);

        expect(logWarnSpy).toHaveBeenCalledWith(
            expect.stringContaining('execution error'),
        );
    });
});

describe('environment variable names (fork pin)', () => {
    // Scripts run by the command trigger read these names; they must not
    // change when the way containers are flattened changes.
    const container = {
        id: 'abc123',
        name: 'web',
        displayName: 'web',
        watcher: 'local',
        status: 'running',
        image: {
            id: 'sha256:image',
            registry: { name: 'hub', url: 'https://registry-1.docker.io/v2' },
            name: 'example/web',
            tag: { value: '1.2.3', semver: true },
            digest: { watch: false, repo: 'sha256:repo' },
            architecture: 'amd64',
            os: 'linux',
        },
        labels: {
            'example.wud.track': 'patch',
            'com.docker.compose.project': 'shop',
            'com.docker.compose.service': 'web',
            'org.opencontainers.image.ref-name': 'web',
        },
        result: {
            tag: '1.2.4',
            changelogUrl: 'https://example.com/changelog',
        },
        updateAvailable: true,
        updateKind: {
            kind: 'tag',
            localValue: '1.2.3',
            remoteValue: '1.2.4',
            semverDiff: 'patch',
        },
    } as unknown as Container;

    test('getContainerEnvVars keeps the names scripts rely on', () => {
        const env = Command.getContainerEnvVars(container);
        expect(env).toMatchObject({
            id: 'abc123',
            name: 'web',
            display_name: 'web',
            watcher: 'local',
            image_name: 'example/web',
            image_tag_value: '1.2.3',
            image_registry_name: 'hub',
            update_available: true,
            update_kind_kind: 'tag',
            update_kind_local_value: '1.2.3',
            update_kind_remote_value: '1.2.4',
            update_kind_semver_diff: 'patch',
            result_tag: '1.2.4',
            result_changelog_url: 'https://example.com/changelog',
            labels_example_wud_track: 'patch',
            labels_com_docker_compose_project: 'shop',
            labels_com_docker_compose_service: 'web',
            labels_org_opencontainers_image_ref_name: 'web',
            compose_project: 'shop',
            WUD_CONTAINER_COMPOSE_PROJECT: 'shop',
        });
        expect(JSON.parse(env.container_json)).toEqual(container);
    });

    test('triggerRollback adds the rollback names to the container ones', async () => {
        const cmd = new Command();
        await cmd.register('trigger', 'command', 'test', {
            cmd: 'echo test',
            auto: false,
            events: 'rollback',
        });
        const runCommand = jest
            .spyOn(cmd, 'runCommand')
            .mockResolvedValue(undefined as never);
        await cmd.triggerRollback({
            scope: 'container',
            status: 'failed',
            reason: 'unhealthy',
            oldImageRef: 'example/web:1.2.3',
            newImageRef: 'example/web:1.2.4',
            error: { step: 'gate', message: 'unhealthy' },
            container,
        } as unknown as RollbackReport);
        const env = runCommand.mock.calls[0][0] as Record<string, string>;
        expect(env).toMatchObject({
            update_event: 'rollback',
            name: 'web',
            rollback_scope: 'container',
            rollback_status: 'failed',
            rollback_reason: 'unhealthy',
            rollback_old_image: 'example/web:1.2.3',
            rollback_new_image: 'example/web:1.2.4',
            rollback_error_step: 'gate',
            rollback_error_message: 'unhealthy',
            update_kind_local_value: '1.2.3',
            update_kind_remote_value: '1.2.4',
            labels_example_wud_track: 'patch',
            compose_project: 'shop',
        });
        expect(Object.keys(env)).toContain('rollback_json');
    });
});
