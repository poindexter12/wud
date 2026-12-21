import util from 'node:util';
import child_process, { ExecException } from 'node:child_process';
import { ObjectSchema } from 'joi';
import Trigger, { RollbackReport, TriggerConfiguration } from '../Trigger';
import { Container, flatten } from '../../../model/container';

const exec = util.promisify(child_process.exec);

export interface CommandTriggerConfiguration extends TriggerConfiguration {
    cmd?: string;
    shell?: string;
    timeout?: number;
}

/**
 * Command Trigger implementation
 */
class Command extends Trigger {
    declare public configuration: CommandTriggerConfiguration;

    /**
     * Get the Trigger configuration schema.
     * @returns {*}
     */
    getConfigurationSchema(): ObjectSchema {
        return this.joi.object().keys({
            cmd: this.joi.string().required(),
            shell: this.joi.string().default('/bin/sh'),
            timeout: this.joi.number().min(0).default(60000),
        });
    }

    /**
     * Action trigger: refuses test simulation via POST /api/triggers/:type/:name.
     */
    supportsSimulation(): boolean {
        return false;
    }

    /**
     * Run the command with new image version details.
     *
     * @param container the container
     * @returns {Promise<void>}
     */
    async trigger(container: Container) {
        return this.runCommand(Command.getContainerEnvVars(container));
    }

    /**
     * Environment variables describing a container.
     * @param container the container
     */
    static getContainerEnvVars(container: Container): Record<string, string> {
        const composeProject =
            container.stack || container.labels?.['com.docker.compose.project'];
        const composeEnvVars: Record<string, string> = composeProject
            ? {
                  compose_project: composeProject,
                  WUD_CONTAINER_COMPOSE_PROJECT: composeProject,
              }
            : {};
        return {
            container_json: JSON.stringify(container),
            ...flatten(container),
            ...composeEnvVars,
        };
    }

    /**
     * The command runs on rollbacks too, but only when asked to: its events
     * default to `available` alone, so an existing command is not run on
     * rollbacks unless EVENTS includes `rollback`.
     */
    supportsRollbackNotifications(): boolean {
        return true;
    }

    getDefaultEvents(): string[] {
        return ['available'];
    }

    /**
     * Run the command with the rollback report details.
     * @param rollbackReport the rollback report
     */
    async triggerRollback(rollbackReport: RollbackReport): Promise<void> {
        const rollbackEnvVars: Record<string, string | undefined> = {
            update_event: 'rollback',
            name:
                rollbackReport.container?.name ||
                rollbackReport.composeFile ||
                '',
            rollback_json: JSON.stringify(rollbackReport),
            rollback_scope: rollbackReport.scope,
            rollback_status: rollbackReport.status,
            rollback_reason: rollbackReport.reason,
            rollback_old_image: rollbackReport.oldImageRef,
            rollback_new_image: rollbackReport.newImageRef,
            rollback_archive_name: rollbackReport.archiveName,
            rollback_compose_file: rollbackReport.composeFile,
            rollback_error_step: rollbackReport.error?.step,
            rollback_error_message: rollbackReport.error?.message,
        };
        await this.runCommand({
            ...(rollbackReport.container
                ? Command.getContainerEnvVars(rollbackReport.container)
                : {}),
            ...(Object.fromEntries(
                Object.entries(rollbackEnvVars).filter(
                    ([, value]) => value !== undefined,
                ),
            ) as Record<string, string>),
        });
    }

    /**
     * Run the command with new image version details.
     * @param containers
     * @returns {Promise<*>}
     */
    async triggerBatch(containers: Container[]) {
        return this.runCommand({
            containers_json: JSON.stringify(containers),
        });
    }

    /**
     * Run the command.
     * @param {*} extraEnvVars
     */
    async runCommand(extraEnvVars: Record<string, string>) {
        const commandOptions = {
            env: {
                ...process.env,
                ...extraEnvVars,
            },
            shell: this.configuration.shell,
            timeout: this.configuration.timeout,
        };
        try {
            const { stdout, stderr } = await exec(
                this.configuration.cmd!,
                commandOptions,
            );
            if (stdout) {
                this.log.info(
                    `Command ${this.configuration.cmd} \nstdout ${stdout}`,
                );
            }
            if (stderr) {
                this.log.warn(
                    `Command ${this.configuration.cmd} \nstderr ${stderr}`,
                );
            }
        } catch (err: unknown) {
            const execError = err as ExecException & {
                stdout?: string | Buffer;
                stderr?: string | Buffer;
            };
            this.log.warn(
                `Command ${this.configuration.cmd} \nexecution error (${execError.message})`,
            );
            if (execError.stdout) {
                this.log.info(
                    `Command ${this.configuration.cmd} \nstdout ${execError.stdout.toString()}`,
                );
            }
            if (execError.stderr) {
                this.log.warn(
                    `Command ${this.configuration.cmd} \nstderr ${execError.stderr.toString()}`,
                );
            }
        }
    }
}

export default Command;
