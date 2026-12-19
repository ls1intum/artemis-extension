import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => {
    class EventEmitter<T> {
        event = (): { dispose(): void } => ({ dispose: () => { /* no-op */ } });
        fire(_value?: T): void { /* no-op */ }
        dispose(): void { /* no-op */ }
    }
    return { EventEmitter, window: { showErrorMessage: vi.fn(), showWarningMessage: vi.fn() } };
});

import type { ExtensionToWebviewMessage } from '@shared/messageContracts';
import type { SessionDetail } from '@shared/types/serverContext';

import type { ArtemisApiService } from '@extension/api';
import { ApiError } from '@extension/domain';
import type { ChatAvailabilityCoordinator } from '@extension/services/iris/chat/chatAvailabilityCoordinator';
import { ChatSendController } from '@extension/services/iris/chat/chatSendController';
import { IrisWebSocketMessageHandler } from '@extension/services/iris/chat/irisWebSocketMessageHandler';
import { SolutionOfferCoordinator } from '@extension/services/iris/chat/solutionOfferCoordinator';
import type { IrisConversationService } from '@extension/services/iris/conversation/conversationService';
import { ConversationState } from '@extension/services/iris/conversation/conversationState';
import { IrisRunStateMachine } from '@extension/services/iris/irisRunStateMachine';
import type { NoAiDetectionService } from '@extension/services/workspace';
import type { WorkspaceExerciseTracker } from '@extension/services/workspace/workspaceExerciseTracker';

const SESSION = 1;
const OFFER_ID = 10;

const offerContent = (response?: Record<string, unknown>) => [
    { type: 'text', textContent: 'Trying it yourself is worth it.' },
    { type: 'json', attributes: { type: 'solution-offer', chatMode: 'PROGRAMMING_EXERCISE_CHAT', entityId: 5, choices: ['TRY_MYSELF', 'SHOW_SOLUTION'], ...(response ? { response } : {}) } },
];

function setup(api: Partial<Record<'chooseSolution' | 'closeSolutionOffer', ReturnType<typeof vi.fn>>> = {}) {
    const runs = new IrisRunStateMachine();
    const posted: ExtensionToWebviewMessage[] = [];
    const post = (message: ExtensionToWebviewMessage) => posted.push(message);
    const state = new ConversationState();
    state.setCourse(42);
    const detail: SessionDetail = {
        sessionId: SESSION,
        courseId: 42,
        context: { mode: 'PROGRAMMING_EXERCISE_CHAT', entityId: 5 },
        lastActivity: 1000,
        messages: [
            { id: 9, sender: 'USER', content: [{ type: 'text', textContent: 'give me the solution' }] },
            { id: OFFER_ID, sender: 'LLM', content: offerContent() },
        ],
    };
    state.installAcquired(detail, state.beginLoad());
    const conversation = {
        state,
        reload: () => Promise.resolve(),
        notifyChanged: () => { /* no-op */ },
    } as unknown as IrisConversationService;
    const artemisApi = {
        chooseSolution: api.chooseSolution ?? vi.fn().mockResolvedValue({ id: OFFER_ID }),
        closeSolutionOffer: api.closeSolutionOffer ?? vi.fn().mockResolvedValue(undefined),
    } as unknown as ArtemisApiService;
    const handler = new IrisWebSocketMessageHandler(undefined, () => undefined, post, runs, () => conversation);
    const controller = new ChatSendController({
        getConversation: () => conversation,
        artemisApi,
        availability: {} as ChatAvailabilityCoordinator,
        noAi: {} as NoAiDetectionService,
        runs,
        websocketMessageHandler: handler,
        workspaceTracker: {} as WorkspaceExerciseTracker,
        postMessage: post,
        postNoAiStatus: () => { /* no-op */ },
    });
    return { runs, posted, handler, controller, artemisApi, conversation };
}

