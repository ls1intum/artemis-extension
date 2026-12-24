import type { ChatMessage } from '@webview/views/IrisChat/types';

/**
 * The id of the message with the newest solution offer Iris made since the
 * student's last own message or the last topic change, whether answered or
 * not; only that offer can still be answered. Later messages of Iris, such as
 * a proactive hint, keep it answerable. The web client (`latestOffer`) and
 * Artemis apply the same rule.
 */
export function latestSolutionOfferId(messages: readonly ChatMessage[]): number | undefined {
    for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index];
        if (message.role === 'user' || message.role === 'contextSwap') { return undefined; }
        if (message.solutionOffer) { return message.id; }
    }
    return undefined;
}
