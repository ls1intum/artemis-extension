import * as vscode from 'vscode';
import * as assert from 'assert';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as sinon from 'sinon';

import { AuthManager } from '@extension/services/auth/authManager';
import { ArtemisWebsocketService } from '@extension/services/websocket/artemisWebsocketService';
import { CONFIG } from '@extension/utils';
import { MockExtensionContext } from '@test/unit/mocks/vscodeMocks';

suite('ArtemisWebsocketService refused handshake', () => {
    let sandbox: sinon.SinonSandbox;
    let server: http.Server;
    let upgrades: number;
    let context: MockExtensionContext;
    let authManager: AuthManager;
    let service: ArtemisWebsocketService | undefined;

    const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

    async function until(condition: () => boolean, what: string): Promise<void> {
        for (let waited = 0; waited < 5000; waited += 25) {
            if (condition()) { return; }
            await sleep(25);
        }
        assert.fail(`timed out waiting for ${what}`);
    }

    setup(async () => {
        sandbox = sinon.createSandbox();
        upgrades = 0;
        server = http.createServer();
        server.on('upgrade', (_req, socket) => {
            upgrades++;
            socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        sandbox.stub(vscode.workspace, 'getConfiguration').returns({ get: () => serverUrl } as any);

        context = new MockExtensionContext();
        authManager = new AuthManager(context);
    });

    teardown(async () => {
        await service?.disconnect();
        service?.dispose();
        service = undefined;
        sandbox.restore();
        await new Promise<void>(resolve => server.close(() => resolve()));
    });

    test('a 401 on the handshake ends the session and stops reconnecting with the dead token', async () => {
        await authManager.storeArtemisCredentials('jwt=dead', true);
        const reported: number[] = [];
        service = new ArtemisWebsocketService(authManager, async revision => {
            reported.push(revision);
            return authManager.clearIfUnchanged(revision);
        });

        void service.connect().catch(() => { /* the refused connect rejects; this test reads the outcome */ });
        await until(() => reported.length > 0, 'the session-ended report');

        // STOMP would retry after its 500 ms reconnect delay. Wait past it.
        await sleep(1500);

        assert.strictEqual(upgrades, 1, 'a dead token must not be retried');
        assert.deepStrictEqual(reported.length, 1);
        assert.strictEqual(await context.secrets.get(CONFIG.SECRET_KEYS.ARTEMIS_TOKEN), undefined);
        assert.strictEqual(service.connectionState, 'disconnected');
    });
});
