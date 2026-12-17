/**
 * Enrichment-error policy for `fetchAndEnrichExerciseDetails`:
 *
 *   401 / 403           → rethrow (auth state invalid; caller surfaces login UI)
 *   5xx / network       → log warning, continue (exercise page must still open)
 *   Malformed JSON      → rethrow (schema/contract failure must not be hidden)
 *   404 / null body     → handled inside the API layer; loader sees `null`
 */

import * as assert from 'assert';

import type { ArtemisApiService } from '@extension/api';
import { fetchAndEnrichExerciseDetails, fetchArchivedCourseDetail } from '@extension/controller/exerciseDataLoader';
import type { ExerciseDetailsResponse, ProgrammingSubmission, ResultSummary } from '@extension/types';
import { ApiError, MalformedResponseError } from '@extension/types';

/**
 * A participation as the stubbed `getExerciseDetails` returns it. Submissions
 * are optional because most tests here only care about the pending-submission
 * map, but the feedback-attachment suite needs real ones.
 */
interface StubParticipation {
    id: number;
    submissions?: Array<{ id: number; results?: Array<{ id: number; assessmentType?: string; successful?: boolean; feedbacks?: unknown[] }> }>;
}

interface ApiStubOptions {
    pendingSubmissionResult?: ProgrammingSubmission | null | (() => Promise<never>);
    resultWithFeedbacks?: ResultSummary | null | (() => Promise<never>);
    /** Override the participations the stubbed exercise carries. Defaults to a single participation id 5001. */
    participations?: StubParticipation[];
    /**
     * Per-participation overrides for the two enrichment calls. When set,
     * these take precedence over the global `pendingSubmissionResult` /
     * `resultWithFeedbacks` options for that participationId. Used to
     * model the multi-participation cases (different builds in flight on
     * graded vs. practice).
     */
    /** Stub for `getResultDetails`; records its calls in `detailCalls`. */
    resultDetails?: unknown[] | (() => Promise<never>);
    perParticipation?: Record<number, {
        pendingSubmissionResult?: ProgrammingSubmission | null | (() => Promise<never>);
        resultWithFeedbacks?: ResultSummary | null | (() => Promise<never>);
    }>;
}

function makeApiStub(opts: ApiStubOptions): {
    api: ArtemisApiService;
    pendingCalls: number;
    resultCalls: number;
    detailCalls: Array<[number, number]>;
} {
    const state = { pendingCalls: 0, resultCalls: 0, detailCalls: [] as Array<[number, number]> };

    const exerciseDetails: ExerciseDetailsResponse = {
        exercise: {
            id: 1,
            studentParticipations: opts.participations ?? [{ id: 5001 }],
        },
    } as unknown as ExerciseDetailsResponse;

    const resolveValue = <T>(
        participationId: number,
        global: T | (() => Promise<never>) | undefined,
        perKey: 'pendingSubmissionResult' | 'resultWithFeedbacks',
    ): T | null | (() => Promise<never>) => {
        const perPart = opts.perParticipation?.[participationId]?.[perKey] as T | (() => Promise<never>) | undefined;
        const resolved = perPart !== undefined ? perPart : global;
        return resolved === undefined ? null : (resolved as T | null | (() => Promise<never>));
    };

    const api = {
        getExerciseDetails: async () => structuredClone(exerciseDetails),
        getLatestPendingSubmission: async (participationId: number) => {
            state.pendingCalls++;
            const resolved = resolveValue<ProgrammingSubmission | null>(
                participationId,
                opts.pendingSubmissionResult,
                'pendingSubmissionResult',
            );
            if (typeof resolved === 'function') { return (resolved as () => Promise<never>)(); }
            return resolved;
        },
        getLatestResultWithFeedbacks: async (participationId: number) => {
            state.resultCalls++;
            const resolved = resolveValue<ResultSummary | null>(
                participationId,
                opts.resultWithFeedbacks,
                'resultWithFeedbacks',
            );
            if (typeof resolved === 'function') { return (resolved as () => Promise<never>)(); }
            return resolved;
        },
        getResultDetails: async (participationId: number, resultId: number) => {
            state.detailCalls.push([participationId, resultId]);
            if (typeof opts.resultDetails === 'function') { return opts.resultDetails(); }
            return opts.resultDetails ?? [];
        },
    } as unknown as ArtemisApiService;

    return {
        api,
        get pendingCalls() { return state.pendingCalls; },
        get resultCalls() { return state.resultCalls; },
        get detailCalls() { return state.detailCalls; },
    };
}

