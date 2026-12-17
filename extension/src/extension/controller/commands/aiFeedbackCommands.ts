import type { WebCmd, WebviewToExtensionMessage } from '@shared/messageContracts';
import { ExtensionMsg, getPayload, WebviewCmd } from '@shared/messageContracts';

import { LogCategory, logger } from '@extension/services/loggingService';

import type { CommandContext, CommandMap } from './types';

export class AiFeedbackCommands {
    constructor(private readonly context: CommandContext) { }

    public getHandlers(): CommandMap {
        return {
            [WebviewCmd.RequestAiFeedback]: this.handleRequest,
            [WebviewCmd.LoadAiFeedback]: this.handleLoad,
            [WebviewCmd.RevealAiFeedback]: this.handleReveal,
        };
    }

    private handleRequest = async (message: WebviewToExtensionMessage): Promise<void> => {
        const service = this.context.aiFeedback;
        if (!service) { return; }
        const { exerciseId, participationId } = getPayload<WebCmd<'requestAiFeedback'>>(message);
        const result = await service.request(exerciseId, participationId);
        this.context.sendMessage({ type: ExtensionMsg.AiFeedbackRequestResult, ...result });
    };

    private handleLoad = async (message: WebviewToExtensionMessage): Promise<void> => {
        const service = this.context.aiFeedback;
        if (!service) { return; }
        const { participationId, resultId, repositoryUri } = getPayload<WebCmd<'loadAiFeedback'>>(message);
        try {
            const items = await service.loadItems(participationId, resultId, repositoryUri);
            this.context.sendMessage({ type: ExtensionMsg.AiFeedbackItems, participationId, resultId, items });
        } catch (error: unknown) {
            logger.error(`Failed to load the AI feedback of result ${resultId}`, LogCategory.VIEW, error);
            this.context.sendMessage({ type: ExtensionMsg.AiFeedbackItemsFailed, participationId, resultId });
        }
    };

    private handleReveal = async (message: WebviewToExtensionMessage): Promise<void> => {
        const service = this.context.aiFeedback;
        if (!service) { return; }
        const { participationId, feedbackId } = getPayload<WebCmd<'revealAiFeedback'>>(message);
        await service.reveal(participationId, feedbackId);
    };
}
