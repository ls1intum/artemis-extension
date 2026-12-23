import type { IrisCitation } from '@shared/irisCitations';
import { hasCitations, stripTrailingPartialCitation, tokenizeCitations } from '@shared/irisCitations';

/** One chip's worth of citations: a single marker, or several that stand next to each other. */
export interface CitationGroup {
    /** The markers exactly as written, restored where a chip cannot go (inside code). */
    raw: string;
    citations: IrisCitation[];
}

/** The custom element the rehype pass emits; `useStreamdownConfig` maps it to `CitationChip`. */
export const CITATION_TAG = 'iris-citation';

/**
 * Private-use character that brackets a group index in the markdown. Markers
 * are swapped for `<index>` BEFORE markdown parsing because their
 * summaries are free text: an `__init__` or a URL in one would otherwise be
 * turned into emphasis or a link and split the marker across nodes. The
 * placeholder has no markdown meaning, so it reaches the HTML tree intact.
 */
const SENTINEL = '';
const SENTINEL_ANY = //g;
const PLACEHOLDER = /(\d+)/g;
/** The placeholder as the markdown parser writes it into a link address. */
const PLACEHOLDER_IN_URL = new RegExp(`${encodeURIComponent(SENTINEL)}\\d+${encodeURIComponent(SENTINEL)}`, 'g');

/**
 * Replaces each citation group with a placeholder and returns the groups by
 * index. While streaming, a marker that is still arriving is dropped first so
 * its raw text never flashes before the chip appears.
 */
export function prepareCitationContent(content: string, streaming: boolean): { markdown: string; groups: CitationGroup[] } {
    const text = streaming ? stripTrailingPartialCitation(content) : content;
    if (!hasCitations(text)) { return { markdown: text, groups: [] }; }

    const groups: CitationGroup[] = [];
    let markdown = '';
    // A literal sentinel in the answer would be read as a placeholder; drop it.
    for (const token of tokenizeCitations(text.replace(SENTINEL_ANY, ''))) {
        if (token.kind === 'text') {
            markdown += token.value;
        } else {
            markdown += `${SENTINEL}${groups.length}${SENTINEL}`;
            groups.push({ raw: token.raw, citations: token.citations });
        }
    }
    return { markdown, groups };
}

/** The slice of the hast tree this pass reads and writes. */
interface HastNode {
    type: string;
    value?: string;
    tagName?: string;
    properties?: Record<string, unknown>;
    children?: HastNode[];
}

/**
 * Rehype plugin turning placeholders into `<iris-citation data-group="n">`
 * elements. Runs after Streamdown's sanitizer, so the element needs no
 * allow-listing, and nothing a model writes can produce one: the sentinel is
 * stripped from the input in `prepareCitationContent`. Inside `code`/`pre` the
 * original marker text is put back, so a quoted marker stays literal.
 */
export function rehypeIrisCitations(groups: CitationGroup[]) {
    const expand = (value: string, inCode: boolean): HastNode[] => {
        if (inCode) {
            return [{ type: 'text', value: value.replace(PLACEHOLDER, (_m, i: string) => groups[Number(i)]?.raw ?? '') }];
        }
        const out: HastNode[] = [];
        let last = 0;
        for (const match of value.matchAll(PLACEHOLDER)) {
            const index = match.index ?? 0;
            if (index > last) { out.push({ type: 'text', value: value.slice(last, index) }); }
            if (groups[Number(match[1])]) {
                out.push({ type: 'element', tagName: CITATION_TAG, properties: { dataGroup: match[1] }, children: [] });
            }
            last = index + match[0].length;
        }
        if (last < value.length) { out.push({ type: 'text', value: value.slice(last) }); }
        return out;
    };

    /**
     * Moves the chips of a link behind it. The link renders as a button, and a chip inside
     * would open the link together with its popover. A link left without text is dropped.
     * A marker directly after a bare URL is parsed as part of its address, so it is cut out there.
     */
    const liftChips = (link: HastNode): HastNode[] => {
        const chips: HastNode[] = [];
        const detach = (node: HastNode): void => {
            node.children = node.children?.filter((child) => {
                if (child.tagName === CITATION_TAG) { chips.push(child); return false; }
                const wasEmpty = !child.children?.length;
                detach(child);
                return wasEmpty || !!child.children?.length;
            });
        };
        detach(link);
        const href = link.properties?.['href'];
        if (typeof href === 'string') { link.properties = { ...link.properties, href: href.replace(PLACEHOLDER_IN_URL, '') }; }
        return link.children?.length ? [link, ...chips] : chips;
    };

    const walk = (node: HastNode, inCode: boolean): void => {
        if (!node.children) { return; }
        const code = inCode || node.tagName === 'code' || node.tagName === 'pre';
        node.children = node.children.flatMap((child) => {
            if (child.type === 'text' && child.value?.includes(SENTINEL)) {
                return expand(child.value, code);
            }
            walk(child, code);
            return child.tagName === 'a' ? liftChips(child) : [child];
        });
    };

    return (tree: HastNode) => { walk(tree, false); };
}
