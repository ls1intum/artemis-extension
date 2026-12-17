import * as assert from 'assert';
import * as sinon from 'sinon';

import { ExtensionMsg } from '@shared/messageContracts';
import { WebviewCmd } from '@shared/messageContracts/webviewCommands';

import { AiFeedbackCommands } from '@extension/controller/commands/aiFeedbackCommands';
import type { CommandContext } from '@extension/controller/commands/types';
import type { AiFeedbackService } from '@extension/services/aiFeedback';
import { LogCategory, logger } from '@extension/services/loggingService';

suite('AiFeedbackCommands', () => {
    let sandbox: sinon.SinonSandbox;
    let sendMessage: sinon.SinonStub;
    let aiFeedback: { request: sinon.SinonStub; loadItems: sinon.SinonStub; reveal: sinon.SinonStub };

    setup(() => {
        sandbox = sinon.createSandbox();
        sendMessage = sandbox.stub();
        aiFeedback = {
            request: sandbox.stub().resolves({ participationId: 7, outcome: 'accepted' }),
            loadItems: sandbox.stub().resolves([]),
            reveal: sandbox.stub().resolves(undefined),
        };
    });

    teardown(() => {
        sandbox.restore();
    });

    function handlers(withService = true) {
        const context = {
            sendMessage,
            aiFeedback: withService ? (aiFeedback as unknown as AiFeedbackService) : undefined,
        } as unknown as CommandContext;
        return new AiFeedbackCommands(context).getHandlers();
    }

    test('registers exactly the three AI feedback commands', () => {
        assert.deepStrictEqual(
            Object.keys(handlers()).sort(),
            [WebviewCmd.LoadAiFeedback, WebviewCmd.RequestAiFeedback, WebviewCmd.RevealAiFeedback].sort(),
        );
    });

    test('requestAiFeedback posts the request result', async () => {
        aiFeedback.request.resolves({ participationId: 7, outcome: 'failed', message: 'nope' });

        await handlers()[WebviewCmd.RequestAiFeedback]({
            type: 'command', command: WebviewCmd.RequestAiFeedback, payload: { exerciseId: 5, participationId: 7 },
        });

        sinon.assert.calledOnceWithExactly(aiFeedback.request, 5, 7);
        sinon.assert.calledOnceWithExactly(sendMessage, {
            type: ExtensionMsg.AiFeedbackRequestResult, participationId: 7, outcome: 'failed', message: 'nope',
        });
    });

    test('loadAiFeedback posts the items', async () => {
        const items = [{ feedbackId: 3, title: 'T', detail: 'D', hasThread: false }];
        aiFeedback.loadItems.resolves(items);

        await handlers()[WebviewCmd.LoadAiFeedback]({
            type: 'command', command: WebviewCmd.LoadAiFeedback, payload: { participationId: 7, resultId: 11, repositoryUri: 'https://r' },
        });

        sinon.assert.calledOnceWithExactly(aiFeedback.loadItems, 7, 11, 'https://r');
        sinon.assert.calledOnceWithExactly(sendMessage, {
            type: ExtensionMsg.AiFeedbackItems, participationId: 7, resultId: 11, items,
        });
    });

    test('loadAiFeedback logs a failure and posts aiFeedbackItemsFailed', async () => {
        const error = new Error('down');
        aiFeedback.loadItems.rejects(error);
        const logError = sandbox.stub(logger, 'error');

        await handlers()[WebviewCmd.LoadAiFeedback]({
            type: 'command', command: WebviewCmd.LoadAiFeedback, payload: { participationId: 7, resultId: 11 },
        });

        sinon.assert.calledOnceWithExactly(sendMessage, {
            type: ExtensionMsg.AiFeedbackItemsFailed, participationId: 7, resultId: 11,
        });
        sinon.assert.calledOnce(logError);
        assert.strictEqual(logError.firstCall.args[1], LogCategory.VIEW);
        assert.strictEqual(logError.firstCall.args[2], error);
    });

    test('revealAiFeedback reveals the item', async () => {
        await handlers()[WebviewCmd.RevealAiFeedback]({
            type: 'command', command: WebviewCmd.RevealAiFeedback, payload: { participationId: 7, feedbackId: 3 },
        });

        sinon.assert.calledOnceWithExactly(aiFeedback.reveal, 7, 3);
    });

    test('without the service every handler is a no-op', async () => {
        const map = handlers(false);

        await map[WebviewCmd.RequestAiFeedback]({
            type: 'command', command: WebviewCmd.RequestAiFeedback, payload: { exerciseId: 5, participationId: 7 },
        });
        await map[WebviewCmd.LoadAiFeedback]({
            type: 'command', command: WebviewCmd.LoadAiFeedback, payload: { participationId: 7, resultId: 11 },
        });
        await map[WebviewCmd.RevealAiFeedback]({
            type: 'command', command: WebviewCmd.RevealAiFeedback, payload: { participationId: 7, feedbackId: 3 },
        });

        sinon.assert.notCalled(sendMessage);
    });
});
