import log from '../log';
import * as storeContainer from '../store/container';
import { validate, type Container } from '../model/container';
import Kubernetes from './providers/kubernetes/Kubernetes';
import Nomad from './providers/nomad/Nomad';
import Swarm from './providers/swarm/Swarm';

jest.mock('@kubernetes/client-node', () => ({}));
jest.mock('../event');
jest.mock('../store/container');
jest.mock('../registry');

describe.each([
    ['kubernetes', Kubernetes],
    ['nomad', Nomad],
    ['swarm', Swarm],
])('tag filters by role (%s)', (_name, WatcherClass) => {
    test('a check should report the result of the role', async () => {
        const watcher = new WatcherClass();
        watcher.log = log;
        watcher.configuration = {} as typeof watcher.configuration;
        // The newest tag, unless the role filters are applied
        jest.spyOn(watcher, 'findNewVersion').mockImplementation(
            async (container: Container) => ({
                tag: container.includeTags === '^17' ? '17.4' : '18.1',
            }),
        );
        const container = validate({
            id: 'postgres-id',
            name: 'postgres',
            watcher: 'test',
            labels: { 'getwud.app/update.tag.include': '^17' },
            image: {
                id: 'image-id',
                registry: { name: 'hub', url: 'https://hub' },
                name: 'library/postgres',
                tag: { value: '17.2', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
            result: { tag: '17.2' },
        });
        jest.mocked(storeContainer.getContainer).mockReturnValue(
            validate({ ...container }),
        );
        jest.mocked(storeContainer.updateContainer).mockImplementation(
            (updated) => updated,
        );

        await expect(watcher.watchContainer(container)).resolves.toMatchObject({
            changed: true,
            changedRoles: { update: true },
            container: {
                result: { tag: '18.1', roles: { update: { tag: '17.4' } } },
            },
        });
    });
});
