import type { ExtensionToWebviewMessage, SolutionChoice, WebCmd, WebviewToExtensionMessage } from '@shared/messageContracts';
import { ExtensionMsg, getPayload, WebviewCmd } from '@shared/messageContracts';

import type { ArtemisApiService } from '@extension/api';
import type { IrisConversationService } from '@extension/services/iris/conversation/conversationService';
import { LogCategory, logger } from '@extension/services/loggingService';

import { openSolutionOfferId } from './solutionOffer';

/**
 * The parts of Artemis' solution offers that are not a click (clicks go through
 * `ChatSendController.chooseSolution`, which owns the run they start): whether
 * offers are shown at all, and closing an open offer when the student leaves its
 * conversation. Both mirror the Artemis web client.
 */
export class SolutionOfferCoordinator {
    constructor(
        private readonly _api: ArtemisApiService | undefined,
        private readonly _getConversation: () => IrisConversationService | undefined,
        private readonly _postMessage: (message: ExtensionToWebviewMessage) => void,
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
     * Tells the webview whether Artemis shows offers: the web client does only while the toggles
     * `IrisSolutionChoice` and `IrisSolutionOfferGroup` are both on. A failed read hides them,
     * since Artemis refuses choices while the toggles are off.
     */
    public async publishEnabled(): Promise<void> {
        let enabled = false;
        if (this._api) {
            try {
                const features = (await this._api.getProfileInfo()).features ?? [];
                enabled = features.includes('IrisSolutionChoice') && features.includes('IrisSolutionOfferGroup');
            } catch (error: unknown) {
                logger.warn('Could not read the solution offer toggles', LogCategory.IRIS_CHAT, error);
            }
        }
        this._postMessage({ type: ExtensionMsg.SetSolutionChoiceEnabled, enabled });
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
