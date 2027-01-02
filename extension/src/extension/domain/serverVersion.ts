/** The oldest Artemis this extension works against. */
export const MIN_ARTEMIS_VERSION = '9.9.0';

const PART_COUNT = 3;

/** The numbers of a version such as "9.9.2". `undefined` if it does not start with a digit. */
function parseVersion(version: string): number[] | undefined {
    const trimmed = version.trim();

    // Leading-digit gate, before anything else. Without it the "empty segment is
    // 0" rule below would read '.9.9' as 0.9.9 and warn about a server that is
    // very likely fine.
    if (!/^\d/.test(trimmed)) {
        return undefined;
    }

    const parts = (/^[\d.]+/.exec(trimmed)?.[0] ?? '').split('.');
    return Array.from({ length: PART_COUNT }, (_, i) => {
        const parsed = Number.parseInt(parts[i] ?? '', 10);
        return Number.isNaN(parsed) ? 0 : parsed;
    });
}

/**
 * Whether `version` is `minimum` or newer.
 *
 * Unreadable input on either side answers `true`: nobody is warned or blocked
 * because of a version that cannot be compared.
 */
export function isVersionAtLeast(version: string | undefined, minimum: string | undefined): boolean {
    const actual = version === undefined ? undefined : parseVersion(version);
    const required = minimum === undefined ? undefined : parseVersion(minimum);
    if (!actual || !required) {
        return true;
    }

    for (let i = 0; i < PART_COUNT; i++) {
        if (actual[i] !== required[i]) {
            return actual[i] > required[i];
        }
    }
    return true;
}

/**
 * Whether an Artemis `build.version` is new enough for this extension.
 *
 * The boundary is `courses/{id}/exercises-for-overview`, which Artemis added in
 * 9.9. Below that the course contents do not load.
 *
 * Unreadable input answers `true`. The warning this gates is worth having only
 * when it is right: a student on a working server who is told to upgrade it has
 * been actively misled, which is worse than a student on an old server who is
 * merely not told why their course is empty.
 */
export function isSupportedVersion(version: string | undefined): boolean {
    return isVersionAtLeast(version, MIN_ARTEMIS_VERSION);
}
