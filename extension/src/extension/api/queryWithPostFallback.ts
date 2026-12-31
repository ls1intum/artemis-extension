import { ApiError } from '@extension/types';

/** Answers of a server that does not know the HTTP method QUERY. */
const QUERY_REJECTED_STATUSES: ReadonlySet<number> = new Set([400, 405, 501]);

/**
 * Sends a request with QUERY, which Artemis supports since 10.11 (ls1intum/Artemis#15410), and with
 * POST to an older server.
 *
 * An older server does not answer 405: its firewall rejects the unknown method with 400 before any
 * handler runs. A current server answers 400 as well, for an invalid request, so a server counts as
 * old only once POST worked there.
 */
export class QueryWithPostFallback {
    /** Kept until the extension host ends, so that not every request is sent twice. */
    private readonly postOnlyServers = new Set<string>();

    async send(serverUrl: string, request: (method: 'QUERY' | 'POST') => Promise<Response>): Promise<Response> {
        if (!this.postOnlyServers.has(serverUrl)) {
            try {
                return await request('QUERY');
            } catch (err) {
                if (!(err instanceof ApiError) || !QUERY_REJECTED_STATUSES.has(err.status)) {
                    throw err;
                }
            }
        }
        const response = await request('POST');
        this.postOnlyServers.add(serverUrl);
        return response;
    }
}
