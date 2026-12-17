import { describe, expect, it } from 'vitest';

import {
    aiFeedbackTitle,
    deriveAiFeedbackStatus,
    isAthenaResult,
    parseFeedbackReference,
    severityRank,
    sortBySeverity,
    withAthenaResult,
} from '@shared/utils/aiFeedback';

const now = Date.parse('2026-12-17T10:00:00Z');

describe('isAthenaResult', () => {
    it('detects the Athena assessment type only', () => {
        expect(isAthenaResult({ assessmentType: 'AUTOMATIC_ATHENA' })).toBe(true);
        expect(isAthenaResult({ assessmentType: 'AUTOMATIC' })).toBe(false);
        expect(isAthenaResult({})).toBe(false);
        expect(isAthenaResult(undefined)).toBe(false);
    });
});

describe('withAthenaResult', () => {
    it('appends a new id and replaces a known one', () => {
        const added = withAthenaResult<{ id: number; successful?: boolean }>([{ id: 1, successful: true }], { id: 2 });
        expect(added).toEqual([{ id: 1, successful: true }, { id: 2 }]);
        expect(withAthenaResult(added, { id: 2, successful: false })).toEqual([{ id: 1, successful: true }, { id: 2, successful: false }]);
    });

    it('keeps a final result over a later placeholder with the same id', () => {
        expect(withAthenaResult([{ id: 2, successful: true }], { id: 2 })).toEqual([{ id: 2, successful: true }]);
    });
});

describe('deriveAiFeedbackStatus', () => {
    it('is none without results', () => {
        expect(deriveAiFeedbackStatus([], now)).toEqual({ state: 'none', usedRequests: 0 });
        expect(deriveAiFeedbackStatus(undefined, now).state).toBe('none');
    });

    it('is running while the newest result is pending before its deadline', () => {
        const status = deriveAiFeedbackStatus(
            [{ id: 1, successful: true }, { id: 2, completionDate: '2026-12-17T10:04:00Z' }],
            now,
        );
        expect(status.state).toBe('running');
        expect(status.usedRequests).toBe(1);
        expect(status.latestSuccessful?.id).toBe(1);
        expect(status.runningUntil).toBe(Date.parse('2026-12-17T10:04:00Z'));
    });

    it('is timedOut when the pending result is past its deadline', () => {
        const status = deriveAiFeedbackStatus(
            [{ id: 1, successful: true }, { id: 2, completionDate: '2026-12-17T09:59:00Z' }],
            now,
        );
        expect(status.state).toBe('timedOut');
        expect(status.latestSuccessful?.id).toBe(1);
        expect(status.runningUntil).toBeUndefined();
    });

    it('is still running at exactly its deadline', () => {
        const status = deriveAiFeedbackStatus([{ id: 2, completionDate: new Date(now).toISOString() }], now);
        expect(status.state).toBe('running');
        expect(status.runningUntil).toBe(now);
    });

    it('is timedOut when the pending result has no completionDate', () => {
        expect(deriveAiFeedbackStatus([{ id: 1, successful: true }, { id: 2 }], now).state).toBe('timedOut');
    });

    it('is failed when the newest result is unsuccessful', () => {
        const status = deriveAiFeedbackStatus(
            [{ id: 1, successful: true }, { id: 3, successful: false }],
            now,
        );
        expect(status.state).toBe('failed');
        expect(status.latestSuccessful?.id).toBe(1);
    });

    it('is done and picks the latest by highest id', () => {
        const status = deriveAiFeedbackStatus(
            [{ id: 5, successful: true }, { id: 4, successful: true }],
            now,
        );
        expect(status.state).toBe('done');
        expect(status.usedRequests).toBe(2);
        expect(status.latest?.id).toBe(5);
    });
});

describe('parseFeedbackReference', () => {
    it('parses a line range', () => {
        expect(parseFeedbackReference('file:src/de/tum/Sort.java_line:12-15')).toEqual({
            path: 'src/de/tum/Sort.java',
            startLine: 12,
            endLine: 15,
        });
    });

    it('uses the last _line: marker and defaults the end to the start', () => {
        expect(parseFeedbackReference('file:a/b_line:x/C.java_line:3')).toEqual({
            path: 'a/b_line:x/C.java',
            startLine: 3,
            endLine: 3,
        });
    });

    it('rejects malformed references', () => {
        expect(parseFeedbackReference('file:A.java_line:5-2')).toBeUndefined();
        expect(parseFeedbackReference('file:A.java_line:')).toBeUndefined();
        expect(parseFeedbackReference('A.java_line:3')).toBeUndefined();
        expect(parseFeedbackReference(undefined)).toBeUndefined();
    });
});

describe('aiFeedbackTitle', () => {
    it('strips the suggestion prefix', () => {
        expect(aiFeedbackTitle('NonGradedFeedbackSuggestion: The swap loses a value')).toBe('The swap loses a value');
        expect(aiFeedbackTitle('Plain')).toBe('Plain');
        expect(aiFeedbackTitle(undefined)).toBe('');
    });

    it('trims the whole title', () => {
        expect(aiFeedbackTitle('Plain ')).toBe('Plain');
        expect(aiFeedbackTitle('NonGradedFeedbackSuggestion: X  ')).toBe('X');
    });
});

describe('severity ordering', () => {
    it('ranks known severities before unknown ones', () => {
        expect(['high', 'medium', 'low', undefined, 'x'].map(severityRank)).toEqual([0, 1, 2, 3, 3]);
    });

    it('sorts stably by severity', () => {
        const sorted = sortBySeverity([
            { severity: 'low' },
            {},
            { severity: 'high' },
            { severity: 'medium' },
            { severity: 'high', n: 2 },
        ]);
        expect(sorted).toEqual([
            { severity: 'high' },
            { severity: 'high', n: 2 },
            { severity: 'medium' },
            { severity: 'low' },
            {},
        ]);
    });
});
