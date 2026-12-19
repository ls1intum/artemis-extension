import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { ExerciseDetailsResponse, ParticipationSummary, ResultSummary, SubmissionSummary } from '@extension/types';
import { createMockVsCodeApi } from '@test/react/__helpers__/vscodeApi';
import { useExerciseDetailStore } from '@webview/stores/useExerciseDetailStore';

const makeExerciseData = (overrides: Partial<ExerciseDetailsResponse> = {}): ExerciseDetailsResponse => ({
	exercise: {
		id: 1,
		title: 'Test Exercise',
		type: 'programming',
		studentParticipations: [],
		...overrides.exercise,
	},
	...overrides,
});

const makeParticipation = (overrides: Partial<ParticipationSummary> = {}): ParticipationSummary => ({
	id: 10,
	type: 'STUDENT',
	submissions: [],
	...overrides,
});

const makeResult = (overrides: Partial<ResultSummary> = {}): ResultSummary => ({
	id: 100,
	successful: true,
	score: 80,
	completionDate: '2025-01-01T12:00:00Z',
	...overrides,
});

const makeSubmission = (overrides: Partial<SubmissionSummary> = {}): SubmissionSummary => ({
	id: 200,
	submissionDate: '2025-01-01T11:00:00Z',
	buildFailed: false,
	...overrides,
});

