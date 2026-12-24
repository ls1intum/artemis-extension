import { describe, expect, it } from 'vitest';

import type { IrisChatMessage } from '@shared/types/apiResponses';

import { openSolutionOfferId, readSolutionOffer } from '@extension/services/iris/chat/solutionOffer';
import { toWireMessages } from '@extension/services/iris/conversation/messageFormatting';

/**
 * The offer is read the way the Artemis web client reads it
 * (`iris-solution-choice.model.ts`); these pin that parity.
 */

const offerPart = (attrs: Record<string, unknown>) => ({
    type: 'json',
    attributes: { type: 'solution-offer', chatMode: 'PROGRAMMING_EXERCISE_CHAT', entityId: 3, ...attrs },
});

const message = (over: Partial<IrisChatMessage> = {}): IrisChatMessage => ({
    id: 10,
    sender: 'LLM',
    sentAt: '2025-01-01T00:00:00Z',
    content: [{ type: 'text', textContent: 'Trying it yourself is worth it.' }, offerPart({ choices: ['TRY_MYSELF', 'SHOW_SOLUTION'] })],
    ...over,
} as IrisChatMessage);

describe('readSolutionOffer', () => {
    it('reads an open offer with its choices in order', () => {
        expect(readSolutionOffer(message().content)).toEqual({ choices: ['TRY_MYSELF', 'SHOW_SOLUTION'], answered: false });
    });

    it('reads the stored response and its outcome', () => {
        const content = [offerPart({
            choices: ['SUMMARIZE', 'SKIP_SUMMARY'],
            response: { via: 'CLICK', outcome: 'SKIP_SUMMARY', answeredAt: '2025-01-01T00:00:01Z' },
        })];
        expect(readSolutionOffer(content)).toEqual({ choices: ['SUMMARIZE', 'SKIP_SUMMARY'], answered: true, outcome: 'SKIP_SUMMARY' });
    });

    it('counts a response still being read (no outcome yet) as answered', () => {
        const content = [offerPart({ choices: ['TRY_MYSELF'], response: { via: 'TEXT', answeredAt: 'x' } })];
        expect(readSolutionOffer(content)).toEqual({ choices: ['TRY_MYSELF'], answered: true });
    });

    it('decodes attributes serialised as a string and drops unknown choices', () => {
        const content = [{ type: 'json', attributes: JSON.stringify({ type: 'solution-offer', choices: ['TRY_MYSELF', 'NEW_THING'] }) }];
        expect(readSolutionOffer(content)?.choices).toEqual(['TRY_MYSELF']);
    });

    it('ignores other json parts and plain text', () => {
        expect(readSolutionOffer([{ type: 'json', attributes: { type: 'mcq' } }, { type: 'text', textContent: 'hi' }])).toBeUndefined();
        expect(readSolutionOffer('text')).toBeUndefined();
        expect(readSolutionOffer(undefined)).toBeUndefined();
    });
});

describe('openSolutionOfferId', () => {
    const user = { id: 1, sender: 'USER', content: [{ type: 'text', textContent: 'give me the solution' }] } as IrisChatMessage;
    const hint = { id: 12, sender: 'LLM', content: [{ type: 'text', textContent: 'a proactive hint' }] } as IrisChatMessage;

    it('finds the offer of the current turn, past later messages of Iris', () => {
        expect(openSolutionOfferId([user, message(), hint])).toBe(10);
    });

    it('stops at the student’s own message and at a topic change', () => {
        expect(openSolutionOfferId([message(), user])).toBeUndefined();
        const swap = { id: 11, sender: 'CTXSWAP', content: [] } as IrisChatMessage;
        expect(openSolutionOfferId([message(), swap])).toBeUndefined();
    });

    it('takes the newest of two offers in one turn', () => {
        const newer = message({ id: 13 });
        expect(openSolutionOfferId([user, message(), newer])).toBe(13);
    });

    it('has no open offer once the newest one was answered', () => {
        const answered = message({ content: [offerPart({ choices: ['TRY_MYSELF'], response: { via: 'CLICK', outcome: 'TRY_MYSELF' } })] });
        expect(openSolutionOfferId([user, answered])).toBeUndefined();
    });
});

describe('toWireMessages solution offers', () => {
    it('carries the offer next to the text of an answer of Iris', () => {
        const [row] = toWireMessages([message()]);
        expect(row.content).toBe('Trying it yourself is worth it.');
        expect(row.solutionOffer).toEqual({ choices: ['TRY_MYSELF', 'SHOW_SOLUTION'], answered: false });
    });

    it('omits the key on rows without an offer, so a merge cannot blank one', () => {
        const [row] = toWireMessages([message({ content: [{ type: 'text', textContent: 'plain' }] })]);
        expect('solutionOffer' in row).toBe(false);
    });

    it('never reads an offer from a student message', () => {
        const [row] = toWireMessages([message({ sender: 'USER' })]);
        expect('solutionOffer' in row).toBe(false);
    });
});
