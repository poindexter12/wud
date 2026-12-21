import { parse as parseSemver, transform as transformTag } from '../tag';
import {
    getBaselineTag,
    getRoleLabel,
    isCandidateUpdateAvailable,
    TAG_ROLES,
    type Container,
    type ContainerResult,
    type TagRole,
} from '../model/container';

interface RoleTagFilters {
    taginclude?: string;
    tagexclude?: string;
}

/** Central tag filters by role. */
export type RoleTagRules = Partial<Record<TagRole, RoleTagFilters>>;

/**
 * Get the container as seen by the version lookup of a role: same container,
 * with the tag filters of that role.
 * Each field falls back from the role label to the central role setting, then
 * to the default filter already resolved on the container. An empty value
 * clears the filter.
 * @returns undefined when nothing is overridden for the role
 */
export function getRoleLookupContainer(
    container: Container,
    role: TagRole,
    rules?: RoleTagRules,
): Container | undefined {
    const include =
        getRoleLabel(container, role, 'include') ?? rules?.[role]?.taginclude;
    const exclude =
        getRoleLabel(container, role, 'exclude') ?? rules?.[role]?.tagexclude;
    const transform = getRoleLabel(container, role, 'transform');
    if (
        include === undefined &&
        exclude === undefined &&
        transform === undefined
    ) {
        return undefined;
    }

    const transformTags = (transform ?? container.transformTags) || undefined;
    return {
        ...container,
        includeTags: (include ?? container.includeTags) || undefined,
        excludeTags: (exclude ?? container.excludeTags) || undefined,
        transformTags,
        image: {
            ...container.image,
            digest: { ...container.image.digest },
            tag: {
                ...container.image.tag,
                semver:
                    transform === undefined
                        ? container.image.tag.semver
                        : Boolean(
                              parseSemver(
                                  transformTag(
                                      transformTags,
                                      getBaselineTag(container),
                                      container,
                                  ),
                              ),
                          ),
            },
        },
    };
}

/**
 * Find the result of each role that overrides the default tag filters.
 * @param findNewVersion the version lookup of the watcher
 */
export async function findRoleResults(
    container: Container,
    findNewVersion: (container: Container) => Promise<ContainerResult>,
    rules?: RoleTagRules,
): Promise<ContainerResult['roles']> {
    const roles: NonNullable<ContainerResult['roles']> = {};
    for (const role of TAG_ROLES) {
        const roleContainer = getRoleLookupContainer(container, role, rules);
        if (roleContainer) {
            const result = { ...(await findNewVersion(roleContainer)) };
            delete result.candidates;
            // The lookup may resolve another digest for the running image than
            // the default one did: do not leave it to a later comparison.
            roles[role] = isCandidateUpdateAvailable({
                ...roleContainer,
                result,
            })
                ? result
                : { tag: result.tag };
        }
    }
    return Object.keys(roles).length > 0 ? roles : undefined;
}
