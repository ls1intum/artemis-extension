import * as vscode from 'vscode';
import * as assert from 'assert';
import * as sinon from 'sinon';

import { ExtensionUpdateGate, UPDATE_REQUIRED_KEY } from '@extension/services/extensionUpdateGate';
import * as theiaEnvironment from '@extension/theia/theiaEnvironment';
import * as serverUrl from '@extension/utils/serverUrl';

suite('ExtensionUpdateGate', () => {
    let sandbox: sinon.SinonSandbox;
    let gate: ExtensionUpdateGate;
    let server: string;
    let executeCommand: sinon.SinonStub;

    /** The last value of the context key that hides the views, `undefined` if it was never set. */
    const blocked = (): unknown => executeCommand.getCalls().filter(c => c.args[1] === UPDATE_REQUIRED_KEY).at(-1)?.args[2];

    setup(() => {
        sandbox = sinon.createSandbox();
        server = 'https://artemis.tum.de';
        sandbox.stub(vscode.window, 'registerTreeDataProvider').returns({ dispose: () => undefined });
        sandbox.stub(serverUrl, 'resolveServerUrl').callsFake(() => server);
        executeCommand = sandbox.stub(vscode.commands, 'executeCommand').resolves();
        gate = new ExtensionUpdateGate('aet-tum.iris-thaumantias');
    });

    teardown(() => {
        gate.dispose();
        sandbox.restore();
    });

    test('blocks only the server that asked for the update', () => {
        gate.require('https://artemis.tum.de');
        assert.strictEqual(blocked(), true);

        server = 'https://artemis.example.edu/';
        gate.refresh();
        assert.strictEqual(blocked(), false, 'another server accepts this version');

        server = 'https://artemis.tum.de/';
        gate.refresh();
        assert.strictEqual(blocked(), true, 'the check runs once per server, so the answer is remembered');
    });

    test('a late answer of the previous server does not block the current one', () => {
        gate.require('https://previous.example.edu');
        assert.strictEqual(blocked(), false);
    });

    test('never blocks or asks in an online IDE, where the user cannot update', async () => {
        sandbox.stub(theiaEnvironment, 'getTheiaEnvironment').returns({ isTheia: true } as ReturnType<typeof theiaEnvironment.getTheiaEnvironment>);
        const message = sandbox.stub(vscode.window, 'showInformationMessage').resolves();
        gate.require('https://artemis.tum.de');
        await gate.recommend('https://artemis.tum.de');
        assert.strictEqual(blocked(), undefined);
        sinon.assert.notCalled(message);
    });

    test('a recommendation opens the page of the extension on request', async () => {
        sandbox.stub(vscode.window, 'showInformationMessage').resolves('Show Update' as unknown as vscode.MessageItem);
        await gate.recommend('https://artemis.tum.de');
        sinon.assert.calledOnceWithExactly(executeCommand, 'extension.open', 'aet-tum.iris-thaumantias');
    });
});
