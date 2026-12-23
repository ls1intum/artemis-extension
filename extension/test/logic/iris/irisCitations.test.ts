import { describe, expect, it } from 'vitest';

import {
    citationKind,
    citationLabel,
    citationLocation,
    citationMetaFor,
    parseCitation,
    parseCitationMeta,
    stripCitations,
    stripTrailingPartialCitation,
    tokenizeCitations,
} from '@shared/irisCitations';
import { stripMarkdown } from '@shared/stripMarkdown';

const slide = '[cite:L:42:12:::Recursion:Explains the base case]';
const video = '[cite:L:43::185:250:Call stack:Walks through a trace:vt3]';
const faq = '[cite:F:7:::::Deadlines:When the exercise closes]';

describe('parseCitation', () => {
    it('reads every field of a slide citation', () => {
        expect(parseCitation(slide)).toEqual({
            type: 'L', entityId: '42', page: '12', start: '', end: '', keyword: 'Recursion', summary: 'Explains the base case',
        });
    });

    it('drops a version field but keeps colons inside the summary', () => {
        expect(parseCitation('[cite:L:1:2:::Key:a: b:va3]')?.summary).toBe('a: b');
        // A summary that merely ends in a number is not a version field.
        expect(parseCitation('[cite:L:1:2:::Key:see part:3]')?.summary).toBe('see part:3');
    });

    it('rejects unknown types and missing fields', () => {
        expect(parseCitation('[cite:X:1:2:::Key:s]')).toBeUndefined();
        expect(parseCitation('[cite:L:1:2]')).toBeUndefined();
    });
});

describe('tokenizeCitations', () => {
    it('groups citations separated only by whitespace into one chip', () => {
        const tokens = tokenizeCitations(`Use recursion ${slide} ${video}. Also ${faq}`);
        expect(tokens.map((t) => t.kind)).toEqual(['text', 'citations', 'text', 'citations']);
        const [, first, middle, last] = tokens;
        expect(first.kind === 'citations' && first.citations.map((c) => c.entityId)).toEqual(['42', '43']);
        expect(middle).toEqual({ kind: 'text', value: '. Also ' });
        expect(last.kind === 'citations' && last.citations).toHaveLength(1);
    });

    it('leaves text without citations as one text token', () => {
        expect(tokenizeCitations('see [the docs](https://x.y)')).toEqual([{ kind: 'text', value: 'see [the docs](https://x.y)' }]);
    });
});

describe('labels and locations', () => {
    it('names the kind and position of each citation', () => {
        const s = parseCitation(slide)!;
        const v = parseCitation(video)!;
        const f = parseCitation(faq)!;
        expect([citationKind(s), citationKind(v), citationKind(f)]).toEqual(['slide', 'video', 'faq']);
        expect(citationLocation(s)).toEqual({ label: 'Slide', value: '12' });
        expect(citationLocation(v)).toEqual({ label: 'Video', value: '3:05–4:10' });
        expect(citationLocation(f)).toBeUndefined();
    });

    it('falls back to the type when the keyword is empty', () => {
        expect(citationLabel(parseCitation('[cite:F:7:::::]')!)).toBe('FAQ');
        expect(citationLabel(parseCitation('[cite:L:7:::::]')!)).toBe('Source');
    });
});

describe('stripping', () => {
    it('removes markers and the space before them', () => {
        expect(stripCitations(`Use recursion ${slide} ${video}.`)).toBe('Use recursion.');
    });

    it('is applied by stripMarkdown for the plain previews', () => {
        expect(stripMarkdown(`**Check** the base case ${slide}.`)).toBe('Check the base case.');
    });

    it('hides a marker that is still being streamed in', () => {
        expect(stripTrailingPartialCitation('Use recursion [cite:L:42:1')).toBe('Use recursion ');
        expect(stripTrailingPartialCitation('Use recursion [ci')).toBe('Use recursion ');
        expect(stripTrailingPartialCitation(`done ${slide}`)).toBe(`done ${slide}`);
    });
});

describe('citation meta', () => {
    it('keeps only well-formed entries', () => {
        expect(parseCitationMeta(undefined)).toEqual([]);
        expect(parseCitationMeta([
            { entityId: 42, lectureTitle: 'Algorithms', lectureUnitTitle: 'Recursion', courseId: 1 },
            { entityId: '43' },
            null,
        ])).toEqual([{ entityId: 42, lectureTitle: 'Algorithms', lectureUnitTitle: 'Recursion' }]);
    });

    it('selects the entries a text cites', () => {
        const meta = [{ entityId: 42 }, { entityId: 43 }, { entityId: 99 }];
        expect(citationMetaFor(`a ${slide} b ${video}`, meta)).toEqual([{ entityId: 42 }, { entityId: 43 }]);
        expect(citationMetaFor('no citations', meta)).toEqual([]);
    });
});
