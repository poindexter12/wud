import type { Logger } from 'pino';
import {
    getChangedRoles,
    getRoleContainer,
    validate,
    type Container,
} from '../model/container';
import { findRoleResults, getRoleLookupContainer } from './roleTagFilters';
import {
    getTagCandidates,
    removeExcludedTagResults,
} from './providers/docker/tagFilters';

const log = { warn: jest.fn(), debug: jest.fn() } as unknown as Logger;
const withinMajor = '^${major}\\.\\d+$';

function makeContainer(overrides: object = {}): Container {
    return validate({
        id: 'postgres-id',
        name: 'postgres',
        watcher: 'local',
        labels: { 'wud.update.tag.include': withinMajor },
        image: {
            id: 'image-id',
            registry: { name: 'hub', url: 'https://hub' },
            name: 'library/postgres',
            tag: { value: '17.2', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
        },
        result: { tag: '18.1' },
        ...overrides,
    });
}

/** Minimal version lookup, on the real candidate filtering. */
function lookup(tags: string[]) {
    return jest.fn(async (container: Container) => ({
        tag:
            getTagCandidates(container, tags, log)[0] ??
            container.image.tag.value,
        candidates: { major: 'ignored' },
    }));
}

describe('getRoleLookupContainer', () => {
    test('returns undefined when the role has no override', () => {
        expect(getRoleLookupContainer(makeContainer(), 'notify')).toBe(
            undefined,
        );
        expect(
            getRoleLookupContainer(makeContainer(), 'notify', {
                update: { taginclude: '^17' },
            }),
        ).toBe(undefined);
    });

    // [labels, central role rules, expected include, expected exclude]
    test.each([
        [{ 'wud.update.tag.include': 'L' }, {}, 'L', 'default-exclude'],
        [
            { 'wud.update.tag.include': 'L' },
            { update: { taginclude: 'C', tagexclude: 'C' } },
            'L',
            'C',
        ],
        [{}, { update: { taginclude: 'C' } }, 'C', 'default-exclude'],
        [{ 'getwud.app/update.tag.exclude': 'L' }, {}, 'default-include', 'L'],
        [
            { 'wud.update.tag.include': '' },
            { update: { taginclude: 'C', tagexclude: '' } },
            undefined,
            undefined,
        ],
    ])(
        'resolves %j with central rules %j',
        (labels, rules, includeTags, excludeTags) => {
            const container = makeContainer({
                labels,
                includeTags: 'default-include',
                excludeTags: 'default-exclude',
            });
            expect(
                getRoleLookupContainer(container, 'update', rules),
            ).toMatchObject({ includeTags, excludeTags });
        },
    );

    test('a role transform decides whether the tag is semver for that role', () => {
        const container = makeContainer({
            labels: {
                'wud.notify.tag.transform': String.raw`^build-(.*)$ => $1`,
            },
            image: {
                ...makeContainer().image,
                tag: { value: 'build-1.2.3', semver: false },
            },
            result: { tag: 'build-1.2.3' },
        });
        const roleContainer = getRoleLookupContainer(container, 'notify');
        expect(roleContainer?.image.tag.semver).toBe(true);
        expect(container.image.tag.semver).toBe(false);
    });
});

describe('findRoleResults', () => {
    test('looks up only the roles with an override', async () => {
        const find = lookup(['17.2', '17.4', '18.1']);
        await expect(findRoleResults(makeContainer(), find)).resolves.toEqual({
            update: { tag: '17.4' },
        });
        expect(find).toHaveBeenCalledTimes(1);

        find.mockClear();
        await expect(
            findRoleResults(makeContainer({ labels: {} }), find),
        ).resolves.toBeUndefined();
        expect(find).not.toHaveBeenCalled();
    });

    test('keeps the current tag when nothing matches the role filters', async () => {
        await expect(
            findRoleResults(makeContainer(), lookup(['17.2', '18.1'])),
        ).resolves.toEqual({ update: { tag: '17.2' } });
    });

    test('does not report a digest update when the lookup found none', async () => {
        const image = {
            ...makeContainer().image,
            digest: { watch: true, value: 'sha256:default', repo: 'sha256:r' },
        };
        const container = makeContainer({ image });
        // Both lookups run the same image, and compare it by different digests
        const roles = await findRoleResults(container, async (lookedUp) => {
            lookedUp.image.digest.value = 'sha256:role';
            return { tag: '17.2', digest: 'sha256:role' };
        });
        expect(roles).toEqual({ update: { tag: '17.2' } });

        container.result = { tag: '18.1', digest: 'sha256:major', roles };
        expect(container.updateAvailable).toBe(true);
        expect(getRoleContainer(container, 'update').updateAvailable).toBe(
            false,
        );
    });

    test('keeps a digest update of the current tag', async () => {
        const image = {
            ...makeContainer().image,
            digest: { watch: true, value: 'sha256:old', repo: 'sha256:r' },
        };
        const container = makeContainer({ image });
        const roles = await findRoleResults(container, async () => ({
            tag: '17.2',
            digest: 'sha256:new',
        }));
        container.result = { tag: '18.1', digest: 'sha256:major', roles };
        expect(getRoleContainer(container, 'update').updateKind).toMatchObject({
            kind: 'digest',
            remoteValue: 'sha256:new',
        });
    });

    test('uses the central rules of the role', async () => {
        await expect(
            findRoleResults(
                makeContainer({ labels: {} }),
                lookup(['17.2', '17.4', '18.1']),
                { update: { taginclude: withinMajor } },
            ),
        ).resolves.toEqual({ update: { tag: '17.4' } });
    });
});

describe('getRoleContainer', () => {
    test('returns the very same container without an override', () => {
        const container = makeContainer();
        expect(getRoleContainer(container, 'notify')).toBe(container);
    });

    test('computes the update from the role result', () => {
        const container = makeContainer({
            result: { tag: '18.1', roles: { update: { tag: '17.4' } } },
        });
        const roleContainer = getRoleContainer(container, 'update');
        expect(roleContainer.updateAvailable).toBe(true);
        expect(roleContainer.updateKind).toEqual({
            kind: 'tag',
            localValue: '17.2',
            remoteValue: '17.4',
            semverDiff: 'minor',
        });
        expect(container.updateKind.semverDiff).toBe('major');
        // Applying the role twice is harmless
        expect(
            getRoleContainer(roleContainer, 'update').updateKind.remoteValue,
        ).toBe('17.4');
    });

    test('has no update while the role has not been looked up', () => {
        const container = makeContainer();
        expect(container.updateAvailable).toBe(true);
        expect(getRoleContainer(container, 'update').updateAvailable).toBe(
            false,
        );
    });

    test('uses the cool-down of the update kind of the role', () => {
        const recent = new Date().toISOString();
        const container = makeContainer({
            delayMajor: '30d',
            delayMinor: '0s',
            delayFrom: 'detected',
            result: {
                tag: '18.1',
                detectedAt: recent,
                roles: { update: { tag: '17.4', detectedAt: recent } },
            },
        });
        expect(container.updateAvailable).toBe(false);
        expect(getRoleContainer(container, 'update').updateAvailable).toBe(
            true,
        );
    });

    test('evaluates the cool-down on the role result', () => {
        const container = makeContainer({
            delay: '7d',
            delayFrom: 'detected',
            result: {
                tag: '18.1',
                detectedAt: new Date().toISOString(),
                roles: {
                    update: {
                        tag: '17.4',
                        detectedAt: '2020-01-01T00:00:00.000Z',
                    },
                },
            },
        });
        expect(container.isCoolingDown).toBe(true);
        expect(getRoleContainer(container, 'update').isCoolingDown).toBe(false);
    });
});

describe('getChangedRoles', () => {
    const withUpdate = (tag: string, defaultTag = '18.1') =>
        makeContainer({
            result: { tag: defaultTag, roles: { update: { tag } } },
        });

    test('compares each role with its own previous result', () => {
        expect(getChangedRoles(makeContainer({ labels: {} }))).toBeUndefined();
        expect(getChangedRoles(withUpdate('17.4'))).toEqual({ update: true });
        expect(getChangedRoles(withUpdate('17.2'))).toEqual({ update: false });
        // Only the default result changed
        expect(
            getChangedRoles(withUpdate('17.4', '18.2'), withUpdate('17.4')),
        ).toEqual({ update: false });
        // Only the role result changed
        expect(getChangedRoles(withUpdate('17.5'), withUpdate('17.4'))).toEqual(
            { update: true },
        );
    });
});

describe('removeExcludedTagResults with roles', () => {
    test('resets a role result its filters no longer accept', () => {
        const container = makeContainer({
            result: { tag: '18.1', roles: { update: { tag: '18.1' } } },
        });
        expect(removeExcludedTagResults(container, log)).toBe(true);
        expect(container.result).toMatchObject({
            tag: '18.1',
            roles: { update: { tag: '17.2' } },
        });
    });

    test('adds a missing role, keeps a valid one and drops an unused one', () => {
        const rules = { update: { taginclude: withinMajor } };
        const added = makeContainer({ labels: {} });
        expect(removeExcludedTagResults(added, log, rules)).toBe(true);
        expect(added.result?.roles).toEqual({ update: { tag: '17.2' } });

        const result = { tag: '18.1', roles: { update: { tag: '17.4' } } };
        const kept = makeContainer({ labels: {}, result });
        expect(removeExcludedTagResults(kept, log, rules)).toBe(false);
        expect(kept.result?.roles).toEqual({ update: { tag: '17.4' } });

        const dropped = makeContainer({ labels: {}, result });
        expect(removeExcludedTagResults(dropped, log)).toBe(true);
        expect(dropped.result?.roles).toBeUndefined();
    });
});
