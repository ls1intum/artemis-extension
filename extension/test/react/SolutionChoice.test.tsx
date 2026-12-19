import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatStore } from '@webview/stores/useChatStore';
import { MessageBubble } from '@webview/views/IrisChat/components/MessageBubble';
import { latestSolutionOfferId } from '@webview/views/IrisChat/components/solutionOffer';
import type { ChatMessage } from '@webview/views/IrisChat/types';

function offer(overrides: Partial<ChatMessage> = {}): ChatMessage {
    return {
        id: 10,
        localId: 'o1',
        role: 'assistant',
        content: 'Trying it yourself is worth it.',
        timestamp: 0,
        status: 'sent',
        solutionOffer: { choices: ['TRY_MYSELF', 'SHOW_SOLUTION'], answered: false },
        ...overrides,
    };
}

describe('MessageBubble solution offer', () => {
    it('renders the web client labels, the suggested choice first, and reports a click', () => {
        const onSolutionChoice = vi.fn();
        render(<MessageBubble message={offer()} onSolutionChoice={onSolutionChoice} />);
        const buttons = screen.getAllByRole('button').filter((b) => b.dataset.testid?.startsWith('iris-choice-'));
        expect(buttons.map((b) => b.textContent)).toEqual(['Try it myself with help', 'Show me the complete solution']);
        fireEvent.click(screen.getByText('Show me the complete solution'));
        expect(onSolutionChoice).toHaveBeenCalledWith(10, 'SHOW_SOLUTION');
    });

    it('renders nothing while Artemis shows no offers (no handler)', () => {
        render(<MessageBubble message={offer()} />);
        expect(screen.queryByTestId('iris-solution-choice')).toBeNull();
    });

    it('keeps only the chosen button, pressed and disabled', () => {
        render(<MessageBubble
            message={offer({ solutionOffer: { choices: ['SUMMARIZE', 'SKIP_SUMMARY'], answered: true, outcome: 'SUMMARIZE' } })}
            onSolutionChoice={() => {}}
        />);
        const chosen = screen.getByTestId('iris-choice-SUMMARIZE');
        expect(chosen).toBeDisabled();
        expect(chosen).toHaveAttribute('aria-pressed', 'true');
        expect(screen.queryByTestId('iris-choice-SKIP_SUMMARY')).toBeNull();
    });

    it('keeps every button, disabled, for an offer that ended without a choice', () => {
        render(<MessageBubble
            message={offer({ solutionOffer: { choices: ['TRY_MYSELF', 'SHOW_SOLUTION'], answered: true, outcome: 'UNRELATED' } })}
            onSolutionChoice={() => {}}
        />);
        expect(screen.getByTestId('iris-choice-TRY_MYSELF')).toBeDisabled();
        expect(screen.getByTestId('iris-choice-SHOW_SOLUTION')).toBeDisabled();
    });

    it('disables the buttons while choosing is blocked', () => {
        const onSolutionChoice = vi.fn();
        render(<MessageBubble message={offer()} onSolutionChoice={onSolutionChoice} solutionChoiceDisabled />);
        fireEvent.click(screen.getByTestId('iris-choice-TRY_MYSELF'));
        expect(onSolutionChoice).not.toHaveBeenCalled();
    });
});

describe('latestSolutionOfferId', () => {
    const user: ChatMessage = { id: 9, localId: 'u', role: 'user', content: 'q', timestamp: 0 };
    const hint: ChatMessage = { id: 11, localId: 'h', role: 'assistant', content: 'hint', timestamp: 0, origin: 'proactive' };

    it('is the newest offer of the current turn, past a later hint', () => {
        expect(latestSolutionOfferId([user, offer(), hint])).toBe(10);
    });

    it('is none once the student wrote again or the topic changed', () => {
        expect(latestSolutionOfferId([offer(), user])).toBeUndefined();
        expect(latestSolutionOfferId([offer(), { localId: 's', role: 'contextSwap', content: 'Topic changed', timestamp: 0 }])).toBeUndefined();
    });
});

describe('useChatStore solution choice', () => {
    beforeEach(() => {
        useChatStore.setState({ messages: [offer()] });
    });

    it('answers the offer optimistically and reverts it after a refusal', () => {
        useChatStore.getState().chooseSolutionLocally(10, 'TRY_MYSELF');
        expect(useChatStore.getState().messages[0].solutionOffer).toMatchObject({ answered: true, outcome: 'TRY_MYSELF', optimistic: true });
        useChatStore.getState().revertSolutionChoice(10);
        expect(useChatStore.getState().messages[0].solutionOffer).toEqual({ choices: ['TRY_MYSELF', 'SHOW_SOLUTION'], answered: false });
    });

    it('does not revert an answer Artemis already sent', () => {
        useChatStore.setState({ messages: [offer({ solutionOffer: { choices: ['TRY_MYSELF'], answered: true, outcome: 'TRY_MYSELF' } })] });
        useChatStore.getState().revertSolutionChoice(10);
        expect(useChatStore.getState().messages[0].solutionOffer?.answered).toBe(true);
    });
});
