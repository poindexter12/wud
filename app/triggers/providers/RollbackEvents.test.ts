// Rollback notifications follow the trigger EVENTS like the other
// lifecycle events (success, failure), and the trigger scoping of the
// container (wud.trigger.include / exclude / <type>.<name>.enabled).
import * as event from '../../event';
import Ntfy from './ntfy/Ntfy';
import { RollbackReport } from './Trigger';

const report = (labels: Record<string, string> = {}): RollbackReport =>
    ({
        scope: 'container',
        status: 'succeeded',
        reason: 'unhealthy',
        oldImageRef: 'test/web:1.0.0',
        newImageRef: 'test/web:2.0.0',
        container: { id: 'c1', name: 'web', watcher: 'local', labels },
    }) as unknown as RollbackReport;

// Keep the handlers the triggers register, to drop them after each test
const handlers: ((rollbackReport: RollbackReport) => Promise<void>)[] = [];
const registerContainerRollback = event.registerContainerRollback;
jest.spyOn(event, 'registerContainerRollback').mockImplementation((handler) => {
    handlers.push(handler);
    return registerContainerRollback(handler);
});

async function ntfy(name: string, configuration: Record<string, unknown> = {}) {
    const trigger = new Ntfy();
    await trigger.register('trigger', 'ntfy', name, {
        url: 'https://ntfy.example.com',
        topic: 'wud',
        auto: false,
        ...configuration,
    });
    const triggerRollback = jest
        .spyOn(trigger, 'triggerRollback')
        .mockResolvedValue(undefined);
    return triggerRollback;
}

async function emit(rollbackReport: RollbackReport) {
    event.emitContainerRollback(rollbackReport);
    await new Promise((resolve) => setImmediate(resolve));
}

afterEach(() => {
    handlers
        .splice(0)
        .forEach((handler) => event.unregisterContainerRollback(handler));
});

test('a trigger left on the default EVENTS should be notified of rollbacks', async () => {
    const triggerRollback = await ntfy('default');
    await emit(report());
    expect(triggerRollback).toHaveBeenCalledTimes(1);
});

test('only the triggers whose EVENTS include rollback should be notified', async () => {
    const updates = await ntfy('updates', { events: 'available' });
    const failures = await ntfy('failures', { events: 'failure' });
    const rollbacks = await ntfy('rollbacks', {
        events: 'available,rollback',
    });
    await emit(report());
    expect(updates).not.toHaveBeenCalled();
    expect(failures).not.toHaveBeenCalled();
    expect(rollbacks).toHaveBeenCalledTimes(1);
});

test('the wud.trigger.events label of the container should override EVENTS', async () => {
    const triggerRollback = await ntfy('labelled', { events: 'rollback' });
    await emit(report({ 'wud.trigger.ntfy.labelled.events': 'available' }));
    expect(triggerRollback).not.toHaveBeenCalled();
});

test('a trigger disabled for the container should not be notified', async () => {
    const triggerRollback = await ntfy('scoped', { events: 'rollback' });
    await emit(report({ 'wud.trigger.ntfy.scoped.enabled': 'false' }));
    expect(triggerRollback).not.toHaveBeenCalled();
});

test('a project rollback without a container should follow EVENTS only', async () => {
    const off = await ntfy('off', { events: 'available' });
    const on = await ntfy('on', { events: 'rollback' });
    await emit({
        scope: 'project',
        status: 'succeeded',
        composeFile: '/stack/compose.yml',
    } as RollbackReport);
    expect(off).not.toHaveBeenCalled();
    expect(on).toHaveBeenCalledTimes(1);
});
