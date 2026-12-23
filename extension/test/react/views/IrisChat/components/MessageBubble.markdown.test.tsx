import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import { MessageBubble } from '@webview/views/IrisChat/components/MessageBubble';

// Uses the real Streamdown, unlike MessageBubble.test.tsx: its link and code rendering is what this checks.
function renderAnswer(content: string) {
    return render(<MessageBubble message={{ localId: 'a1', role: 'assistant', content, timestamp: 0, status: 'sent' }} />);
}

it('shows the address first and opens it through an anchor', async () => {
    renderAnswer('See the [docs](https://a.example/x).');
    await userEvent.click(screen.getByRole('button', { name: 'docs' }));

    expect(screen.getByRole('dialog', { name: 'Open external link?' })).toHaveTextContent('https://a.example/x');
    expect(screen.getByRole('link', { name: 'Open link' })).toHaveAttribute('href', 'https://a.example/x');
});

it('closes the dialog on cancel', async () => {
    renderAnswer('See the [docs](https://a.example/x).');
    await userEvent.click(screen.getByRole('button', { name: 'docs' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
});

it('gives a javascript link no address', () => {
    const { container } = renderAnswer('See the [docs](javascript:alert(1)).');
    expect(container.innerHTML).not.toContain('javascript:');
});

it('renders a fence without a language as a block, and inline code as text', () => {
    renderAnswer('Use `sort()`.\n\n```\nfirst\nsecond\n```');
    expect(screen.getAllByRole('button', { name: 'Copy code' })).toHaveLength(1);
    expect(screen.getByText('sort()').tagName).toBe('CODE');
});

it('renders a table without the copy, download and fullscreen buttons', () => {
    renderAnswer('| Sort | Worst |\n|---|---|\n| MergeSort | O(n log n) |');
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('MergeSort');
    expect(table.closest('[data-streamdown="table-wrapper"]')!.querySelector('button')).toBeNull();
});
