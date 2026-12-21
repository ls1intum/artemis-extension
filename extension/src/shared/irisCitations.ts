/**
 * Iris citation markers.
 *
 * Iris answers in course and lecture chats cite their sources inline as
 * `[cite:TYPE:ENTITY_ID:PAGE:START:END:KEYWORD:SUMMARY]`, optionally followed by
 * one version field (`:va3` for a slide, `:vt3` for a video) that the server
 * stamps before persisting. TYPE is `L` (lecture material; ENTITY_ID is a lecture
 * unit id) or `F` (FAQ). PAGE is a slide number, START/END are video positions
 * in seconds; all three may be empty. The summary may itself contain colons.
 *
 * The regex mirrors the Artemis web client (`iris-citation-text.model.ts`), the
 * server (`IrisCitationService.java`) and Pyris. Keep them in sync.
 */
const CITATION_PATTERN = /\[cite:[LF]:[^:[\]]+:[^:[\]]*:[^:[\]]*:[^:[\]]*:[^:[\]]*:[^[\]]*\]/g;

/** The trailing version field. The `va`/`vt` tag is what tells it apart from a summary that ends in a number. */
const VERSION_FIELD = /^v[at]\d+$/;

/** A marker plus the horizontal whitespace in front of it, for `stripCitations`. */
const CITATION_WITH_LEADING_SPACE = new RegExp(`[ \\t]*(?:${CITATION_PATTERN.source})`, 'g');

/** A partial marker at the very end of streaming text: anything from a lone `[` up to an unclosed `[cite:...`. */
const TRAILING_PARTIAL = /\[(?:c(?:i(?:t(?:e(?::[^\]\n]*)?)?)?)?)?$/;

export interface IrisCitation {
    /** `L` = lecture material, `F` = FAQ. */
    type: 'L' | 'F';
    entityId: string;
    /** Slide number, empty when the citation is not about a slide. */
    page: string;
    /** Video start in seconds, empty when the citation is not about a video. */
    start: string;
    end: string;
    keyword: string;
    summary: string;
}

/**
 * Lecture unit details the server resolves for the units an answer cites
 * (`citationInfo` on the websocket frame and on the session). FAQ citations
 * have none.
 */
export interface IrisCitationMeta {
    entityId: number;
    lectureTitle?: string;
    lectureUnitTitle?: string;
}

type CitationToken =
    | { kind: 'text'; value: string }
    /** One or more citations separated only by whitespace; rendered as a single chip. */
    | { kind: 'citations'; raw: string; citations: IrisCitation[] };

/** Parses one raw marker, or returns `undefined` when it is malformed. */
export function parseCitation(raw: string): IrisCitation | undefined {
    if (!raw.startsWith('[cite:') || !raw.endsWith(']')) { return undefined; }
    const parts = raw.slice('[cite:'.length, -1).split(':');
    if (parts.length < 7) { return undefined; }
    const [type, entityId, page, start, end, keyword] = parts;
    if ((type !== 'L' && type !== 'F') || !entityId) { return undefined; }
    const hasVersion = parts.length >= 8 && VERSION_FIELD.test(parts[parts.length - 1]);
    const summary = parts.slice(6, hasVersion ? -1 : undefined).join(':');
    return {
        type,
        entityId,
        page: page.trim(),
        start: start.trim(),
        end: end.trim(),
        keyword: keyword.trim(),
        summary: summary.trim(),
    };
}

/**
 * Splits text into plain runs and citation groups. Citations separated only by
 * whitespace form one group; that whitespace is dropped, as in the web client.
 * A marker that matches the pattern but does not parse stays plain text.
 */
export function tokenizeCitations(text: string): CitationToken[] {
    const tokens: CitationToken[] = [];
    let pendingText = '';
    let group: { raw: string; citations: IrisCitation[] } | undefined;

    const flushGroup = () => {
        if (!group) { return; }
        tokens.push({ kind: 'citations', ...group });
        group = undefined;
    };

    let lastIndex = 0;
    for (const match of text.matchAll(CITATION_PATTERN)) {
        const index = match.index ?? 0;
        const between = text.slice(lastIndex, index);
        lastIndex = index + match[0].length;
        const parsed = parseCitation(match[0]);

        if (group && parsed && /^\s*$/.test(between)) {
            group.raw += between + match[0];
            group.citations.push(parsed);
            continue;
        }
        flushGroup();
        pendingText += between;
        if (!parsed) {
            pendingText += match[0];
            continue;
        }
        if (pendingText) { tokens.push({ kind: 'text', value: pendingText }); }
        pendingText = '';
        group = { raw: match[0], citations: [parsed] };
    }
    flushGroup();
    pendingText += text.slice(lastIndex);
    if (pendingText) { tokens.push({ kind: 'text', value: pendingText }); }
    return tokens;
}

