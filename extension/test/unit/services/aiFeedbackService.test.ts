import * as vscode from 'vscode';
import * as assert from 'assert';
import * as sinon from 'sinon';

import type { AiFeedbackItem } from '@shared/messageContracts';
import type { FeedbackSummary } from '@shared/types/apiResponses';

import type { ArtemisApiService } from '@extension/api';
import { ApiError } from '@extension/domain/errors';
import type { AiFeedbackThreads } from '@extension/services/aiFeedback';
import { AiFeedbackService } from '@extension/services/aiFeedback';
import { AI_CHOICE_SETTINGS_PATH } from '@extension/services/iris/chat/aiChoice';

const REPO = 'https://artemis.example/git/prog1/prog1-student.git';
const ROOT = vscode.Uri.file('/workspace/repo');

suite('AiFeedbackService', () => {
    let sandbox: sinon.SinonSandbox;
    let showErrorMessage: sinon.SinonStub;
    let showInformationMessage: sinon.SinonStub;
    let api: { requestAiFeedback: sinon.SinonStub; getResultDetails: sinon.SinonStub; getLongFeedback: sinon.SinonStub };
    let checkAiChoice: sinon.SinonStub;
    let getWorkspaceRoot: sinon.SinonStub;
    let getWorkspaceRepositoryUrl: sinon.SinonStub;
    let threads: { show: sinon.SinonStub; reveal: sinon.SinonStub; clear: sinon.SinonStub; dispose: sinon.SinonStub };
    let service: AiFeedbackService;

    setup(() => {
        sandbox = sinon.createSandbox();
        showErrorMessage = sandbox.stub(vscode.window, 'showErrorMessage').resolves(undefined as never);
        showInformationMessage = sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined as never);
        api = {
            requestAiFeedback: sandbox.stub().resolves(undefined),
            getResultDetails: sandbox.stub().resolves([]),
            getLongFeedback: sandbox.stub().resolves('long text'),
        };
        checkAiChoice = sandbox.stub().resolves('opted-in');
        getWorkspaceRoot = sandbox.stub().returns(ROOT);
        getWorkspaceRepositoryUrl = sandbox.stub().resolves(REPO);
        threads = {
            show: sandbox.stub().callsFake(async (_root: vscode.Uri, items: AiFeedbackItem[]) =>
                new Set(items.filter(i => i.location).map(i => i.feedbackId))),
            reveal: sandbox.stub().resolves(true),
            clear: sandbox.stub(),
            dispose: sandbox.stub(),
        };
        service = new AiFeedbackService({
            api: api as unknown as ArtemisApiService,
            checkAiChoice,
            getWorkspaceRoot,
            getWorkspaceRepositoryUrl,
            threads: threads as unknown as AiFeedbackThreads,
        });
    });

    teardown(() => {
        service.dispose();
        sandbox.restore();
    });

    suite('request', () => {
        test('no AI choice: sends nothing and points to the settings', async () => {
            checkAiChoice.resolves('none');

            const result = await service.request(5, 7);

            sinon.assert.notCalled(api.requestAiFeedback);
            assert.deepStrictEqual(result, {
                participationId: 7,
                outcome: 'failed',
                message: 'AI feedback needs your AI choice. Make it in your Artemis settings, then try again.',
                settingsPath: AI_CHOICE_SETTINGS_PATH,
            });
        });

        test('chose no AI: sends nothing and points to the settings', async () => {
            checkAiChoice.resolves('no-ai');

            const result = await service.request(5, 7);

            sinon.assert.notCalled(api.requestAiFeedback);
            assert.deepStrictEqual(result, {
                participationId: 7,
                outcome: 'failed',
                message: 'You chose not to use AI in Artemis. You can change this in your Artemis settings.',
                settingsPath: AI_CHOICE_SETTINGS_PATH,
            });
        });

        test('unreadable AI choice: sends nothing and asks to retry', async () => {
            checkAiChoice.resolves('unknown');

            const result = await service.request(5, 7);

            sinon.assert.notCalled(api.requestAiFeedback);
            assert.deepStrictEqual(result, {
                participationId: 7,
                outcome: 'failed',
                message: 'Could not check your AI choice in Artemis. Try again.',
            });
        });

        test('200: accepted', async () => {
            const result = await service.request(5, 7);

            sinon.assert.calledOnceWithExactly(api.requestAiFeedback, 5, 7);
            assert.deepStrictEqual(result, { participationId: 7, outcome: 'accepted' });
        });

        const failedKeys: Array<[string, string]> = [
            ['feedbackRequestAlreadySent', 'A request for AI feedback is already running.'],
            ['maxAthenaResultsReached', 'You have used all 10 AI feedback requests for this exercise.'],
            ['dueDateOver.feedbackRequestAfterDueDate', 'The due date has passed, so AI feedback is no longer available for this participation.'],
            ['noSubmissionExists', 'Submit your code first, then request AI feedback.'],
        ];
        for (const [errorKey, message] of failedKeys) {
            test(`errorKey ${errorKey}: failed with its message`, async () => {
                api.requestAiFeedback.rejects(new ApiError('Bad request', 400, 'server text', errorKey));

                const result = await service.request(5, 7);

                assert.deepStrictEqual(result, { participationId: 7, outcome: 'failed', message });
                sinon.assert.notCalled(showErrorMessage);
                sinon.assert.notCalled(showInformationMessage);
            });
        }

        const unavailableKeys = [
            'feedbackRequest.athenaNotEnabled',
            'feedbackRequest.notEnabled',
            'feedbackRequest.manualAssessmentRequired',
            'feedbackRequest.notAvailableInExam',
            'feedbackRequest.unsupportedExerciseType',
            'feedbackRequest.programmingExercisesDisabled',
        ];
        for (const errorKey of unavailableKeys) {
            test(`errorKey ${errorKey}: unavailable`, async () => {
                api.requestAiFeedback.rejects(new ApiError('Bad request', 400, undefined, errorKey));

                const result = await service.request(5, 7);

                assert.deepStrictEqual(result, {
                    participationId: 7,
                    outcome: 'unavailable',
                    message: 'AI feedback is not available for this exercise.',
                });
            });
        }

        test('404: unavailable', async () => {
            api.requestAiFeedback.rejects(new ApiError('Not found', 404));

            const result = await service.request(5, 7);

            assert.strictEqual(result.outcome, 'unavailable');
            assert.strictEqual(result.message, 'AI feedback is not available for this exercise.');
        });

        test('unavailable shows its message on every request', async () => {
            api.requestAiFeedback.rejects(new ApiError('Not found', 404));

            await service.request(5, 7);
            await service.request(6, 8);

            sinon.assert.calledTwice(showInformationMessage);
            sinon.assert.alwaysCalledWithExactly(showInformationMessage, 'AI feedback is not available for this exercise.');
        });

        test('a failure that is not an ApiError fails with its message and an error toast', async () => {
            api.requestAiFeedback.rejects(new Error('socket hang up'));

            const result = await service.request(5, 7);

            assert.deepStrictEqual(result, { participationId: 7, outcome: 'failed', message: 'socket hang up' });
            sinon.assert.calledOnceWithExactly(showErrorMessage, 'socket hang up');
        });

        test('any other ApiError fails with its message and no toast', async () => {
            api.requestAiFeedback.rejects(new ApiError('Request failed: 500', 500, undefined, 'internalServerError'));

            const result = await service.request(5, 7);

            assert.deepStrictEqual(result, { participationId: 7, outcome: 'failed', message: 'Request failed: 500' });
            sinon.assert.notCalled(showErrorMessage);
            sinon.assert.notCalled(showInformationMessage);
        });
    });

    suite('loadItems', () => {
        const feedbacks: FeedbackSummary[] = [
            { id: 1, text: 'NonGradedFeedbackSuggestion:Unclassified', detailText: 'u', reference: 'file:src/A.java_line:3' },
            { id: 2, text: 'NonGradedFeedbackSuggestion:Low one', detailText: 'l', severity: 'low' },
            { id: 3, text: 'NonGradedFeedbackSuggestion:High one', detailText: 'preview', severity: 'high', reference: 'file:src/B.java_line:4-6', hasLongFeedbackText: true },
            { id: 4, text: 'NonGradedFeedbackSuggestion:Medium one', detailText: 'm', severity: 'medium', reference: 'file:src/C.java_line:0' },
        ];

        test('builds items in severity order with title, long detail, severity and location', async () => {
            api.getResultDetails.resolves(feedbacks);

            const items = await service.loadItems(7, 11, REPO);

            sinon.assert.calledOnceWithExactly(api.getResultDetails, 7, 11);
            sinon.assert.calledOnceWithExactly(api.getLongFeedback, 3);
            assert.deepStrictEqual(items, [
                { feedbackId: 3, title: 'High one', detail: 'long text', severity: 'high', location: { path: 'src/B.java', startLine: 4, endLine: 6 }, hasThread: true },
                { feedbackId: 4, title: 'Medium one', detail: 'm', severity: 'medium', location: { path: 'src/C.java', startLine: 0, endLine: 0 }, hasThread: true },
                { feedbackId: 2, title: 'Low one', detail: 'l', severity: 'low', location: undefined, hasThread: false },
                { feedbackId: 1, title: 'Unclassified', detail: 'u', severity: undefined, location: { path: 'src/A.java', startLine: 3, endLine: 3 }, hasThread: true },
            ]);
        });

        test('a failed long-text request keeps the preview', async () => {
            api.getResultDetails.resolves([feedbacks[2]]);
            api.getLongFeedback.rejects(new Error('boom'));

            const items = await service.loadItems(7, 11, REPO);

            assert.strictEqual(items[0].detail, 'preview');
        });

        test('matching repository: replaces the threads and sets hasThread from the returned ids', async () => {
            api.getResultDetails.resolves(feedbacks);
            threads.show.resolves(new Set([4]));

            const items = await service.loadItems(7, 11, 'https://student@artemis.example/git/prog1/prog1-student');

            sinon.assert.calledOnce(threads.show);
            assert.strictEqual(threads.show.firstCall.args[0], ROOT);
            assert.deepStrictEqual(items.map(i => [i.feedbackId, i.hasThread]), [[3, false], [4, true], [2, false], [1, false]]);
        });

        test('other repository: no thread, existing threads untouched', async () => {
            api.getResultDetails.resolves(feedbacks);

            const items = await service.loadItems(7, 11, 'https://artemis.example/git/prog1/prog1-other.git');

            sinon.assert.notCalled(threads.show);
            sinon.assert.notCalled(threads.clear);
            assert.ok(items.every(i => !i.hasThread));
        });

        test('no repository URI: no thread, existing threads untouched', async () => {
            api.getResultDetails.resolves(feedbacks);

            const items = await service.loadItems(7, 11, undefined);

            sinon.assert.notCalled(threads.show);
            sinon.assert.notCalled(threads.clear);
            assert.ok(items.every(i => !i.hasThread));
        });

        test('workspace without a repository: no thread', async () => {
            api.getResultDetails.resolves(feedbacks);
            getWorkspaceRepositoryUrl.resolves(null);

            const items = await service.loadItems(7, 11, REPO);

            sinon.assert.notCalled(threads.show);
            assert.ok(items.every(i => !i.hasThread));
        });

        test('no workspace folder: no thread', async () => {
            api.getResultDetails.resolves(feedbacks);
            getWorkspaceRoot.returns(undefined);

            const items = await service.loadItems(7, 11, REPO);

            sinon.assert.notCalled(threads.show);
            assert.ok(items.every(i => !i.hasThread));
        });

        test('a newer loadItems drops the older thread update but still returns its items', async () => {
            let releaseFirst!: (value: FeedbackSummary[]) => void;
            api.getResultDetails.onFirstCall().returns(new Promise<FeedbackSummary[]>(resolve => { releaseFirst = resolve; }));
            api.getResultDetails.onSecondCall().resolves([feedbacks[3]]);

            const first = service.loadItems(7, 11, REPO);
            const second = await service.loadItems(7, 12, REPO);
            releaseFirst([feedbacks[0]]);
            const firstItems = await first;

            sinon.assert.calledOnce(threads.show);
            assert.deepStrictEqual(threads.show.firstCall.args[1].map((i: AiFeedbackItem) => i.feedbackId), [4]);
            assert.deepStrictEqual(second.map(i => i.hasThread), [true]);
            assert.deepStrictEqual(firstItems.map(i => [i.feedbackId, i.hasThread]), [[1, false]]);
        });

        test('a load for another repository does not cancel a matching load in flight', async () => {
            let releaseMatching!: (value: FeedbackSummary[]) => void;
            api.getResultDetails.onFirstCall().returns(new Promise<FeedbackSummary[]>(resolve => { releaseMatching = resolve; }));
            api.getResultDetails.onSecondCall().resolves([feedbacks[0]]);

            const matching = service.loadItems(7, 11, REPO);
            const other = await service.loadItems(8, 12, 'https://artemis.example/git/prog1/prog1-other.git');
            releaseMatching([feedbacks[3]]);
            const matchingItems = await matching;

            assert.ok(other.every(i => !i.hasThread));
            sinon.assert.calledOnce(threads.show);
            assert.deepStrictEqual(threads.show.firstCall.args[1].map((i: AiFeedbackItem) => i.feedbackId), [4]);
            assert.deepStrictEqual(matchingItems.map(i => [i.feedbackId, i.hasThread]), [[4, true]]);
        });

        test('clearThreads during a load drops its thread update', async () => {
            let release!: (value: FeedbackSummary[]) => void;
            api.getResultDetails.returns(new Promise<FeedbackSummary[]>(resolve => { release = resolve; }));

            const pending = service.loadItems(7, 11, REPO);
            service.clearThreads();
            release(feedbacks);
            const items = await pending;

            sinon.assert.notCalled(threads.show);
            assert.strictEqual(items.length, 4);
            assert.ok(items.every(i => !i.hasThread));
        });
    });

    suite('reveal and workspace changes', () => {
        test('reveal delegates to the threads', async () => {
            await service.reveal(7, 3);

            sinon.assert.calledOnceWithExactly(threads.reveal, 3);
        });

        test('every watched workspace event clears the threads, then fires onDidChangeWorkspace', () => {
            const exerciseChange = new vscode.EventEmitter<unknown>();
            const folderChange = new vscode.EventEmitter<unknown>();
            const order: string[] = [];
            threads.clear.callsFake(() => order.push('clear'));
            service.onDidChangeWorkspace(() => order.push('fire'));

            service.watchWorkspace([exerciseChange.event, folderChange.event]);
            exerciseChange.fire(undefined);
            folderChange.fire({});

            assert.deepStrictEqual(order, ['clear', 'fire', 'clear', 'fire']);
            exerciseChange.dispose();
            folderChange.dispose();
        });

        test('dispose clears the threads and stops watching', () => {
            const exerciseChange = new vscode.EventEmitter<unknown>();
            const fired = sinon.spy();
            service.onDidChangeWorkspace(fired);
            service.watchWorkspace([exerciseChange.event]);

            service.dispose();
            exerciseChange.fire(undefined);

            sinon.assert.calledOnce(threads.clear);
            sinon.assert.calledOnce(threads.dispose);
            sinon.assert.notCalled(fired);
            exerciseChange.dispose();
        });
    });
});
