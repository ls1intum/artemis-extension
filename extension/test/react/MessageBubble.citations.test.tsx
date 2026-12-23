import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MessageBubble } from '@webview/views/IrisChat/components/MessageBubble';
import type { ChatMessage } from '@webview/views/IrisChat/types';

const slide = '[cite:L:42:12:::Recursion:Explains the __base__ case]';
const video = '[cite:L:43::185:250:Call stack:Walks through a trace:vt3]';

function answer(content: string, overrides: Partial<ChatMessage> = {}): ChatMessage {
    return { localId: 'a1', role: 'assistant', content, timestamp: 0, status: 'sent', ...overrides };
}

describe('MessageBubble citations', () => {
    it('renders a marker as a chip instead of raw text', () => {
        const { container } = render(<MessageBubble message={answer(`Start with the **base case** ${slide}.`)} />);
        expect(container.textContent).not.toContain('[cite:');
        expect(screen.getByRole('button', { name: 'Source: Recursion' })).toBeInTheDocument();
        // The surrounding markdown still renders.
        expect(container.querySelector('[data-streamdown="strong"]')?.textContent).toBe('base case');
    });

    it('groups adjacent markers into one chip with a count', () => {
        render(<MessageBubble message={answer(`See ${slide} ${video}`)} />);
        const chip = screen.getByRole('button', { name: 'Source: Recursion and 1 more' });
        expect(chip.textContent).toContain('+1');
    });

    it('shows summary, unit, slide and lecture when the chip is clicked', () => {
        const message = answer(`See ${slide} ${video}`, {
            citations: [{ entityId: 42, lectureTitle: 'Algorithms', lectureUnitTitle: 'Recursion basics' }],
        });
        render(<MessageBubble message={message} />);
        fireEvent.click(screen.getByRole('button', { name: /Source: Recursion/ }));

        const dialog = screen.getByRole('dialog');
        const [first, second] = within(dialog).getAllByTestId('citation-entry');
        // The summary is shown as written, not parsed as markdown.
        expect(first.textContent).toContain('Explains the __base__ case');
        // Lecture, then unit, then the position in it.
        expect(first.textContent).toContain('LectureAlgorithmsUnitRecursion basicsSlide12');
        // No meta for unit 43: the position still shows, the titles do not.
        expect(second.textContent).toContain('Video3:05–4:10');
        expect(second.textContent).not.toContain('Unit');

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('keeps a marker literal inside a code block', () => {
        const { container } = render(<MessageBubble message={answer(`Format: \`${slide}\``)} />);
        expect(container.querySelector('code')?.textContent).toBe(slide);
        expect(screen.queryByRole('button', { name: /Source:/ })).toBeNull();
    });

    // Streamdown renders a link as a button, so a chip inside one would open the link as well.
    it.each([
        ['inside a link', `See [the docs ${slide}](https://a.example/x).`],
        ['directly after a bare URL', `See https://a.example/x${slide} now.`],
    ])('puts a chip %s next to the link and keeps the address intact', (_case, content) => {
        const { container } = render(<MessageBubble message={answer(content)} />);
        const chip = screen.getByRole('button', { name: 'Source: Recursion' });
        expect(chip.parentElement?.closest('button')).toBeNull();

        fireEvent.click(chip);
        expect(screen.getByRole('dialog', { name: 'Source' })).toBeInTheDocument();
        expect(document.querySelector('[data-streamdown="link-safety-modal"]')).toBeNull();

        fireEvent.click(container.querySelector('[data-streamdown="link"]')!);
        expect(within(document.querySelector<HTMLElement>('[data-streamdown="link-safety-modal"]')!).getByText(/a\.example/).textContent).toBe('https://a.example/x');
    });

    it.each([slide, `**${slide}**`])('drops a link whose whole text was a marker: %s', (text) => {
        const { container } = render(<MessageBubble message={answer(`See [${text}](https://a.example/x).`)} />);
        expect(screen.getByRole('button', { name: 'Source: Recursion' })).toBeInTheDocument();
        expect(container.querySelector('[data-streamdown="link"]')).toBeNull();
    });

    it('hides a marker that is still streaming in', () => {
        const { container } = render(<MessageBubble message={answer('Start with the base case [cite:L:42:1')} isDraft />);
        expect(container.textContent).not.toContain('[cite');
        expect(container.textContent).toContain('Start with the base case');
    });
});