/** True when the text may contain a citation; a cheap guard before tokenizing. */
export function hasCitations(text: string): boolean {
    return text.includes('[cite:');
}

/**
 * Removes every citation marker, together with the horizontal whitespace in
 * front of it, so "uses recursion [cite:...]." reads "uses recursion.". For the
 * plain-text surfaces (previews, hovers) that cannot show a chip.
 */
export function stripCitations(text: string): string {
    if (!hasCitations(text)) { return text; }
    return text.replace(CITATION_WITH_LEADING_SPACE, '');
}

/**
 * Drops a citation marker that is still being streamed in (no closing bracket
 * yet), so the draft never flashes raw marker text before the chip appears.
 * Only for streaming text: a finished message is rendered as it is.
 */
export function stripTrailingPartialCitation(text: string): string {
    return text.replace(TRAILING_PARTIAL, '');
}

/** The chip label: the keyword, or a type-based fallback. */
export function citationLabel(citation: IrisCitation): string {
    return citation.keyword || (citation.type === 'F' ? 'FAQ' : 'Source');
}

/** What kind of material a citation points at; decides the icon and the location line. */
export function citationKind(citation: IrisCitation): 'faq' | 'video' | 'slide' | 'source' {
    if (citation.type === 'F') { return 'faq'; }
    if (citation.start) { return 'video'; }
    if (citation.page) { return 'slide'; }
    return 'source';
}

/** Seconds as `m:ss` (or `h:mm:ss`); a value that is not a number is shown as it came. */
function formatSeconds(value: string): string {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds < 0) { return value; }
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * Where in the material the citation points: `Slide` + `12`, or `Video` +
 * `3:05–4:10`. `undefined` when the marker names no position.
 */
export function citationLocation(citation: IrisCitation): { label: 'Slide' | 'Video'; value: string } | undefined {
    switch (citationKind(citation)) {
        case 'video': {
            const from = formatSeconds(citation.start);
            return { label: 'Video', value: citation.end ? `${from}–${formatSeconds(citation.end)}` : from };
        }
        case 'slide':
            return { label: 'Slide', value: citation.page };
        default:
            return undefined;
    }
}

/**
 * Narrows a server `citationInfo` array to well-formed entries. The field is
 * optional on the wire and the server omits it when empty, so anything that is
 * not an array of objects with a numeric `entityId` yields `[]`.
 */
export function parseCitationMeta(value: unknown): IrisCitationMeta[] {
    if (!Array.isArray(value)) { return []; }
    return value.flatMap((item): IrisCitationMeta[] => {
        if (item === null || typeof item !== 'object') { return []; }
        const entry = item as Record<string, unknown>;
        if (typeof entry['entityId'] !== 'number') { return []; }
        return [{
            entityId: entry['entityId'],
            ...(typeof entry['lectureTitle'] === 'string' ? { lectureTitle: entry['lectureTitle'] } : {}),
            ...(typeof entry['lectureUnitTitle'] === 'string' ? { lectureUnitTitle: entry['lectureUnitTitle'] } : {}),
        }];
    });
}

/**
 * The entries of `meta` for the lecture units `text` cites. The session-level
 * `citationInfo` covers the whole conversation; each message carries only its
 * own share so a merge or reload can attach it row by row.
 */
export function citationMetaFor(text: string, meta: IrisCitationMeta[]): IrisCitationMeta[] {
    if (meta.length === 0 || !hasCitations(text)) { return []; }
    const cited = new Set<number>();
    for (const token of tokenizeCitations(text)) {
        if (token.kind !== 'citations') { continue; }
        for (const citation of token.citations) {
            if (citation.type === 'L') { cited.add(Number(citation.entityId)); }
        }
    }
    return meta.filter((entry) => cited.has(entry.entityId));
}
