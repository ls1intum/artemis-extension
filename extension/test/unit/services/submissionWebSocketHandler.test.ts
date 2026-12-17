import * as assert from 'assert';
import * as sinon from 'sinon';

import { ExtensionMsg } from '@shared/messageContracts';

import type { ProgrammingSubmission, ResultDTO } from '@extension/domain';
import { SubmissionWebSocketHandler } from '@extension/services/ui/submissionWebSocketHandler';

function makeResult(): ResultDTO {
    return {
        id: 1,
        completionDate: new Date().toISOString(),
        successful: true,
        score: 100,
        testCaseCount: 5,
        passedTestCaseCount: 5,
        codeIssueCount: 0,
        feedbacks: [],
        participation: { id: 42 },
        submission: { buildFailed: false },
    } as unknown as ResultDTO;
}

suite('SubmissionWebSocketHandler', () => {
    let sandbox: sinon.SinonSandbox;

    setup(() => { sandbox = sinon.createSandbox(); });
    teardown(() => { sandbox.restore(); });

    test('handleNewResult posts a WebsocketUpdate message of type newResult', () => {
        const postMessage = sandbox.stub();
        const handler = new SubmissionWebSocketHandler(postMessage, sandbox.stub());

        handler.handleNewResult(makeResult());

        sinon.assert.calledOnce(postMessage);
        sinon.assert.calledWith(
            postMessage,
            sinon.match({ type: ExtensionMsg.WebsocketUpdate, updateType: 'newResult' }),
        );
    });

    test('onNewAthenaResult broadcasts an athenaResult update and triggers no build callback', () => {
        const postMessage = sandbox.stub();
        const broadcast = sandbox.stub();
        const onBuildResult = sandbox.stub();
        const onResultReceived = sandbox.stub();
        const handler = new SubmissionWebSocketHandler(postMessage, broadcast, onBuildResult, onResultReceived);
        const r = { ...makeResult(), assessmentType: 'AUTOMATIC_ATHENA' } as ResultDTO;

        handler.createHandler().onNewAthenaResult?.(r);

        sinon.assert.notCalled(postMessage);
        sinon.assert.calledOnce(broadcast);
        const msg = broadcast.firstCall.args[0];
        assert.strictEqual(msg.type, ExtensionMsg.WebsocketUpdate);
        assert.strictEqual(msg.updateType, 'athenaResult');
        assert.strictEqual(msg.data.assessmentType, 'AUTOMATIC_ATHENA');
        assert.strictEqual(msg.data.participationId, 42);
        sinon.assert.notCalled(onBuildResult);
        sinon.assert.notCalled(onResultReceived);
    });

    test('onNewAthenaResult hands the summary to _onAthenaResult before the broadcast', () => {
        const order: string[] = [];
        const broadcast = sandbox.stub().callsFake(() => { order.push('broadcast'); });
        const onAthenaResult = sandbox.stub().callsFake(() => { order.push('store'); });
        const handler = new SubmissionWebSocketHandler(sandbox.stub(), broadcast, undefined, undefined, onAthenaResult);

        handler.createHandler().onNewAthenaResult?.({ ...makeResult(), assessmentType: 'AUTOMATIC_ATHENA' } as ResultDTO);

        assert.deepStrictEqual(order, ['store', 'broadcast']);
        assert.strictEqual(onAthenaResult.firstCall.args[0], broadcast.firstCall.args[0].data);
    });

    test('handleNewSubmission drops nested Athena results and forwards submitted', () => {
        const postMessage = sandbox.stub();
        const handler = new SubmissionWebSocketHandler(postMessage, sandbox.stub());

        handler.handleNewSubmission({
            id: 5,
            submitted: true,
            results: [
                { id: 1, assessmentType: 'AUTOMATIC' },
                { id: 2, assessmentType: 'AUTOMATIC_ATHENA' },
            ],
        } as unknown as ProgrammingSubmission);

        const msg = postMessage.firstCall.args[0];
        assert.strictEqual(msg.updateType, 'newSubmission');
        assert.deepStrictEqual(msg.data.results.map((r: { id: number }) => r.id), [1]);
        assert.strictEqual(msg.data.submitted, true);
    });

    test('handleNewResult calls _onBuildResult with the result', () => {
        const postMessage = sandbox.stub();
        const onBuildResult = sandbox.stub();
        const handler = new SubmissionWebSocketHandler(postMessage, sandbox.stub(), onBuildResult);
        const r = makeResult();

        handler.handleNewResult(r);

        sinon.assert.calledOnceWithExactly(onBuildResult, r);
    });

    test('handleNewResult calls _onResultReceived with the result', () => {
        const postMessage = sandbox.stub();
        const onBuildResult = sandbox.stub();
        const onResultReceived = sandbox.stub();
        const handler = new SubmissionWebSocketHandler(postMessage, sandbox.stub(), onBuildResult, onResultReceived);
        const r = makeResult();

        handler.handleNewResult(r);

        sinon.assert.calledOnceWithExactly(onResultReceived, r);
    });

    test('handleNewResult invokes callbacks in order: postMessage, _onBuildResult, _onResultReceived', () => {
        const order: string[] = [];
        const postMessage = sandbox.stub().callsFake(() => { order.push('post'); });
        const onBuildResult = sandbox.stub().callsFake(() => { order.push('build'); });
        const onResultReceived = sandbox.stub().callsFake(() => { order.push('refresh'); });
        const handler = new SubmissionWebSocketHandler(postMessage, sandbox.stub(), onBuildResult, onResultReceived);

        handler.handleNewResult(makeResult());

        assert.deepStrictEqual(order, ['post', 'build', 'refresh']);
    });

    test('handleNewResult tolerates missing optional callbacks', () => {
        const postMessage = sandbox.stub();
        const handler = new SubmissionWebSocketHandler(postMessage, sandbox.stub());

        // Must not throw.
        handler.handleNewResult(makeResult());

        sinon.assert.calledOnce(postMessage);
    });
});
