/** An empty `responseUrl` (a response that was not redirected, or a test double) counts as the same origin. */
export function isSameOrigin(requestUrl: string, responseUrl: string | undefined): boolean {
    if (!responseUrl) {
        return true;
    }
    try {
        return new URL(responseUrl).origin === new URL(requestUrl).origin;
    } catch {
        return false;
    }
}
