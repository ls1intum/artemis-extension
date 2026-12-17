import * as vscode from 'vscode';

import type { AiFeedbackItem, AiFeedbackRequestResult } from '@shared/messageContracts';
import type { FeedbackSummary } from '@shared/types/apiResponses';
import type { AiFeedbackSeverity } from '@shared/utils/aiFeedback';
import { AI_FEEDBACK_REQUEST_LIMIT, aiFeedbackTitle, parseFeedbackReference, sortBySeverity } from '@shared/utils/aiFeedback';

import type { ArtemisApiService } from '@extension/api';
import { ApiError } from '@extension/domain/errors';
import type { AiBlock } from '@extension/services/iris/chat/aiChoice';
import { AI_CHOICE_SETTINGS_PATH } from '@extension/services/iris/chat/aiChoice';
import { LogCategory, logger } from '@extension/services/loggingService';
import { normalizeRepositoryUrl } from '@extension/services/workspace/workspaceDetectionService';
import { extractErrorMessage } from '@extension/utils';

import type { AiFeedbackThreads } from './aiFeedbackThreads';

const UNAVAILABLE_MESSAGE = 'AI feedback is not available for this exercise.';

const FAILED_MESSAGES: ReadonlyMap<string, string> = new Map([
    ['feedbackRequestAlreadySent', 'A request for AI feedback is already running.'],
    ['maxAthenaResultsReached', `You have used all ${AI_FEEDBACK_REQUEST_LIMIT} AI feedback requests for this exercise.`],
    ['dueDateOver.feedbackRequestAfterDueDate', 'The due date has passed, so AI feedback is no longer available for this participation.'],
    ['noSubmissionExists', 'Submit your code first, then request AI feedback.'],
]);

/** Artemis refuses for the exercise, course or server as a whole, so asking again cannot help. */
const UNAVAILABLE_KEYS: ReadonlySet<string> = new Set([
    'feedbackRequest.athenaNotEnabled',
    'feedbackRequest.notEnabled',
    'feedbackRequest.manualAssessmentRequired',
    'feedbackRequest.notAvailableInExam',
    'feedbackRequest.unsupportedExerciseType',
    'feedbackRequest.programmingExercisesDisabled',
]);

export interface AiFeedbackServiceDeps {
    api: Pick<ArtemisApiService, 'requestAiFeedback' | 'getResultDetails' | 'getLongFeedback'>;
    checkAiChoice: () => Promise<AiBlock | 'opted-in' | 'unknown'>;
    getWorkspaceRoot: () => vscode.Uri | undefined;
    getWorkspaceRepositoryUrl: () => Promise<string | null>;
    threads: AiFeedbackThreads;
}

/**
 * Requests AI feedback and shows the items of a result as comment threads. The threads belong
 * to the open workspace repository, not to the exercise a view shows: a newer load for the
 * workspace repository replaces them, a workspace change clears them, and a load for any other
 * repository leaves them alone.
 */
export class AiFeedbackService implements vscode.Disposable {
    private readonly _onDidChangeWorkspace = new vscode.EventEmitter<void>();
    /** Fires after every workspace exercise or folder change, once the threads are cleared. */
    public readonly onDidChangeWorkspace = this._onDidChangeWorkspace.event;
    private readonly _subscriptions: vscode.Disposable[] = [];
    /** Numbers every load in call order. */
    private _loadCalls = 0;
    /**
     * Loads numbered at or below this may no longer touch the threads. Raised by a clear and by
     * a load for the workspace repository, never by a load for another repository.
     */
    private _staleThrough = 0;
    private _unavailableShown = false;

    constructor(private readonly _deps: AiFeedbackServiceDeps) { }

    public async request(exerciseId: number, participationId: number): Promise<AiFeedbackRequestResult> {
        // Artemis accepts the request without an AI choice and only the background job fails,
        // so the choice is checked here to give the student the real reason.
        const choice = await this._deps.checkAiChoice();
        if (choice === 'none') {
            return { participationId, outcome: 'failed', message: 'AI feedback needs your AI choice. Make it in your Artemis settings, then try again.', settingsPath: AI_CHOICE_SETTINGS_PATH };
        }
        if (choice === 'no-ai') {
            return { participationId, outcome: 'failed', message: 'You chose not to use AI in Artemis. You can change this in your Artemis settings.', settingsPath: AI_CHOICE_SETTINGS_PATH };
        }
        if (choice === 'unknown') {
            return { participationId, outcome: 'failed', message: 'Could not check your AI choice in Artemis. Try again.' };
        }
        try {
            await this._deps.api.requestAiFeedback(exerciseId, participationId);
            return { participationId, outcome: 'accepted' };
        } catch (error: unknown) {
            return this._toFailure(participationId, error);
        }
    }

