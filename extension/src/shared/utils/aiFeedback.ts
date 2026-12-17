import { latestById } from '@shared/utils/latestById';

export const AI_FEEDBACK_REQUEST_LIMIT = 10;

export type AiFeedbackSeverity = 'high' | 'medium' | 'low';

export type AiFeedbackState = 'none' | 'running' | 'timedOut' | 'done' | 'failed';

const SUGGESTION_PREFIX = /^NonGradedFeedbackSuggestion:\s*/;
const LINE_MARKER = '_line:';
const LINE_RANGE = /^(\d+)(?:-(\d+))?$/;
const SEVERITY_ORDER: readonly string[] = ['high', 'medium', 'low'];

export function isAthenaResult(result: { assessmentType?: string } | undefined): boolean {
    return result?.assessmentType === 'AUTOMATIC_ATHENA';
}

/**
 * A result that is neither successful nor failed is an Athena run in flight. Its
 * `completionDate` is the deadline after which Artemis treats the run as lost; the run is
 * still running at the deadline itself.
 */
export function deriveAiFeedbackStatus<R extends { id?: number; successful?: boolean; completionDate?: string }>(
    results: readonly R[] | undefined,
    now: number,
): { state: AiFeedbackState; usedRequests: number; latest?: R; latestSuccessful?: R; runningUntil?: number } {
    const latest = latestById(results);
    const successful = (results ?? []).filter((r) => r.successful === true);
    const usedRequests = successful.length;
    const latestSuccessful = latestById(successful);
    if (!latest) { return { state: 'none', usedRequests }; }
    if (latest.successful === true) { return { state: 'done', usedRequests, latest, latestSuccessful }; }
    if (latest.successful === false) { return { state: 'failed', usedRequests, latest, latestSuccessful }; }
    const deadline = latest.completionDate ? Date.parse(latest.completionDate) : Number.NaN;
    if (deadline >= now) {
        return { state: 'running', usedRequests, latest, latestSuccessful, runningUntil: deadline };
    }
    return { state: 'timedOut', usedRequests, latest, latestSuccessful };
}

/** Replaces the result with the same id or appends it. A placeholder never replaces a final result. */
export function withAthenaResult<R extends { id?: number; successful?: boolean }>(results: readonly R[], result: R): R[] {
    const index = results.findIndex((r) => r.id === result.id);
    if (index < 0) { return [...results, result]; }
    if (results[index].successful !== undefined && result.successful === undefined) { return [...results]; }
    return results.map((r, i) => (i === index ? result : r));
}

/** Lines are 0-based, as in the Artemis feedback reference `file:<path>_line:<start>[-<end>]`. */
export function parseFeedbackReference(
    reference: string | undefined,
): { path: string; startLine: number; endLine: number } | undefined {
    if (!reference?.startsWith('file:')) { return undefined; }
    const split = reference.lastIndexOf(LINE_MARKER);
    if (split < 0) { return undefined; }
    const match = LINE_RANGE.exec(reference.slice(split + LINE_MARKER.length));
    if (!match) { return undefined; }
    const startLine = Number(match[1]);
    const endLine = match[2] === undefined ? startLine : Number(match[2]);
    if (endLine < startLine) { return undefined; }
    return { path: reference.slice('file:'.length, split), startLine, endLine };
}

export function aiFeedbackTitle(text: string | undefined): string {
    return (text ?? '').replace(SUGGESTION_PREFIX, '').trim();
}

export function severityRank(severity: string | undefined): number {
    const index = severity === undefined ? -1 : SEVERITY_ORDER.indexOf(severity);
    return index < 0 ? SEVERITY_ORDER.length : index;
}

export function sortBySeverity<T extends { severity?: string }>(items: readonly T[]): T[] {
    return [...items].sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
}