suite('fetchAndEnrichExerciseDetails — enrichment-error policy', () => {
    test('401 from pending-submission rethrows (auth state invalid)', async () => {
        const stub = makeApiStub({
            pendingSubmissionResult: () => Promise.reject(new ApiError('auth', 401)),
        });

        await assert.rejects(
            () => fetchAndEnrichExerciseDetails(stub.api, 1),
            (err: unknown) => err instanceof ApiError && err.status === 401,
        );
    });

    test('403 from pending-submission rethrows', async () => {
        const stub = makeApiStub({
            pendingSubmissionResult: () => Promise.reject(new ApiError('forbidden', 403)),
        });

        await assert.rejects(
            () => fetchAndEnrichExerciseDetails(stub.api, 1),
            (err: unknown) => err instanceof ApiError && err.status === 403,
        );
    });

    test('500 from pending-submission is logged and continues (exercise still loads)', async () => {
        const stub = makeApiStub({
            pendingSubmissionResult: () => Promise.reject(new ApiError('server', 500)),
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);
        assert.ok(data, 'exercise data must still resolve when enrichment fails');
        assert.strictEqual(stub.resultCalls, 1, 'subsequent enrichment must still run');
    });

    test('network error from pending-submission is logged and continues', async () => {
        const stub = makeApiStub({
            pendingSubmissionResult: () => Promise.reject(new TypeError('fetch failed')),
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);
        assert.ok(data);
    });

    test('MalformedResponseError from pending-submission rethrows (schema failure)', async () => {
        const stub = makeApiStub({
            pendingSubmissionResult: () => Promise.reject(
                new MalformedResponseError(
                    'Malformed pending-submission response for participation 5001: unexpected token',
                    200,
                    'parse error',
                ),
            ),
        });

        await assert.rejects(
            () => fetchAndEnrichExerciseDetails(stub.api, 1),
            (err: unknown) => err instanceof MalformedResponseError,
        );
    });

    test('401 from latest-result-with-feedbacks rethrows', async () => {
        const stub = makeApiStub({
            pendingSubmissionResult: null,
            resultWithFeedbacks: () => Promise.reject(new ApiError('auth', 401)),
        });

        await assert.rejects(
            () => fetchAndEnrichExerciseDetails(stub.api, 1),
            (err: unknown) => err instanceof ApiError && err.status === 401,
        );
    });

    test('500 from latest-result-with-feedbacks is logged and continues', async () => {
        const stub = makeApiStub({
            pendingSubmissionResult: null,
            resultWithFeedbacks: () => Promise.reject(new ApiError('server', 500)),
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);
        assert.ok(data);
    });

    test('MalformedResponseError from latest-result-with-feedbacks rethrows (schema failure)', async () => {
        const stub = makeApiStub({
            pendingSubmissionResult: null,
            resultWithFeedbacks: () => Promise.reject(
                new MalformedResponseError(
                    'Malformed latest-result response for participation 5001: unexpected token',
                    200,
                    'parse error',
                ),
            ),
        });

        await assert.rejects(
            () => fetchAndEnrichExerciseDetails(stub.api, 1),
            (err: unknown) => err instanceof MalformedResponseError,
        );
    });
});

suite('fetchAndEnrichExerciseDetails — per-participation pending submission map (#168)', () => {
    test('two participations with concurrent pending submissions both land in the map under distinct keys', async () => {
        const stub = makeApiStub({
            participations: [{ id: 100 }, { id: 200 }],
            perParticipation: {
                100: { pendingSubmissionResult: { id: 9001 } as unknown as ProgrammingSubmission },
                200: { pendingSubmissionResult: { id: 9002 } as unknown as ProgrammingSubmission },
            },
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);
        const map = data.pendingSubmissionsByParticipationId ?? {};
        assert.ok(map[100], 'participation 100 must have a pending entry');
        assert.ok(map[200], 'participation 200 must have a pending entry');
        // Neither entry may be silently lost.
        assert.strictEqual(Object.keys(map).length, 2);
    });

    test('REST ProgrammingSubmission is normalized to a lean { participationId } DTO', async () => {
        // The loader must not just stash the raw ProgrammingSubmission. The
        // wire DTO is intentionally minimal because state + buildTimingInfo
        // only ever arrive via the WebSocket submissionProcessing path.
        const rawSubmission = {
            id: 7777,
            commitHash: 'abc123',
            submissionDate: '2026-05-21T10:00:00Z',
            // Deliberately no state and no top-level participationId, matching
            // what parseProgrammingSubmission produces.
        } as unknown as ProgrammingSubmission;

        const stub = makeApiStub({
            participations: [{ id: 42 }],
            pendingSubmissionResult: rawSubmission,
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);
        const entry = data.pendingSubmissionsByParticipationId?.[42];
        assert.ok(entry, 'entry must exist for participation 42');
        assert.strictEqual(entry.participationId, 42);
        assert.strictEqual(entry.state, undefined, 'state must remain undefined; WS path supplies it later');
        assert.strictEqual(entry.buildTimingInfo, undefined, 'buildTimingInfo must remain undefined here');
        // Ensure no raw API fields leaked through the normalization.
        assert.strictEqual((entry as unknown as Record<string, unknown>).commitHash, undefined);
        assert.strictEqual((entry as unknown as Record<string, unknown>).id, undefined);
    });

    test('one participation 500-failing does not drop another participation\'s pending entry', async () => {
        const stub = makeApiStub({
            participations: [{ id: 100 }, { id: 200 }],
            perParticipation: {
                100: { pendingSubmissionResult: () => Promise.reject(new ApiError('server', 500)) },
                200: { pendingSubmissionResult: { id: 9002 } as unknown as ProgrammingSubmission },
            },
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);
        const map = data.pendingSubmissionsByParticipationId ?? {};
        assert.strictEqual(map[100], undefined, 'failed call yields no entry but does not abort the load');
        assert.ok(map[200], 'sibling participation\'s data is preserved');
    });

    test('auth error on one participation\'s call still rethrows after all participations settle', async () => {
        // Even with parallel enrichment, auth errors must still abort the load;
        // they are not enrichment-recoverable. Promise.allSettled lets every
        // sibling call settle first so background calls do not keep logging
        // after the rejection.
        const stub = makeApiStub({
            participations: [{ id: 100 }, { id: 200 }],
            perParticipation: {
                100: { pendingSubmissionResult: () => Promise.reject(new ApiError('auth', 401)) },
                200: { pendingSubmissionResult: { id: 9002 } as unknown as ProgrammingSubmission },
            },
        });

        await assert.rejects(
            () => fetchAndEnrichExerciseDetails(stub.api, 1),
            (err: unknown) => err instanceof ApiError && err.status === 401,
        );
        // Both per-participation pending calls are attempted before the throw:
        // "settle, then rethrow" rather than "fail-fast".
        assert.strictEqual(stub.pendingCalls, 2);
    });

    test('participations with no pending submission produce no map entry', async () => {
        const stub = makeApiStub({
            participations: [{ id: 100 }, { id: 200 }],
            pendingSubmissionResult: null,
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);
        assert.deepStrictEqual(data.pendingSubmissionsByParticipationId, {});
    });
});

suite('fetchAndEnrichExerciseDetails — latest-result feedback attachment', () => {
    const FRESH = [{ id: 1, text: 'fresh feedback' }];

    /** Newest submission (id 2) holds the result; nothing is building. */
    const settled: StubParticipation[] = [{
        id: 5001,
        submissions: [
            { id: 1, results: [{ id: 10 }] },
            { id: 2, results: [{ id: 20 }] },
        ],
    }];

    /**
     * Newest submission (id 2) is resultless. That is what a build in flight
     * looks like: `getLatestPendingSubmission` defines a pending submission as
     * one without a result.
     */
    const buildInFlight: StubParticipation[] = [{
        id: 5001,
        submissions: [
            { id: 1, results: [{ id: 10 }] },
            { id: 2, results: [] },
        ],
    }];

    function resultsOf(data: ExerciseDetailsResponse): Array<{ id: number; feedbacks?: unknown[] }> {
        const participations = (data.exercise as unknown as { studentParticipations: StubParticipation[] })
            .studentParticipations;
        return participations[0].submissions?.flatMap(sub => sub.results ?? []) ?? [];
    }

    test('attaches feedbacks to the newest result when nothing is building', async () => {
        const stub = makeApiStub({
            participations: settled,
            pendingSubmissionResult: null,
            resultWithFeedbacks: { id: 20, feedbacks: FRESH } as unknown as ResultSummary,
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);
        const results = resultsOf(data);

        assert.deepStrictEqual(results.find(r => r.id === 20)?.feedbacks, FRESH);
        assert.strictEqual(results.find(r => r.id === 10)?.feedbacks, undefined,
            'the older result must not be touched');
    });

    test('keeps the feedbacks when a build is pending and the newest submission has no result yet', async () => {
        // The regression: the server returned feedbacks, the newest submission
        // is resultless, and the old code silently discarded them.
        const stub = makeApiStub({
            participations: buildInFlight,
            pendingSubmissionResult: { id: 77 } as unknown as ProgrammingSubmission,
            resultWithFeedbacks: { id: 10, feedbacks: FRESH } as unknown as ResultSummary,
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);

        assert.deepStrictEqual(
            resultsOf(data).find(r => r.id === 10)?.feedbacks,
            FRESH,
            'feedbacks must land on the previous result while the build runs',
        );
    });

    test('does not resurface an older result when the newest submission is resultless but nothing is pending', async () => {
        // A finished build-failed submission is also resultless. Falling back
        // here would show test results the student no longer has.
        const stub = makeApiStub({
            participations: buildInFlight,
            pendingSubmissionResult: null,
            resultWithFeedbacks: { id: 10, feedbacks: FRESH } as unknown as ResultSummary,
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);

        assert.strictEqual(
            resultsOf(data).find(r => r.id === 10)?.feedbacks,
            undefined,
            'no pending build means no fallback',
        );
    });

    test('does not resurface an older result when the pending request failed', async () => {
        // A rejected pending call is not evidence of a build. Treating it as one
        // would make the fallback unconditional.
        const stub = makeApiStub({
            participations: buildInFlight,
            pendingSubmissionResult: () => Promise.reject(new ApiError('server', 500)),
            resultWithFeedbacks: { id: 10, feedbacks: FRESH } as unknown as ResultSummary,
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);

        assert.strictEqual(
            resultsOf(data).find(r => r.id === 10)?.feedbacks,
            undefined,
            'a failed pending lookup must not enable the fallback',
        );
    });
});

suite('fetchAndEnrichExerciseDetails, Athena results', () => {
    const withAthena: StubParticipation[] = [{
        id: 5001,
        submissions: [{
            id: 1,
            results: [
                { id: 10, assessmentType: 'AUTOMATIC' },
                { id: 11, assessmentType: 'AUTOMATIC_ATHENA', successful: true, feedbacks: [{ id: 99 }] },
            ],
        }],
    }];

    function submissionResults(data: ExerciseDetailsResponse): Array<{ id: number; feedbacks?: unknown[] }> {
        const participations = (data.exercise as unknown as { studentParticipations: StubParticipation[] })
            .studentParticipations;
        return participations[0].submissions?.flatMap(sub => sub.results ?? []) ?? [];
    }

    test('moves nested Athena results out of the submissions into athenaResultsByParticipationId', async () => {
        const stub = makeApiStub({ participations: withAthena });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);

        assert.deepStrictEqual(submissionResults(data).map(r => r.id), [10]);
        const athena = data.athenaResultsByParticipationId?.[5001];
        assert.strictEqual(athena?.length, 1);
        assert.strictEqual(athena[0].id, 11);
        assert.strictEqual(athena[0].participationId, 5001);
        assert.strictEqual(athena[0].feedbacks, undefined, 'Athena results are stored without feedbacks');
    });

    test('loads the build feedbacks with getResultDetails when the latest result is an Athena result', async () => {
        const buildFeedbacks = [{ id: 1, text: 'build feedback' }];
        const stub = makeApiStub({
            participations: withAthena,
            resultWithFeedbacks: {
                id: 11, assessmentType: 'AUTOMATIC_ATHENA', feedbacks: [{ id: 99, text: 'athena' }],
            } as unknown as ResultSummary,
            resultDetails: buildFeedbacks,
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);

        assert.deepStrictEqual(stub.detailCalls, [[5001, 10]]);
        const results = submissionResults(data);
        assert.deepStrictEqual(results.find(r => r.id === 10)?.feedbacks, buildFeedbacks);
        assert.ok(
            results.every(r => !(r.feedbacks as Array<{ id?: number }> | undefined)?.some(f => f.id === 99)),
            'Athena feedbacks are attached to no build result',
        );
    });

    test('a failed getResultDetails is non-fatal', async () => {
        const stub = makeApiStub({
            participations: withAthena,
            resultWithFeedbacks: { id: 11, assessmentType: 'AUTOMATIC_ATHENA', feedbacks: [{ id: 99 }] } as unknown as ResultSummary,
            resultDetails: () => Promise.reject(new ApiError('server', 500)),
        });

        const data = await fetchAndEnrichExerciseDetails(stub.api, 1);

        assert.strictEqual(submissionResults(data).find(r => r.id === 10)?.feedbacks, undefined);
    });
});

/**
 * `courses/{id}/for-dashboard` is gone server-side, so the archived detail is
 * composed from two responses: the archive row for the course metadata and
 * `exercises-for-overview` for its exercises.
 */
suite('fetchArchivedCourseDetail', () => {
    function makeArchiveApi(overrides: {
        archived?: unknown[];
        exercises?: unknown[] | (() => Promise<never>);
    } = {}): ArtemisApiService {
        return {
            getArchivedCourses: async () => overrides.archived ?? [
                { id: 42, title: 'Old Course', semester: 'WS23/24', color: '#abc' },
            ],
            getCourseExercisesForOverview: async () => {
                const exercises = overrides.exercises ?? [
                    { id: 7, title: 'Archived Exercise', studentParticipations: [{ id: 1, repositoryUri: 'git://x' }] },
                ];
                return typeof exercises === 'function' ? exercises() : exercises;
            },
        } as unknown as ArtemisApiService;
    }

    test('composes the detail from the archive row and the fetched exercises', async () => {
        const detail = await fetchArchivedCourseDetail(makeArchiveApi(), 42);

        assert.strictEqual(detail.course.id, 42);
        assert.strictEqual(detail.course.title, 'Old Course');
        assert.strictEqual(detail.course.semester, 'WS23/24');
        assert.strictEqual(detail.course.isArchived, true);
        assert.deepStrictEqual(
            (detail.course.exercises ?? []).map(e => e.id), [7],
            'the exercises are the second response, not part of the archive row',
        );
    });

    test('rejects when the course is not in the archive list', async () => {
        await assert.rejects(
            () => fetchArchivedCourseDetail(makeArchiveApi({ archived: [{ id: 1 }] }), 42),
            /Archived course 42/,
        );
    });

    test('propagates a failing exercise fetch instead of rendering an empty course', async () => {
        await assert.rejects(
            () => fetchArchivedCourseDetail(
                makeArchiveApi({ exercises: () => Promise.reject(new ApiError('server', 500)) }), 42,
            ),
            ApiError,
        );
    });
});