    /** Lines in the returned items are 0-based. */
    public async loadItems(participationId: number, resultId: number, repositoryUri: string | undefined): Promise<AiFeedbackItem[]> {
        const call = ++this._loadCalls;
        const feedbacks = sortBySeverity(await this._deps.api.getResultDetails(participationId, resultId));
        const items = await Promise.all(feedbacks
            .filter((feedback): feedback is FeedbackSummary & { id: number } => feedback.id !== undefined)
            .map((feedback) => this._toItem(feedback)));

        const root = this._deps.getWorkspaceRoot();
        if (!root || !repositoryUri || !(await this._isWorkspaceRepository(repositoryUri))) { return items; }
        if (call <= this._staleThrough) { return items; }
        this._staleThrough = call - 1;
        const withThread = await this._deps.threads.show(root, items);
        return items.map((item) => ({ ...item, hasThread: withThread.has(item.feedbackId) }));
    }

    public async reveal(participationId: number, feedbackId: number): Promise<void> {
        if (!(await this._deps.threads.reveal(feedbackId))) {
            logger.debug(`No AI feedback thread for feedback ${feedbackId} of participation ${participationId}`, LogCategory.VIEW);
        }
    }

    public clearThreads(): void {
        this._staleThrough = this._loadCalls;
        this._deps.threads.clear();
    }

    /** Each event is a workspace exercise or folder change. */
    public watchWorkspace(events: readonly vscode.Event<unknown>[]): void {
        for (const event of events) {
            this._subscriptions.push(event(() => {
                this.clearThreads();
                this._onDidChangeWorkspace.fire();
            }));
        }
    }

    public dispose(): void {
        this.clearThreads();
        for (const subscription of this._subscriptions.splice(0)) { subscription.dispose(); }
        this._onDidChangeWorkspace.dispose();
        this._deps.threads.dispose();
    }

    private async _toItem(feedback: FeedbackSummary & { id: number }): Promise<AiFeedbackItem> {
        let detail = feedback.detailText ?? '';
        if (feedback.hasLongFeedbackText) {
            try {
                detail = await this._deps.api.getLongFeedback(feedback.id);
            } catch (error: unknown) {
                logger.warn(`Could not load the long text of feedback ${feedback.id}`, LogCategory.API, error);
            }
        }
        return {
            feedbackId: feedback.id,
            title: aiFeedbackTitle(feedback.text),
            detail,
            severity: toSeverity(feedback.severity),
            location: parseFeedbackReference(feedback.reference),
            hasThread: false,
        };
    }

    private async _isWorkspaceRepository(repositoryUri: string): Promise<boolean> {
        const workspaceUrl = await this._deps.getWorkspaceRepositoryUrl();
        return workspaceUrl !== null && normalizeRepositoryUrl(workspaceUrl) === normalizeRepositoryUrl(repositoryUri);
    }

    private _toFailure(participationId: number, error: unknown): AiFeedbackRequestResult {
        const message = extractErrorMessage(error);
        if (!(error instanceof ApiError)) {
            void vscode.window.showErrorMessage(message);
            return { participationId, outcome: 'failed', message };
        }
        if (error.status === 404 || (error.errorKey !== undefined && UNAVAILABLE_KEYS.has(error.errorKey))) {
            // The view hides the AI feedback section on this outcome, so it cannot show the reason itself.
            if (!this._unavailableShown) {
                this._unavailableShown = true;
                void vscode.window.showInformationMessage(UNAVAILABLE_MESSAGE);
            }
            return { participationId, outcome: 'unavailable', message: UNAVAILABLE_MESSAGE };
        }
        const known = error.errorKey === undefined ? undefined : FAILED_MESSAGES.get(error.errorKey);
        return { participationId, outcome: 'failed', message: known ?? message };
    }
}

function toSeverity(severity: string | undefined): AiFeedbackSeverity | undefined {
    return severity === 'high' || severity === 'medium' || severity === 'low' ? severity : undefined;
}