describe('useExerciseDetailStore', () => {
	it('initializes with null exercise and loading state', () => {
		const { result } = renderHook(() => useExerciseDetailStore());

		expect(result.current.exerciseData).toBeNull();
		expect(result.current.hideDeveloperTools).toBe(false);
		expect(result.current.isLoading).toBe(true);
	});

	it('loadExerciseDetail sets loading true and sends postMessage with exerciseId', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		const mockApi = createMockVsCodeApi();

		act(() => {
			result.current.loadExerciseDetail(mockApi, 42);
		});

		expect(result.current.isLoading).toBe(true);
		expect(mockApi.postMessage).toHaveBeenCalledWith({
			type: 'command',
			command: 'reloadExerciseDetail',
			payload: { exerciseId: 42 },
		});
	});

	it('setExerciseData populates exercise and stops loading', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		const data = makeExerciseData();

		act(() => {
			result.current.setLoading(true);
		});

		act(() => {
			result.current.setExerciseData(data, false);
		});

		expect(result.current.exerciseData).toEqual(data);
		expect(result.current.hideDeveloperTools).toBe(false);
		expect(result.current.isLoading).toBe(false);
	});

	it('setExerciseData sets hideDeveloperTools flag correctly', () => {
		const { result } = renderHook(() => useExerciseDetailStore());

		act(() => {
			result.current.setExerciseData(makeExerciseData(), true);
		});

		expect(result.current.hideDeveloperTools).toBe(true);
	});

	it('upsertAthenaResult adds, then replaces by id, and leaves the build result alone', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		const build = makeResult({ id: 200, score: 90 });
		const participation = makeParticipation({ id: 10, submissions: [makeSubmission({ id: 300, results: [build] })] });
		act(() => {
			result.current.setExerciseData(
				makeExerciseData({ exercise: { id: 1, studentParticipations: [participation] } }),
				false,
			);
		});

		act(() => {
			result.current.upsertAthenaResult(makeResult({ id: 300, participationId: 10, assessmentType: 'AUTOMATIC_ATHENA', score: 40 }));
		});
		expect(result.current.exerciseData?.athenaResultsByParticipationId?.[10]).toHaveLength(1);

		act(() => {
			result.current.upsertAthenaResult(makeResult({ id: 300, participationId: 10, assessmentType: 'AUTOMATIC_ATHENA', score: 55 }));
		});
		const athena = result.current.exerciseData?.athenaResultsByParticipationId?.[10];
		expect(athena).toHaveLength(1);
		expect(athena?.[0].score).toBe(55);

		const submissionResults = result.current.exerciseData?.exercise?.studentParticipations?.[0]?.submissions?.[0]?.results;
		expect(submissionResults).toEqual([build]);
	});

	it('upsertAthenaResult keeps a final result over a later placeholder', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		act(() => {
			result.current.setExerciseData(makeExerciseData(), false);
			result.current.upsertAthenaResult(makeResult({ id: 300, participationId: 10, assessmentType: 'AUTOMATIC_ATHENA', successful: true, score: 55 }));
			result.current.upsertAthenaResult(makeResult({ id: 300, participationId: 10, assessmentType: 'AUTOMATIC_ATHENA', successful: undefined, score: undefined }));
		});
		expect(result.current.exerciseData?.athenaResultsByParticipationId?.[10]?.[0]).toMatchObject({ successful: true, score: 55 });
	});

	it('upsertAthenaResult ignores a result without participationId', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		act(() => {
			result.current.setExerciseData(makeExerciseData(), false);
		});
		act(() => {
			result.current.upsertAthenaResult(makeResult({ id: 5, assessmentType: 'AUTOMATIC_ATHENA' }));
		});
		expect(result.current.exerciseData?.athenaResultsByParticipationId).toBeUndefined();
	});

	describe('Athena results on a reload', () => {
		const athena = (overrides: Partial<ResultSummary>): ResultSummary =>
			makeResult({ participationId: 10, assessmentType: 'AUTOMATIC_ATHENA', ...overrides });
		const load = (exerciseId: number, results?: Record<number, ResultSummary[]>): void =>
			useExerciseDetailStore.getState().setExerciseData(
				makeExerciseData({ exercise: { id: exerciseId }, athenaResultsByParticipationId: results }),
				false,
			);
		const athenaOf = (participationId: number) =>
			useExerciseDetailStore.getState().exerciseData?.athenaResultsByParticipationId?.[participationId];

		it('a snapshot older than a live final result keeps the live result', () => {
			load(1, { 10: [athena({ id: 4, successful: true })] });
			useExerciseDetailStore.getState().upsertAthenaResult(athena({ id: 5, successful: true, score: 70 }));

			load(1, { 10: [athena({ id: 4, successful: true })] });

			expect(athenaOf(10)?.map((r) => r.id).sort()).toEqual([4, 5]);
			expect(athenaOf(10)?.find((r) => r.id === 5)?.score).toBe(70);
		});

		it('a snapshot with the placeholder of a live final result keeps the final one', () => {
			load(1, { 10: [] });
			useExerciseDetailStore.getState().upsertAthenaResult(athena({ id: 5, successful: true, score: 70 }));

			load(1, { 10: [athena({ id: 5, successful: undefined, score: undefined })] });

			expect(athenaOf(10)).toHaveLength(1);
			expect(athenaOf(10)?.[0]).toMatchObject({ id: 5, successful: true, score: 70 });
		});

		it('a snapshot newer than a live placeholder takes the final result from the snapshot', () => {
			load(1, { 10: [] });
			useExerciseDetailStore.getState().upsertAthenaResult(athena({ id: 5, successful: undefined, score: undefined }));

			load(1, { 10: [athena({ id: 5, successful: true, score: 80 })] });

			expect(athenaOf(10)).toHaveLength(1);
			expect(athenaOf(10)?.[0]).toMatchObject({ id: 5, successful: true, score: 80 });
		});

		it('keeps a live result of a participation the snapshot does not list', () => {
			load(1);
			useExerciseDetailStore.getState().upsertAthenaResult(athena({ id: 5, successful: true }));

			load(1, { 11: [athena({ id: 6, participationId: 11 })] });

			expect(athenaOf(10)?.map((r) => r.id)).toEqual([5]);
			expect(athenaOf(11)?.map((r) => r.id)).toEqual([6]);
		});

		it('keeps an Athena update that arrives before the first init', () => {
			const participation = makeParticipation({ id: 10 });
			useExerciseDetailStore.getState().upsertAthenaResult(athena({ id: 5, successful: true, score: 70 }));

			useExerciseDetailStore.getState().setExerciseData(
				makeExerciseData({ exercise: { id: 1, studentParticipations: [participation] }, athenaResultsByParticipationId: {} }),
				false,
			);

			expect(athenaOf(10)).toEqual([expect.objectContaining({ id: 5, successful: true, score: 70 })]);
			expect(useExerciseDetailStore.getState().pendingAthenaResults).toEqual([]);
		});

		it('an early placeholder does not replace the final result of the init snapshot', () => {
			useExerciseDetailStore.getState().upsertAthenaResult(athena({ id: 5, successful: undefined, score: undefined }));

			useExerciseDetailStore.getState().setExerciseData(
				makeExerciseData({
					exercise: { id: 1, studentParticipations: [makeParticipation({ id: 10 })] },
					athenaResultsByParticipationId: { 10: [athena({ id: 5, successful: true, score: 80 })] },
				}),
				false,
			);

			expect(athenaOf(10)).toEqual([expect.objectContaining({ id: 5, successful: true, score: 80 })]);
		});

		it('drops an early Athena update of a participation the loaded exercise does not have', () => {
			useExerciseDetailStore.getState().upsertAthenaResult(athena({ id: 5, participationId: 77, successful: true }));

			useExerciseDetailStore.getState().setExerciseData(
				makeExerciseData({ exercise: { id: 1, studentParticipations: [makeParticipation({ id: 10 })] } }),
				false,
			);

			expect(athenaOf(77)).toBeUndefined();
			expect(useExerciseDetailStore.getState().pendingAthenaResults).toEqual([]);
		});

		it('a different exercise replaces the Athena results', () => {
			load(1, { 10: [athena({ id: 5, successful: true })] });

			load(2, { 10: [athena({ id: 9, successful: true })] });

			expect(athenaOf(10)?.map((r) => r.id)).toEqual([9]);
		});
	});

	describe('AI feedback state', () => {
		function seedAiFeedback(): void {
			const store = useExerciseDetailStore.getState();
			store.setExerciseData(makeExerciseData(), false);
			store.setAiFeedbackRequest(10, { pending: true, baselineResultId: 3 });
			store.setAiFeedbackItems(5, [{ feedbackId: 1, title: 'T', detail: 'D', hasThread: true }]);
			store.markAiFeedbackLoadRequested(5);
			store.markAiFeedbackLoadFailed(5);
		}

		it('keeps request and items but empties the load guard when the same exercise loads again', () => {
			seedAiFeedback();
			useExerciseDetailStore.getState().setExerciseData(makeExerciseData(), false);
			const state = useExerciseDetailStore.getState();
			expect(state.aiFeedbackRequest[10]).toEqual({ pending: true, baselineResultId: 3 });
			expect(state.aiFeedbackItems[5]).toHaveLength(1);
			expect(state.aiFeedbackLoadRequested).toEqual({});
			expect(state.aiFeedbackLoadFailed).toEqual({});
		});

		it('resets request, items and load guard when a different exercise loads', () => {
			seedAiFeedback();
			useExerciseDetailStore.getState().setExerciseData(makeExerciseData({ exercise: { id: 2 } }), false);
			const state = useExerciseDetailStore.getState();
			expect(state.aiFeedbackRequest).toEqual({});
			expect(state.aiFeedbackItems).toEqual({});
			expect(state.aiFeedbackLoadRequested).toEqual({});
			expect(state.aiFeedbackLoadFailed).toEqual({});
		});

		it('retryAiFeedbackLoad clears the load guard and the failure of that result only', () => {
			seedAiFeedback();
			const store = useExerciseDetailStore.getState();
			store.markAiFeedbackLoadRequested(6);
			store.markAiFeedbackLoadFailed(6);
			store.retryAiFeedbackLoad(5);
			const state = useExerciseDetailStore.getState();
			expect(state.aiFeedbackLoadRequested).toEqual({ 6: true });
			expect(state.aiFeedbackLoadFailed).toEqual({ 6: true });
		});

		it('setAiFeedbackItems clears the load failure of that result only', () => {
			seedAiFeedback();
			useExerciseDetailStore.getState().markAiFeedbackLoadFailed(6);
			useExerciseDetailStore.getState().setAiFeedbackItems(5, []);
			expect(useExerciseDetailStore.getState().aiFeedbackLoadFailed).toEqual({ 6: true });
		});

		it('markAiFeedbackLoadFailed ignores a result whose items are loaded', () => {
			const store = useExerciseDetailStore.getState();
			store.setAiFeedbackItems(5, []);
			store.markAiFeedbackLoadFailed(5);
			expect(useExerciseDetailStore.getState().aiFeedbackLoadFailed).toEqual({});
		});

		it('clearAiFeedbackItems empties items and load guard and keeps the request state', () => {
			seedAiFeedback();
			useExerciseDetailStore.getState().clearAiFeedbackItems();
			const state = useExerciseDetailStore.getState();
			expect(state.aiFeedbackItems).toEqual({});
			expect(state.aiFeedbackLoadRequested).toEqual({});
			expect(state.aiFeedbackLoadFailed).toEqual({});
			expect(state.aiFeedbackRequest[10]).toEqual({ pending: true, baselineResultId: 3 });
		});
	});

	it('updateBuildStatus is a no-op when no exerciseData', () => {
		const { result } = renderHook(() => useExerciseDetailStore());

		act(() => {
			result.current.updateBuildStatus(makeResult());
		});

		expect(result.current.exerciseData).toBeNull();
	});

	it('updateBuildStatus adds result to latest submission on matching participation', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		// Results live on submission.results in Artemis
		const placeholderResult = makeResult({ id: 200, score: 0 });
		const submission = makeSubmission({ id: 300, results: [placeholderResult] });
		const participation = makeParticipation({ id: 10, submissions: [submission] });
		const exerciseData = makeExerciseData({
			exercise: { id: 1, studentParticipations: [participation] },
		});

		act(() => {
			result.current.setExerciseData(exerciseData, false);
		});

		const updatedResult = makeResult({ id: 200, score: 95 });

		act(() => {
			result.current.updateBuildStatus(updatedResult);
		});

		const latestSubmission = result.current.exerciseData?.exercise?.studentParticipations?.[0]?.submissions?.[0];
		// Result id 200 was replaced (upsert by id), not duplicated
		expect(latestSubmission?.results).toHaveLength(1);
		expect(latestSubmission?.results?.[0].score).toBe(95);
	});

	it('updateBuildStatus replaces existing result with same id', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		const existingResult = makeResult({ id: 100, score: 50 });
		const submission = makeSubmission({ id: 300, results: [existingResult] });
		const participation = makeParticipation({ id: 10, submissions: [submission] });
		const exerciseData = makeExerciseData({
			exercise: { id: 1, studentParticipations: [participation] },
		});

		act(() => {
			result.current.setExerciseData(exerciseData, false);
		});

		const updatedResult = makeResult({ id: 100, score: 90 });

		act(() => {
			result.current.updateBuildStatus(updatedResult);
		});

		const latestSubmission = result.current.exerciseData?.exercise?.studentParticipations?.[0]?.submissions?.[0];
		expect(latestSubmission?.results).toHaveLength(1);
		expect(latestSubmission?.results?.[0].score).toBe(90);
	});

	it('updateSubmission is a no-op when no exerciseData', () => {
		const { result } = renderHook(() => useExerciseDetailStore());

		act(() => {
			result.current.updateSubmission(makeSubmission());
		});

		expect(result.current.exerciseData).toBeNull();
	});

	it('updateSubmission adds new submission to matching participation', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		const existingSubmission = makeSubmission({ id: 200 });
		const participation = makeParticipation({ id: 10, submissions: [existingSubmission] });
		const exerciseData = makeExerciseData({
			exercise: { id: 1, studentParticipations: [participation] },
		});

		act(() => {
			result.current.setExerciseData(exerciseData, false);
		});

		// Create a submission that references the participation by participationId
		const newSubmission = makeSubmission({ id: 201, submissionDate: '2025-01-02T12:00:00Z', participationId: 10 });

		act(() => {
			result.current.updateSubmission(newSubmission);
		});

		const updatedParticipation = result.current.exerciseData?.exercise?.studentParticipations?.[0];
		expect(updatedParticipation?.submissions).toHaveLength(2);
	});

	it('updateSubmissionProcessing is a no-op when no exerciseData', () => {
		const { result } = renderHook(() => useExerciseDetailStore());

		act(() => {
			result.current.updateSubmissionProcessing({ state: 'BUILDING', participationId: 999 });
		});

		expect(result.current.exerciseData).toBeNull();
	});

	it('updateSubmissionProcessing stores pending submission reference', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		const participation = makeParticipation({ id: 555 });
		const exerciseData = makeExerciseData({
			exercise: { id: 1, studentParticipations: [participation] },
		});

		act(() => {
			result.current.setExerciseData(exerciseData, false);
		});

		act(() => {
			result.current.updateSubmissionProcessing({ state: 'BUILDING', participationId: 555 });
		});

		// The entry is keyed by participation.id.
		expect(result.current.exerciseData).not.toBeNull();
		expect(result.current.pendingSubmissionsByParticipationId[555]?.participationId).toBe(555);
	});

	it('updateSubmissionProcessing ignores events for unknown participations', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		const participation = makeParticipation({ id: 10 });
		const exerciseData = makeExerciseData({
			exercise: { id: 1, studentParticipations: [participation] },
		});

		act(() => {
			result.current.setExerciseData(exerciseData, false);
		});

		act(() => {
			result.current.updateSubmissionProcessing({ state: 'BUILDING', participationId: 999 });
		});

		// Unknown participation must not insert into the map.
		expect(result.current.pendingSubmissionsByParticipationId).toEqual({});
	});

	it('updateBuildStatus with unknown participationId does not mutate state', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		const participation = makeParticipation({ id: 10, submissions: [makeSubmission({ id: 300 })] });
		const exerciseData = makeExerciseData({
			exercise: { id: 1, studentParticipations: [participation] },
		});

		act(() => {
			result.current.setExerciseData(exerciseData, false);
		});

		const resultPayload = makeResult({ id: 999, participationId: 999 });

		act(() => {
			result.current.updateBuildStatus(resultPayload);
		});

		const p = result.current.exerciseData?.exercise?.studentParticipations?.[0];
		expect(p?.id).toBe(10);
		expect(p?.submissions).toHaveLength(1);
		expect(p?.submissions?.[0]?.results).toBeUndefined();
		expect(result.current.pendingSubmissionsByParticipationId).toEqual({});
	});

	it('updateSubmission with unknown participationId does not mutate state', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		const existingSubmission = makeSubmission({ id: 200 });
		const participation = makeParticipation({ id: 10, submissions: [existingSubmission] });
		const exerciseData = makeExerciseData({
			exercise: { id: 1, studentParticipations: [participation] },
		});

		act(() => {
			result.current.setExerciseData(exerciseData, false);
		});

		const newSubmission = makeSubmission({ id: 201, participationId: 999 });

		act(() => {
			result.current.updateSubmission(newSubmission);
		});

		const p = result.current.exerciseData?.exercise?.studentParticipations?.[0];
		expect(p?.submissions).toHaveLength(1);
		expect(p?.submissions?.[0]?.id).toBe(200);
	});

	it('setExerciseData hydrates pendingSubmissionsByParticipationId from the response', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		const data = makeExerciseData({
			exercise: {
				id: 1,
				studentParticipations: [
					{ id: 100, testRun: false },
					{ id: 200, testRun: true },
				],
			},
			pendingSubmissionsByParticipationId: {
				100: { participationId: 100 },
				200: { participationId: 200 },
			},
		});

		act(() => {
			result.current.setExerciseData(data, false);
		});

		expect(result.current.pendingSubmissionsByParticipationId[100]?.participationId).toBe(100);
		expect(result.current.pendingSubmissionsByParticipationId[200]?.participationId).toBe(200);
	});

	it('setExerciseData resets stale pending entries when the new response carries no map', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		// Seed a stale map from a previous load.
		act(() => {
			result.current.setExerciseData(makeExerciseData({
				exercise: { id: 1, studentParticipations: [{ id: 100 }] },
				pendingSubmissionsByParticipationId: { 100: { participationId: 100 } },
			}), false);
		});
		expect(result.current.pendingSubmissionsByParticipationId[100]).toBeTruthy();

		// New exercise loaded; server did not include the map → must clear.
		act(() => {
			result.current.setExerciseData(makeExerciseData({
				exercise: { id: 2, studentParticipations: [] },
			}), false);
		});

		expect(result.current.pendingSubmissionsByParticipationId).toEqual({});
	});

	it('updateSubmissionProcessing preserves existing entries for other participations', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		act(() => {
			result.current.setExerciseData(makeExerciseData({
				exercise: {
					id: 1,
					studentParticipations: [{ id: 100 }, { id: 200 }],
				},
				pendingSubmissionsByParticipationId: { 100: { participationId: 100 } },
			}), false);
		});

		act(() => {
			result.current.updateSubmissionProcessing({
				state: 'BUILDING',
				participationId: 200,
				buildTimingInfo: { buildStartDate: '2026-05-21T10:00:00Z' },
			});
		});

		// Both entries must coexist; a single shared slot would drop one.
		expect(result.current.pendingSubmissionsByParticipationId[100]).toBeTruthy();
		expect(result.current.pendingSubmissionsByParticipationId[200]?.state).toBe('BUILDING');
		expect(result.current.pendingSubmissionsByParticipationId[200]?.buildTimingInfo?.buildStartDate)
			.toBe('2026-05-21T10:00:00Z');
	});

	it('updateBuildStatus removes only the matching participation\'s pending entry', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		act(() => {
			result.current.setExerciseData(makeExerciseData({
				exercise: {
					id: 1,
					studentParticipations: [
						makeParticipation({ id: 100, submissions: [makeSubmission({ id: 1 })] }),
						makeParticipation({ id: 200, submissions: [makeSubmission({ id: 2 })] }),
					],
				},
				pendingSubmissionsByParticipationId: {
					100: { participationId: 100 },
					200: { participationId: 200 },
				},
			}), false);
		});

		act(() => {
			result.current.updateBuildStatus(makeResult({ id: 50, participationId: 100 }));
		});

		// Participation 100 build finished → its pending entry is cleared.
		expect(result.current.pendingSubmissionsByParticipationId[100]).toBeUndefined();
		// Participation 200 is untouched.
		expect(result.current.pendingSubmissionsByParticipationId[200]).toBeTruthy();
	});

	it('updateBuildStatus without payload.participationId clears via findParticipationForResult', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		// Seed a submission with a result id we can match later, plus a
		// pending entry on the same participation.
		act(() => {
			result.current.setExerciseData(makeExerciseData({
				exercise: {
					id: 1,
					studentParticipations: [
						makeParticipation({
							id: 100,
							submissions: [{ id: 1, results: [{ id: 777 }] }],
						}),
					],
				},
				pendingSubmissionsByParticipationId: {
					100: { participationId: 100 },
				},
			}), false);
		});

		// With no participationId in the payload, the store walks the
		// submission/result tree to find the owning participation.
		act(() => {
			result.current.updateBuildStatus(makeResult({ id: 777 }));
		});

		expect(result.current.pendingSubmissionsByParticipationId[100]).toBeUndefined();
	});

	it('clearPendingSubmission clears every entry, not just one', () => {
		const { result } = renderHook(() => useExerciseDetailStore());
		act(() => {
			result.current.setExerciseData(makeExerciseData({
				exercise: { id: 1, studentParticipations: [{ id: 100 }, { id: 200 }] },
				pendingSubmissionsByParticipationId: {
					100: { participationId: 100 },
					200: { participationId: 200 },
				},
			}), false);
		});

		act(() => {
			result.current.clearPendingSubmission();
		});

		expect(result.current.pendingSubmissionsByParticipationId).toEqual({});
	});

	it('setExerciseData clears a stale dirtyPagesStatus', () => {
		const { result } = renderHook(() => useExerciseDetailStore());

		act(() => {
			result.current.setExerciseData(makeExerciseData(), false);
		});

		act(() => {
			result.current.setDirtyPagesStatus({ hasDirtyPages: true, dirtyFileCount: 3, autoSaveEnabled: false });
		});

		expect(result.current.dirtyPagesStatus?.hasDirtyPages).toBe(true);

		act(() => {
			result.current.setExerciseData(makeExerciseData({ exercise: { id: 2, title: 'New Exercise', studentParticipations: [] } }), false);
		});

		expect(result.current.dirtyPagesStatus).toBeNull();
	});

	it('state is fully reset in beforeEach — exercise data does not bleed between tests', () => {
		const { result } = renderHook(() => useExerciseDetailStore());

		expect(result.current.exerciseData).toBeNull();
	});

	it('setError sets error and stops loading', () => {
		const { result } = renderHook(() => useExerciseDetailStore());

		act(() => {
			result.current.setError('Failed to load exercise');
		});

		expect(result.current.error).toBe('Failed to load exercise');
		expect(result.current.isLoading).toBe(false);
	});

	it('setError clears error with null', () => {
		const { result } = renderHook(() => useExerciseDetailStore());

		act(() => {
			result.current.setError('Some error');
		});
		act(() => {
			result.current.setError(null);
		});

		expect(result.current.error).toBeNull();
	});

	it('setExerciseData clears previous error', () => {
		const { result } = renderHook(() => useExerciseDetailStore());

		act(() => {
			result.current.setError('Previous error');
		});
		act(() => {
			result.current.setExerciseData(makeExerciseData(), false);
		});

		expect(result.current.error).toBeNull();
		expect(result.current.isLoading).toBe(false);
	});

	describe('repository status across an init that omits it', () => {
		const practice = { isConnected: true, hasChanges: false, hasUnpushedCommits: false, isPracticeRepo: true, hasLocalClone: false };

		it('keeps a known status when the init says nothing about the workspace', () => {
			// The host omits it when a newer probe has already spoken. Reading the absence as
			// "graded" would undo that newer answer, and the participation guard would then hide the
			// practice render the host had already produced.
			const { result } = renderHook(() => useExerciseDetailStore());
			const data = makeExerciseData();
			act(() => { result.current.setExerciseData(data, false, practice); });

			act(() => { result.current.setExerciseData(data, false); });

			expect(result.current.repoStatus).toEqual(practice);
		});

		it('keeps it when the store has no exercise yet, which is the recreated-view order', () => {
			// Queued messages flush before the first init, so an UpdateRepoStatus can land while the
			// store is still empty. The message carries no exercise id; what makes keeping it safe is
			// the host refusing to send one at all once its exercise is no longer active.
			const { result } = renderHook(() => useExerciseDetailStore());
			act(() => { result.current.setRepoStatus(practice); });

			act(() => { result.current.setExerciseData(makeExerciseData(), false); });

			expect(result.current.repoStatus).toEqual(practice);
		});

		// Characterisation: the old `repoStatus ?? null` cleared this too. It is here so the new
		// preservation rule cannot quietly widen into carrying a status across exercises.
		it('drops it when the init is for a different exercise', () => {
			// Carrying it over would describe the previous exercise's repository.
			const { result } = renderHook(() => useExerciseDetailStore());
			act(() => { result.current.setExerciseData(makeExerciseData(), false, practice); });

			act(() => {
				result.current.setExerciseData(makeExerciseData({ exercise: { id: 2 } } as Partial<ExerciseDetailsResponse>), false);
			});

			expect(result.current.repoStatus).toBeNull();
		});
	});
});
