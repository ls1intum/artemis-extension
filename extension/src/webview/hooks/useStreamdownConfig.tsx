import { type ReactNode, useContext, useMemo } from 'react';

import { CitationChip } from '@webview/views/IrisChat/citations/CitationChip';
import { CitationContext } from '@webview/views/IrisChat/citations/CitationContext';
import { CITATION_TAG } from '@webview/views/IrisChat/citations/citationMarkdown';
import { CodeBlock } from '@webview/views/IrisChat/components/CodeBlock';

/**
 * Renders the `<iris-citation data-group="n">` element `rehypeIrisCitations`
 * emits, resolving the index against the message's citation groups.
 */
function CitationElement({ node }: { node?: { properties?: Record<string, unknown> } }) {
    const { groups, meta } = useContext(CitationContext);
    const group = groups[Number(node?.properties?.['dataGroup'])];
    return group ? <CitationChip group={group} meta={meta} /> : null;
}

/**
 * Shared Streamdown component configuration: fenced code blocks via the
 * CodeBlock component, and Iris citation chips. Used by MessageBubble.
 */
export function useStreamdownConfig() {
    return useMemo(() => ({
        code: ({ node, className, children, ...props }: {
            node?: unknown;
            className?: string;
            children?: ReactNode;
            [key: string]: unknown;
        }) => {
            const match = /language-(\w+)/.exec(className || '');
            const language = match ? match[1] : undefined;

            // Streamdown marks fenced code with `data-block`, also when the fence names no language.
            if (language || 'data-block' in props) {
                return (
                    <CodeBlock language={language}>
                        {String(children).replace(/\n$/, '')}
                    </CodeBlock>
                );
            }

            return (
                <code className={className} {...props}>
                    {children}
                </code>
            );
        },
        [CITATION_TAG]: CitationElement,
    }), []);
}
