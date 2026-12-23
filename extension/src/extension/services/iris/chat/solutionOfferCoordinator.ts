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
     * Seen before the provider routes a command, and consumes the click on a choice.
     *
     * @returns whether the command was consumed
     */
    public handleCommand(message: Extract<WebviewToExtensionMessage, { type: 'command' }>): boolean {
        if (message.command !== WebviewCmd.SolutionChoice) { return false; }
        void this._choose(getPayload<WebCmd<'solutionChoice'>>(message)).catch((error: unknown) => {
            logger.error('Error handling solution choice', LogCategory.IRIS_CHAT, error);
        });
        return true;
    }

    /**
     * Runs a navigation to another conversation and closes the unanswered offer of the one it
     * left, as in the web client. Artemis records the close as the student's response, so a
     * navigation that was refused or failed must not close anything: the student still sees the
     * buttons. A topic change needs nothing here; Artemis closes the offer itself on the context swap.
     */
    public async closeOfferWhenLeft(navigate: () => Promise<void>): Promise<void> {
        const before = this._getConversation()?.state.snapshot();
        const sessionId = before?.currentSessionId;
        const offerId = openSolutionOfferId(before?.detail?.messages);
        await navigate();
        if (!this._api || sessionId === undefined || offerId === undefined) { return; }
        if (this._getConversation()?.state.snapshot().currentSessionId === sessionId) { return; }
        try {
            await this._api.closeSolutionOffer(sessionId, offerId);
        } catch (error: unknown) {
            logger.warn('Could not close the solution offer', LogCategory.IRIS_CHAT, error);
        }
    }
}
