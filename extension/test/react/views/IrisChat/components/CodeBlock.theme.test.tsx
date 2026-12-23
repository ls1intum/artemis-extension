import { render, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';

import { CodeBlock } from '@webview/views/IrisChat/components/CodeBlock';

// Uses the real highlighter, unlike CodeBlock.test.tsx: the colours are what this checks.
it('gives every token a light and a dark colour and fixes neither inline', async () => {
    const { container } = render(<CodeBlock language="java">{'class Context {}'}</CodeBlock>);
    const token = await waitFor(() => {
        const span = container.querySelector<HTMLElement>('pre.shiki .line > span');
        expect(span).not.toBeNull();
        return span!;
    });
    const style = token.getAttribute('style') ?? '';
    expect(style).toContain('--shiki-light:');
    expect(style).toContain('--shiki-dark:');
    expect(style).not.toMatch(/(^|;)\s*color:/);
    expect(container.querySelector('pre')?.getAttribute('style') ?? '').not.toMatch(/(^|;)\s*background-color:/);
});
