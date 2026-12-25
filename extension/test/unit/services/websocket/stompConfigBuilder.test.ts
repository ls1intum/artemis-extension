import * as assert from 'assert';
import * as http from 'http';
import type { AddressInfo } from 'net';

import { buildStompConfig, handshakeRejectionStatus } from '@extension/services/websocket/stompConfigBuilder';

suite('buildStompConfig', () => {
    function makeDeps(overrides: Partial<Parameters<typeof buildStompConfig>[0]> = {}) {
        return {
            generation: 7,
            auth: { headers: { Cookie: 'jwt=abc' }, revision: 1 },
            readAuth: async () => ({ headers: { Cookie: 'jwt=abc' }, revision: 1 }),
            wsUrl: 'wss://example.com/websocket/websocket',
            currentGeneration: () => 7,
            onConnected: () => { /* spy */ },
            onStompError: (_msg: string) => { /* spy */ },
            onWebSocketError: (_msg: string) => { /* spy */ },
            onDisconnected: () => { /* spy */ },
            onWebSocketBeforeOpen: () => { /* spy */ },
            onUnauthorized: () => { /* spy */ },
            log: (_msg: string) => { /* spy */ },
            ...overrides,
        };
    }

    test('sets brokerURL to wsUrl and empty connectHeaders', () => {
        const cfg = buildStompConfig(makeDeps());
        assert.strictEqual(cfg.brokerURL, 'wss://example.com/websocket/websocket');
        assert.deepStrictEqual(cfg.connectHeaders, {});
    });

    test('onConnect callback gated by generation match', () => {
        let connectedCalls = 0;
        let current = 7;
        const cfg = buildStompConfig(makeDeps({
            currentGeneration: () => current,
            onConnected: () => { connectedCalls++; },
        }));

        cfg.onConnect!({} as any);
        assert.strictEqual(connectedCalls, 1);

        current = 8;
        cfg.onConnect!({} as any);
        assert.strictEqual(connectedCalls, 1, 'must not fire when generation differs');
    });

    test('onStompError callback gated by generation', () => {
        let lastError = '';
        let current = 7;
        const cfg = buildStompConfig(makeDeps({
            currentGeneration: () => current,
            onStompError: (msg) => { lastError = msg; },
        }));

        cfg.onStompError!({ headers: { message: 'broker rejected' }, body: '' } as any);
        assert.ok(lastError.includes('broker rejected'));

        current = 8;
        cfg.onStompError!({ headers: { message: 'ignored' }, body: '' } as any);
        assert.ok(!lastError.includes('ignored'));
    });

    test('onWebSocketError extracts message or type from event', () => {
        let lastError = '';
        const cfg = buildStompConfig(makeDeps({
            onWebSocketError: (msg) => { lastError = msg; },
        }));

        cfg.onWebSocketError!({ message: 'ECONNREFUSED' } as any);
        assert.ok(lastError.includes('ECONNREFUSED'));

        cfg.onWebSocketError!({ type: 'error' } as any);
        assert.ok(lastError.includes('error'));

        cfg.onWebSocketError!({} as any);
        assert.ok(lastError.includes('unknown'));
    });

    test('onWebSocketError gated by generation', () => {
        let calls = 0;
        let current = 7;
        const cfg = buildStompConfig(makeDeps({
            currentGeneration: () => current,
            onWebSocketError: () => { calls++; },
        }));
        cfg.onWebSocketError!({ message: 'x' } as any);
        assert.strictEqual(calls, 1);
        current = 8;
        cfg.onWebSocketError!({ message: 'x' } as any);
        assert.strictEqual(calls, 1, 'must not fire when generation differs');
    });

    test('onDisconnect gated by generation', () => {
        let calls = 0;
        let current = 7;
        const cfg = buildStompConfig(makeDeps({
            currentGeneration: () => current,
            onDisconnected: () => { calls++; },
        }));
        cfg.onDisconnect!({} as any);
        assert.strictEqual(calls, 1);
        current = 8;
        cfg.onDisconnect!({} as any);
        assert.strictEqual(calls, 1, 'must not fire when generation differs');
    });

    test('onWebSocketClose gated by generation', () => {
        let calls = 0;
        let current = 7;
        const cfg = buildStompConfig(makeDeps({
            currentGeneration: () => current,
            onDisconnected: () => { calls++; },
        }));
        cfg.onWebSocketClose!({} as any);
        assert.strictEqual(calls, 1);
        current = 8;
        cfg.onWebSocketClose!({} as any);
        assert.strictEqual(calls, 1, 'must not fire when generation differs');
    });

    test('webSocketFactory invokes onWebSocketBeforeOpen each call', () => {
        let beforeOpenCalls = 0;
        const cfg = buildStompConfig(makeDeps({
            onWebSocketBeforeOpen: () => { beforeOpenCalls++; },
        }));

        // Wrap to swallow constructor exceptions from `new WebSocket(...)`
        // (the fake URL won't resolve, but the hook still fires first).
        try { cfg.webSocketFactory!(); } catch { /* ignore */ }
        try { cfg.webSocketFactory!(); } catch { /* ignore */ }
        assert.strictEqual(beforeOpenCalls, 2);
    });
    suite('refused handshake', () => {
        let server: http.Server;
        let wsUrl: string;
        let upgradeStatus: string;
        let seenHeaders: http.IncomingHttpHeaders | undefined;

        setup(async () => {
            upgradeStatus = '401 Unauthorized';
            seenHeaders = undefined;
            server = http.createServer();
            server.on('upgrade', (req, socket) => {
                seenHeaders = req.headers;
                socket.end(`HTTP/1.1 ${upgradeStatus}\r\nConnection: close\r\n\r\n`);
            });
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
            wsUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/websocket/websocket`;
        });

        teardown(async () => {
            await new Promise<void>(resolve => server.close(() => resolve()));
        });

        async function attempt(overrides: Partial<Parameters<typeof buildStompConfig>[0]>): Promise<void> {
            await connectOnce(buildStompConfig(makeDeps({ wsUrl, ...overrides })));
        }

        /** What STOMP does for the first connect and for every reconnect. */
        async function connectOnce(cfg: ReturnType<typeof buildStompConfig>): Promise<void> {
            await cfg.beforeConnect?.();
            const ws = cfg.webSocketFactory!() as { on(event: string, cb: () => void): void };
            await new Promise<void>(resolve => ws.on('close', resolve));
        }

        test('every attempt uses the login of that moment', async () => {
            let auth = { headers: { Cookie: 'jwt=old' }, revision: 1 };
            const refused: number[] = [];
            const cfg = buildStompConfig(makeDeps({ wsUrl, auth, readAuth: async () => auth, onUnauthorized: revision => { refused.push(revision); } }));

            await connectOnce(cfg);
            assert.strictEqual(seenHeaders?.['cookie'], 'jwt=old');

            auth = { headers: { Cookie: 'jwt=renewed' }, revision: 2 };
            await connectOnce(cfg);
            assert.strictEqual(seenHeaders?.['cookie'], 'jwt=renewed');
            assert.deepStrictEqual(refused, [1, 2], 'a refusal belongs to the login that was sent');
        });

        test('a login that cannot be read does not end the reconnects', async () => {
            await attempt({ readAuth: async () => { throw new Error('keychain unavailable'); } });
            assert.strictEqual(seenHeaders?.['cookie'], 'jwt=abc');
        });

        test('a 401 on the upgrade reports the session as ended', async () => {
            let calls = 0;
            await attempt({ onUnauthorized: () => { calls++; } });
            assert.strictEqual(calls, 1);
            assert.strictEqual(seenHeaders?.['cookie'], 'jwt=abc', 'the credential is sent in the mode\'s own format');
        });

        test('a 403 or a server error on the upgrade is not a session end', async () => {
            let calls = 0;
            for (const status of ['403 Forbidden', '503 Service Unavailable']) {
                upgradeStatus = status;
                await attempt({ onUnauthorized: () => { calls++; } });
            }
            assert.strictEqual(calls, 0);
        });

        test('a 401 for a superseded attempt is ignored', async () => {
            let calls = 0;
            await attempt({ currentGeneration: () => 8, onUnauthorized: () => { calls++; } });
            assert.strictEqual(calls, 0);
        });
    });

    test('handshakeRejectionStatus reads only the status of a refused upgrade', () => {
        assert.strictEqual(handshakeRejectionStatus(new Error('Unexpected server response: 401')), 401);
        assert.strictEqual(handshakeRejectionStatus(new Error('Unexpected server response: 503')), 503);
        assert.strictEqual(handshakeRejectionStatus(new Error('connect ECONNREFUSED 127.0.0.1:1')), undefined);
        assert.strictEqual(handshakeRejectionStatus(new Error('Opening handshake has timed out')), undefined);
    });
});
