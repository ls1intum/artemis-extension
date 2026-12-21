import { createContext } from 'react';

import type { IrisCitationMeta } from '@shared/irisCitations';

import type { CitationGroup } from './citationMarkdown';

/**
 * The citation groups of the message being rendered, and the unit titles the
 * server resolved for them. Provided per message by `MessageBubble`; read by
 * the `iris-citation` element renderer, which only receives a group index from
 * the markdown tree.
 */
export interface CitationContextValue {
    groups: CitationGroup[];
    meta: IrisCitationMeta[] | undefined;
}

export const CitationContext = createContext<CitationContextValue>({ groups: [], meta: undefined });
