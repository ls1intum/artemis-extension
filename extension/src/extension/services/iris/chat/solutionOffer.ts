import type { SolutionChoice, SolutionOfferView } from '@shared/messageContracts';
import type { IrisChatMessage } from '@shared/types/apiResponses';

import { readJsonAttributes } from './messageUtils';

/**
 * The Iris solution offer, read the way the Artemis web client reads it
 * (`iris-solution-choice.model.ts`). Artemis writes the offer as a `json`
 * content part `{ type: 'solution-offer', choices, response?, ... }` on an
 * answer of Iris and stores the student's response inside it.
 */

const SOLUTION_OFFER_TYPE = 'solution-offer';
const SOLUTION_CHOICES: readonly SolutionChoice[] = ['TRY_MYSELF', 'SHOW_SOLUTION', 'SUMMARIZE', 'SKIP_SUMMARY'];

function isSolutionChoice(value: unknown): value is SolutionChoice {
    return typeof value === 'string' && (SOLUTION_CHOICES as readonly string[]).includes(value);
}

/** The attributes of the first `solution-offer` part of a message's content, if it has one. */
function offerAttributes(content: unknown): Record<string, unknown> | undefined {
    if (!Array.isArray(content)) { return undefined; }
    for (const part of content as Array<{ type?: unknown; attributes?: unknown } | null | undefined>) {
        if (part?.type !== 'json') { continue; }
        const attrs = readJsonAttributes(part.attributes);
        if (attrs?.['type'] === SOLUTION_OFFER_TYPE) { return attrs; }
    }
    return undefined;
}

/**
 * Projects the offer of a message's `content` for the chat, or `undefined`
 * when it makes none. Choices this build does not know are dropped rather than
 * rendered as buttons whose meaning it cannot label.
 */
export function readSolutionOffer(content: unknown): SolutionOfferView | undefined {
    const attrs = offerAttributes(content);
    if (!attrs) { return undefined; }
    const choices = Array.isArray(attrs['choices']) ? attrs['choices'].filter(isSolutionChoice) : [];
    const response = readJsonAttributes(attrs['response']);
    const outcome = typeof response?.['outcome'] === 'string' ? response['outcome'] : undefined;
    return {
        choices,
        answered: response !== undefined,
        ...(outcome !== undefined ? { outcome } : {}),
    };
}

/**
 * The id of the newest offer Iris made since the student's last own message or
 * the last context switch, if it is still waiting for a choice. Later messages
 * of Iris, such as a proactive hint, keep it answerable; Artemis applies the
 * same rule (`IrisSolutionOfferDTO.latestIn`).
 */
export function openSolutionOfferId(messages: readonly IrisChatMessage[] | undefined): number | undefined {
    const list = messages ?? [];
    for (let index = list.length - 1; index >= 0; index--) {
        const message = list[index];
        if (message.sender === 'USER' || message.sender === 'CTXSWAP') { return undefined; }
        if (offerAttributes(message.content)) {
            return readSolutionOffer(message.content)?.answered === false ? message.id : undefined;
        }
    }
    return undefined;
}