describe('ChatSendController.chooseSolution', () => {
    it('posts the choice and waits for the run it starts', async () => {
        const { runs, controller, artemisApi } = setup();
        await controller.chooseSolution({ sessionId: SESSION, messageId: OFFER_ID, choice: 'SHOW_SOLUTION' });
        expect(artemisApi.chooseSolution).toHaveBeenCalledWith(SESSION, OFFER_ID, 'SHOW_SOLUTION');
        expect(runs.waiting).toBe(true);
    });

    it('starts no run for declining the summary', async () => {
        const { runs, controller } = setup();
        await controller.chooseSolution({ sessionId: SESSION, messageId: OFFER_ID, choice: 'SKIP_SUMMARY' });
        expect(runs.waiting).toBe(false);
    });

    it('releases the run and reverts the choice when Artemis refuses it', async () => {
        const chooseSolution = vi.fn().mockRejectedValue(new ApiError('Bad Request', 400));
        const { runs, posted, controller } = setup({ chooseSolution });
        await controller.chooseSolution({ sessionId: SESSION, messageId: OFFER_ID, choice: 'TRY_MYSELF' });
        expect(runs.waiting).toBe(false);
        expect(posted).toContainEqual({ type: 'solutionChoiceFailed', sessionId: SESSION, messageId: OFFER_ID });
        expect(posted).toContainEqual({ type: 'showChatNotice', text: 'This offer is no longer available.', tone: 'error' });
    });

    it('refuses a click addressed to a conversation that is no longer open', async () => {
        const { controller, artemisApi, posted } = setup();
        await controller.chooseSolution({ sessionId: 99, messageId: OFFER_ID, choice: 'TRY_MYSELF' });
        expect(artemisApi.chooseSolution).not.toHaveBeenCalled();
        expect(posted).toContainEqual({ type: 'solutionChoiceFailed', sessionId: 99, messageId: OFFER_ID });
    });

    it('keeps waiting through the run-less re-send of the answered offer', async () => {
        const { runs, posted, handler, controller } = setup();
        await controller.chooseSolution({ sessionId: SESSION, messageId: OFFER_ID, choice: 'SHOW_SOLUTION' });
        handler.handleIrisWebSocketMessage({
            type: 'MESSAGE',
            message: { id: OFFER_ID, sender: 'LLM', content: offerContent({ via: 'CLICK', outcome: 'SHOW_SOLUTION' }) },
        }, SESSION);
        expect(runs.waiting).toBe(true);
        const update = posted.filter((m) => m.type === 'addMessage').at(-1) as Extract<ExtensionToWebviewMessage, { type: 'addMessage' }>;
        expect(update.message.id).toBe(OFFER_ID);
        expect(update.message.solutionOffer).toEqual({ choices: ['TRY_MYSELF', 'SHOW_SOLUTION'], answered: true, outcome: 'SHOW_SOLUTION' });
        expect(update.runUi).toBeUndefined();
    });
});

describe('SolutionOfferCoordinator', () => {
    function coordinator(api: ReturnType<typeof setup>, features: string[] = []) {
        Object.assign(api.artemisApi, { getProfileInfo: vi.fn().mockResolvedValue({ features }) });
        const choose = vi.fn().mockResolvedValue(undefined);
        return { coord: new SolutionOfferCoordinator(api.artemisApi, () => api.conversation, (m) => api.posted.push(m), choose), choose };
    }

    it('closes the open offer when the student opens another conversation', () => {
        const api = setup();
        const { coord } = coordinator(api);
        expect(coord.handleCommand({ type: 'command', command: 'openConversation', payload: { courseId: 42, sessionId: 2 } })).toBe(false);
        expect(api.artemisApi.closeSolutionOffer).toHaveBeenCalledWith(SESSION, OFFER_ID);
    });

    it('does not close it when the open conversation is reopened', () => {
        const api = setup();
        coordinator(api).coord.handleCommand({ type: 'command', command: 'openConversation', payload: { courseId: 42, sessionId: SESSION } });
        expect(api.artemisApi.closeSolutionOffer).not.toHaveBeenCalled();
    });

    it('closes it for a new conversation', () => {
        const api = setup();
        coordinator(api).coord.handleCommand({ type: 'command', command: 'newConversation' });
        expect(api.artemisApi.closeSolutionOffer).toHaveBeenCalledWith(SESSION, OFFER_ID);
    });

    it('forwards a click to the send controller', () => {
        const api = setup();
        const { coord, choose } = coordinator(api);
        const payload = { sessionId: SESSION, messageId: OFFER_ID, choice: 'TRY_MYSELF' as const };
        expect(coord.handleCommand({ type: 'command', command: 'solutionChoice', payload })).toBe(true);
        expect(choose).toHaveBeenCalledWith(payload);
    });

    it('enables offers only while both toggles are on', async () => {
        const on = setup();
        await coordinator(on, ['IrisSolutionChoice', 'IrisSolutionOfferGroup']).coord.publishEnabled();
        expect(on.posted).toContainEqual({ type: 'setSolutionChoiceEnabled', enabled: true });
        const off = setup();
        await coordinator(off, ['IrisSolutionChoice']).coord.publishEnabled();
        expect(off.posted).toContainEqual({ type: 'setSolutionChoiceEnabled', enabled: false });
    });
});
