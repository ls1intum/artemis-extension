import type { SolutionChoice, WebCmd, WebviewToExtensionMessage } from '@shared/messageContracts';
import { getPayload, WebviewCmd } from '@shared/messageContracts';

import type { ArtemisApiService } from '@extension/api';
import type { IrisConversationService } from '@extension/services/iris/conversation/conversationService';
import { LogCategory, logger } from '@extension/services/loggingService';

import { openSolutionOfferId } from './solutionOffer';

/**
 * Routes clicks on solution offers to `ChatSendController.chooseSolution`, which
 * owns the run they start, and closes an open offer when the student leaves its
 * conversation, as the Artemis web client does. Whether a student gets offers at
 * all is decided by Artemis alone: the chat shows the buttons of any offer it sends.
 */
export class SolutionOfferCoordinator {
    constructor(
        private readonly _api: ArtemisApiService | undefined,
        private readonly _getConversation: () => IrisConversationService | undefined,
        /** `ChatSendController.chooseSolution`, which owns the run a choice starts. */
        private readonly _choose: (choice: { sessionId?: number; messageId?: number; choice?: SolutionChoice }) => Promise<void>,
    ) { }

    /**
     * Seen before the provider routes a command: a click is consumed here; opening another or a
     * new conversation only closes the open offer and is still routed as usual.
     *
     * @returns whether the command was consumed
     */
    public handleCommand(message: Extract<WebviewToExtensionMessage, { type: 'command' }>): boolean {
        switch (message.command) {
            case WebviewCmd.SolutionChoice:
                void this._choose(getPayload<WebCmd<'solutionChoice'>>(message)).catch((error: unknown) => {
                    logger.error('Error handling solution choice', LogCategory.IRIS_CHAT, error);
                });
                return true;
            case WebviewCmd.OpenConversation: {
                const { sessionId } = getPayload<WebCmd<'openConversation'>>(message);
                if (typeof sessionId === 'number') { this.closeOpenOffer(sessionId); }
                return false;
            }
            case WebviewCmd.NewConversation:
                this.closeOpenOffer();
                return false;
            default:
                return false;
        }
    }

    /**
     * Leaving a conversation closes its unanswered offer, as in the web client. A topic change
     * needs nothing here; Artemis closes the offer itself on the context swap.
     *
     * @param nextSessionId the conversation being opened, if known; reopening the open one is not leaving it
     */
    public closeOpenOffer(nextSessionId?: number): void {
        const snapshot = this._getConversation()?.state.snapshot();
        const sessionId = snapshot?.currentSessionId;
        if (!this._api || sessionId === undefined || sessionId === nextSessionId) { return; }
        const offerId = openSolutionOfferId(snapshot?.detail?.messages);
        if (offerId === undefined) { return; }
        void this._api.closeSolutionOffer(sessionId, offerId).catch((error: unknown) => {
            logger.warn('Could not close the solution offer', LogCategory.IRIS_CHAT, error);
        });
    }
}
