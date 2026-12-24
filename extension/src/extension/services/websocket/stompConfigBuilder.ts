import { IFrame, ReconnectionTimeMode, StompConfig } from '@stomp/stompjs';
import WebSocket from 'ws';

import type { AuthContext } from '@extension/services/auth';
import { getUserAgent } from '@extension/utils';

const INITIAL_RECONNECT_DELAY_MS = 500;
const MAX_RECONNECT_DELAY_MS = 10000;
const CONNECTION_TIMEOUT_MS = 10000;
const HEARTBEAT_INTERVAL_MS = 10000;

interface BuildStompConfigDeps {
    /** Generation captured at build time. Compared with currentGeneration() before every callback. */
    generation: number;
    /** The login for the first attempt, replaced by what `readAuth` returns before each one. */
    auth: AuthContext;
    readAuth(): Promise<AuthContext>;
    wsUrl: string;
    /** Read at callback time, so the orchestrator can invalidate this attempt. */
    currentGeneration(): number;
    onConnected(): void;
    onStompError(message: string): void;
    onWebSocketError(message: string): void;
    onDisconnected(): void;
    /** Fires immediately before each WebSocket construction, to reset per-attempt counters. */
    onWebSocketBeforeOpen(): void;
    /**
     * The server refused the upgrade with 401: the session behind the token has ended, and every
     * reconnect with the same headers would be refused the same way.
     */
    onUnauthorized(revision: number): void;
    log(message: string): void;
}

/**
 * The HTTP status the server answered a WebSocket upgrade with, or undefined for any other error.
 * `ws` reports a refused handshake only as the message `Unexpected server response: <status>`.
 */
export function handshakeRejectionStatus(err: Error): number | undefined {
    const match = /^Unexpected server response: (\d{3})$/.exec(err.message);
    return match ? Number(match[1]) : undefined;
}

/**
 * Construct the STOMP `Client` configuration for a single connect attempt.
 *
 * Each lifecycle callback is gated on the captured `generation` matching
 * `currentGeneration()` at fire time. This is how the orchestrator
 * invalidates an in-flight attempt during reconnect/disconnect without
 * tearing down the STOMP client mid-callback.
 */
export function buildStompConfig(deps: BuildStompConfigDeps): StompConfig {
    const { generation, wsUrl, currentGeneration, log } = deps;
    let auth = deps.auth;

    log(`Reconnect config: delay=${INITIAL_RECONNECT_DELAY_MS}ms, timeout=${CONNECTION_TIMEOUT_MS}ms, heartbeat=${HEARTBEAT_INTERVAL_MS}ms`);

    return {
        brokerURL: wsUrl,
        connectHeaders: {},
        reconnectDelay: INITIAL_RECONNECT_DELAY_MS,
        reconnectTimeMode: ReconnectionTimeMode.EXPONENTIAL,
        maxReconnectDelay: MAX_RECONNECT_DELAY_MS,
        connectionTimeout: CONNECTION_TIMEOUT_MS,
        heartbeatIncoming: HEARTBEAT_INTERVAL_MS,
        heartbeatOutgoing: HEARTBEAT_INTERVAL_MS,
        discardWebsocketOnCommFailure: true,

        beforeConnect: async () => {
            // STOMP also reconnects on its own, and the server may have renewed the token since the last attempt.
            try {
                auth = await deps.readAuth();
            } catch (err) {
                // A rejection here would end the reconnects for good.
                log(`Could not read the login, using the one of the last attempt: ${err}`);
            }
        },

        webSocketFactory: () => {
            deps.onWebSocketBeforeOpen();
            const { headers, revision } = auth;
            const ws = new WebSocket(wsUrl, {
                headers: {
                    ...headers,
                    'User-Agent': getUserAgent(),
                },
            });
            ws.on('error', (err) => {
                log(`WebSocket error: ${err.message}`);
                if (handshakeRejectionStatus(err) === 401 && currentGeneration() === generation) {
                    deps.onUnauthorized(revision);
                }
            });
            // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return -- STOMP library expects generic WebSocket type
            return ws as any;
        },

        onConnect: () => {
            if (currentGeneration() !== generation) { return; }
            deps.onConnected();
        },

        onStompError: (frame: IFrame) => {
            if (currentGeneration() !== generation) { return; }
            const body = frame.body ? ` body=${frame.body.substring(0, 500)}` : '';
            deps.onStompError(`STOMP error: ${frame.headers['message']}${body}`);
        },

        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- STOMP library onWebSocketError uses generic event type
        onWebSocketError: (event: any) => {
            if (currentGeneration() !== generation) { return; }
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- event shape is untyped
            const detail = event?.message || event?.type || 'unknown';
            deps.onWebSocketError(`WebSocket error: ${detail}`);
        },

        onDisconnect: () => {
            if (currentGeneration() !== generation) { return; }
            deps.onDisconnected();
        },

        onWebSocketClose: () => {
            if (currentGeneration() !== generation) { return; }
            deps.onDisconnected();
        },
    };
}
