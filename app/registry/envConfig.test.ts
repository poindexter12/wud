// Fork only: components registered from environment variables, through the
// real configuration module (registry/index.test.ts mocks it).
import * as configuration from '../configuration';
import * as registry from './index';

const TRIGGER_ENV = {
    WUD_TRIGGER_DOCKER_LAB_AUTO: 'false',
    WUD_TRIGGER_DOCKER_LAB_HOOKS_0_TYPE: 'exec',
    WUD_TRIGGER_DOCKER_LAB_HOOKS_0_PHASE: 'pre',
    WUD_TRIGGER_DOCKER_LAB_HOOKS_0_COMMAND: 'echo pre',
    WUD_TRIGGER_DOCKER_LAB_HOOKS_1_TYPE: 'exec',
    WUD_TRIGGER_DOCKER_LAB_HOOKS_1_PHASE: 'post',
    WUD_TRIGGER_DOCKER_LAB_HOOKS_1_COMMAND: 'echo post',
};

describe('registration from environment variables', () => {
    beforeEach(() => {
        Object.assign(configuration.wudEnvVars, TRIGGER_ENV);
    });

    afterEach(async () => {
        await registry.testable_deregisterTriggers();
        Object.keys(TRIGGER_ENV).forEach((key) => {
            delete configuration.wudEnvVars[key];
        });
    });

    test('a docker trigger with HOOKS_<n>_* registers with its hooks', async () => {
        const warn = jest.spyOn(registry.testable_log, 'warn');
        await registry.testable_registerTriggers();
        expect(warn).not.toHaveBeenCalled();
        const trigger = registry.getState().trigger['docker.lab'];
        expect(trigger).toBeDefined();
        expect(trigger.configuration.hooks).toEqual([
            expect.objectContaining({
                type: 'exec',
                phase: 'pre',
                command: 'echo pre',
            }),
            expect.objectContaining({
                type: 'exec',
                phase: 'post',
                command: 'echo post',
            }),
        ]);
    });
});
