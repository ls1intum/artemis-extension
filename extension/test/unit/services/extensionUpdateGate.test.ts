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
    let message: sinon.SinonStub;

    /** The last value of the context key that hides the views, `undefined` if it was never set. */
    const blocked = (): unknown => executeCommand.getCalls().filter(c => c.args[1] === UPDATE_REQUIRED_KEY).at(-1)?.args[2];

    setup(() => {
        sandbox = sinon.createSandbox();
        server = 'https://artemis.tum.de';
        sandbox.stub(vscode.window, 'registerTreeDataProvider').returns({ dispose: () => undefined });
        sandbox.stub(serverUrl, 'resolveServerUrl').callsFake(() => server);
        executeCommand = sandbox.stub(vscode.commands, 'executeCommand').resolves();
        message = sandbox.stub(vscode.window, 'showInformationMessage').resolves();
        gate = new ExtensionUpdateGate('aet-tum.iris-thaumantias');
    });

    teardown(() => {
        gate.dispose();
        sandbox.restore();
    });

    test('starts unblocked, because VS Code keeps the key when only the extensions are restarted after an update', () => {
        assert.strictEqual(blocked(), false);
    });

    test('a required update is also announced, because the sidebar may be closed', async () => {
        message.resolves('Show Update');
        gate.require('https://artemis.tum.de');
        await new Promise(resolve => setImmediate(resolve));
        sinon.assert.calledOnce(message);
        sinon.assert.calledWithExactly(executeCommand, 'extension.open', 'aet-tum.iris-thaumantias');
    });

    test('leads to the update view only while the connected server is blocked', () => {
        assert.strictEqual(gate.reveal(), false);
        gate.require('https://artemis.tum.de');
        assert.strictEqual(gate.reveal(), true);
        sinon.assert.calledWithExactly(executeCommand, 'artemis.updateRequiredView.focus');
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
        sinon.assert.notCalled(message);
    });

    test('never blocks or asks in an online IDE, where the user cannot update', async () => {
        sandbox.stub(theiaEnvironment, 'getTheiaEnvironment').returns({ isTheia: true } as ReturnType<typeof theiaEnvironment.getTheiaEnvironment>);
        gate.require('https://artemis.tum.de');
        await gate.recommend('https://artemis.tum.de');
        assert.strictEqual(blocked(), false);
        sinon.assert.notCalled(message);
    });

    test('a recommendation opens the page of the extension on request', async () => {
        message.resolves('Show Update');
        await gate.recommend('https://artemis.tum.de');
        sinon.assert.calledWithExactly(executeCommand, 'extension.open', 'aet-tum.iris-thaumantias');
    });
});
