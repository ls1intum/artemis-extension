import { create } from 'zustand';
import { devtools } from 'zustand/middleware';

import { type AiFeedbackItem, postCommand, type ProactiveCardReason, type ProactiveCardState, type ProactiveLevel, type VsCodeApi } from '@shared/messageContracts';
import type {
    ExerciseDetailsResponse,
    ParticipationSummary,
    PendingSubmissionStatus,
    ResultSummary,
    SubmissionSummary,
} from '@shared/types/apiResponses';
import { withAthenaResult } from '@shared/utils/aiFeedback';

interface RepoStatus {
    isConnected: boolean;
    hasChanges: boolean;
    hasUnpushedCommits: boolean;
    isPracticeRepo: boolean;
    hasLocalClone: boolean;
}

/** AskIris proactive control + its availability card, tagged with the exercise it belongs to. */
type ProactiveControlState = {
    exerciseId: number;
    level: ProactiveLevel;
    cardState: ProactiveCardState;
    reason?: ProactiveCardReason;
    proactiveControlAvailable: boolean;
};

interface DirtyPagesStatus {
    hasDirtyPages: boolean;
    dirtyFileCount: number;
    autoSaveEnabled: boolean;
}

export interface AiFeedbackRequestState {
    pending: boolean;
    /** Id of the newest Athena result when the request was sent; a higher id is this request's answer. */
    baselineResultId: number;
    /** Epoch ms of the click; a pending request without an answer ends 5 minutes later. */
    requestedAt?: number;
    error?: string;
    settingsPath?: string;
    unavailable?: boolean;
}

// Alias for webview callers importing this name. Canonical source of truth:
// @shared/types/apiResponses.
export type PendingSubmissionInfo = PendingSubmissionStatus;

interface ExerciseDetailState {
    exerciseData: ExerciseDetailsResponse | null;
    hideDeveloperTools: boolean;
    isLoading: boolean;
    error: string | null;

    /**
     * Pending build statuses keyed by `participation.id`. The view picks the
     * entry that matches the participation it has selected (graded vs.
     * practice).
     */
    pendingSubmissionsByParticipationId: Record<number, PendingSubmissionStatus>;

    repoStatus: RepoStatus | null;
    dirtyPagesStatus: DirtyPagesStatus | null;
    /** AskIris proactive Off/Less/More control + availability card, tagged with its exercise so a late update can't paint the wrong card. */
    proactiveControl: ProactiveControlState | null;
    /** Keyed by participation id. */
    aiFeedbackRequest: Record<number, AiFeedbackRequestState>;
    /** Keyed by result id. */
    aiFeedbackItems: Record<number, AiFeedbackItem[]>;
    /** Result ids whose items were asked for. Emptied with `aiFeedbackItems` and on every exercise load, so a reload asks again. */
    aiFeedbackLoadRequested: Record<number, true>;
    /** Result ids whose item load failed. Emptied with `aiFeedbackLoadRequested`. */
    aiFeedbackLoadFailed: Record<number, true>;
    /**
     * Holds Athena updates received while `exerciseData` is null; `setExerciseData` drains it. A
     * panel builds its init after an awaited workspace detection, so a result can come first.
     */
    pendingAthenaResults: ResultSummary[];

    setExerciseData: (data: ExerciseDetailsResponse, hideDeveloperTools: boolean, repoStatus?: RepoStatus) => void;
    setError: (error: string | null) => void;
    setLoading: (loading: boolean) => void;
    loadExerciseDetail: (vscodeApi: VsCodeApi, exerciseId: number) => void;
    updateBuildStatus: (payload: ResultSummary) => void;
    upsertAthenaResult: (result: ResultSummary) => void;
    updateSubmission: (payload: SubmissionSummary) => void;
    updateSubmissionProcessing: (payload: PendingSubmissionStatus) => void;
    setRepoStatus: (status: RepoStatus) => void;
    setDirtyPagesStatus: (status: DirtyPagesStatus) => void;
    setProactiveControl: (control: ProactiveControlState | null) => void;
    /** Clear all pending entries (e.g. on result arrival without per-participation context). */
    clearPendingSubmission: () => void;
    setAiFeedbackRequest: (participationId: number, value: AiFeedbackRequestState) => void;
    setAiFeedbackItems: (resultId: number, items: AiFeedbackItem[]) => void;
    markAiFeedbackLoadRequested: (resultId: number) => void;
    markAiFeedbackLoadFailed: (resultId: number) => void;
    retryAiFeedbackLoad: (resultId: number) => void;
    clearAiFeedbackItems: () => void;
}

/**
 * A snapshot fetched before a websocket Athena result arrived lacks that result, or holds only its
 * placeholder. Per participation the results are the union by id, and for an id in both the final
 * result (with `successful` set) wins over a placeholder; otherwise the snapshot's entry wins.
 */
function withLiveAthenaResults(data: ExerciseDetailsResponse, live: Record<number, ResultSummary[]> | undefined): ExerciseDetailsResponse {
    if (!live || Object.keys(live).length === 0) { return data; }
    const merged: Record<number, ResultSummary[]> = { ...data.athenaResultsByParticipationId };
    for (const [key, current] of Object.entries(live)) {
        const participationId = Number(key);
        const snapshot = merged[participationId] ?? [];
        const currentById = new Map(current.map((r) => [r.id, r]));
        const fromSnapshot = snapshot.map((r) => {
            const mine = currentById.get(r.id);
            return mine && mine.successful !== undefined && r.successful === undefined ? mine : r;
        });
        const snapshotIds = new Set(snapshot.map((r) => r.id));
        merged[participationId] = [...fromSnapshot, ...current.filter((r) => r.id !== undefined && !snapshotIds.has(r.id))];
    }
    return { ...data, athenaResultsByParticipationId: merged };
}

/** Groups early Athena updates by participation, keeping only participations of `data`. */
function pendingByParticipation(pending: readonly ResultSummary[], data: ExerciseDetailsResponse): Record<number, ResultSummary[]> {
    const participationIds = new Set((data.exercise?.studentParticipations ?? []).map((p) => p.id));
    const grouped: Record<number, ResultSummary[]> = {};
    for (const result of pending) {
        const participationId = result.participationId;
        if (participationId === undefined || !participationIds.has(participationId)) { continue; }
        grouped[participationId] = withAthenaResult(grouped[participationId] ?? [], result);
    }
    return grouped;
}

function findParticipationForResult(
    exerciseData: ExerciseDetailsResponse,
    result: ResultSummary
): ParticipationSummary | null {
    if (!exerciseData?.exercise?.studentParticipations) {
        return null;
    }

    for (const participation of exerciseData.exercise.studentParticipations) {
        // Results live on submission.results in Artemis
        for (const submission of participation.submissions ?? []) {
            if (submission.results?.some((r) => r.id === result.id)) {
                return participation;
            }
        }
    }

    return null;
}

export const useExerciseDetailStore = create<ExerciseDetailState>()(
    devtools(
        (set, get) => ({
            exerciseData: null,
            hideDeveloperTools: false,
            isLoading: true,
            error: null,
            pendingSubmissionsByParticipationId: {},
            repoStatus: null,
            dirtyPagesStatus: null,
            proactiveControl: null,
            aiFeedbackRequest: {},
            aiFeedbackItems: {},
            aiFeedbackLoadRequested: {},
            aiFeedbackLoadFailed: {},
            pendingAthenaResults: [],

            setExerciseData: (data, hideDeveloperTools, repoStatus) => {
                // An init that carries no status is saying nothing about the workspace, not saying
                // "graded". The host omits it when a newer probe has already spoken, and that newer
                // answer may have arrived here first: queued messages flush before the first init,
                // so on a recreated view an UpdateRepoStatus can land while the store is still empty.
                // Cleared only when we positively know the exercise changed; the message carries no
                // exercise id of its own, and what makes keeping it safe is the host-side gate that
                // stops a probe from reporting at all once its exercise is no longer active.
                const previous = get();
                const sameExercise = previous.exerciseData?.exercise?.id === undefined
                    || previous.exerciseData.exercise.id === data.exercise?.id;
                set({
                    exerciseData: withLiveAthenaResults(data, previous.exerciseData
                        ? (sameExercise ? previous.exerciseData.athenaResultsByParticipationId : undefined)
                        : pendingByParticipation(previous.pendingAthenaResults, data)),
                    pendingAthenaResults: [],
                    hideDeveloperTools,
                    isLoading: false,
                    error: null,
                    // Reset the proactive control on every exercise load so the next exercise never shows the
                    // previous one's badge while its fresh state is re-requested.
                    proactiveControl: null,
                    // Always reset to the freshly-loaded map (or `{}` if the
                    // server didn't supply one). Keeping stale entries across
                    // a reload would let an already-finished build keep
                    // displaying "in progress" on the next exercise open.
                    pendingSubmissionsByParticipationId:
                        data.pendingSubmissionsByParticipationId ?? {},
                    repoStatus: repoStatus ?? (sameExercise ? previous.repoStatus : null),
                    dirtyPagesStatus: null,
                    aiFeedbackLoadRequested: {},
                    aiFeedbackLoadFailed: {},
                    ...(sameExercise ? {} : { aiFeedbackRequest: {}, aiFeedbackItems: {} }),
                }, false, 'setExerciseData');
            },

            setError: (error) => {
                set({ error, isLoading: false }, false, 'setError');
            },

            setLoading: (loading) => {
                set({ isLoading: loading }, false, 'setLoading');
            },

            loadExerciseDetail: (vscodeApi, exerciseId) => {
                set({ isLoading: true }, false, 'loadExerciseDetail');
                postCommand(vscodeApi, 'reloadExerciseDetail', { exerciseId });
            },

            updateBuildStatus: (payload) => {
                const state = get();
                if (!state.exerciseData) {
                    return;
                }

                const updatedData = structuredClone(state.exerciseData);

                let participation: ParticipationSummary | null = null;
                if (payload.participationId && updatedData.exercise?.studentParticipations) {
                    participation = updatedData.exercise.studentParticipations.find(
                        p => p.id === payload.participationId
                    ) ?? null;
                }
                if (!participation) {
                    participation = findParticipationForResult(updatedData, payload);
                }
                if (!participation) {
                    return;
                }

                // Results live on submission.results in Artemis.
                const submissions = participation.submissions ?? [];
                const latestSubmission = [...submissions]
                    .sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];

                if (latestSubmission) {
                    if (payload.buildFailed !== undefined) {
                        latestSubmission.buildFailed = payload.buildFailed;
                    }
                    if (!latestSubmission.results) {
                        latestSubmission.results = [];
                    }
                    if (payload.id !== null && payload.id !== undefined) {
                        const existingIndex = latestSubmission.results.findIndex((r) => r.id === payload.id);
                        if (existingIndex >= 0) {
                            latestSubmission.results[existingIndex] = payload;
                        } else {
                            latestSubmission.results.push(payload);
                        }
                    } else {
                        latestSubmission.results.push(payload);
                    }
                }

                // Clear the pending entry keyed on `participation.id` (the
                // resolved owner) rather than `payload.participationId`, so a
                // mismatched payload cannot delete an unrelated key. Other
                // participations' pending builds are unaffected.
                const clearedParticipationId = participation.id;
                const nextPending = { ...state.pendingSubmissionsByParticipationId };
                if (clearedParticipationId !== undefined) {
                    delete nextPending[clearedParticipationId];
                }

                set({
                    exerciseData: updatedData,
                    pendingSubmissionsByParticipationId: nextPending,
                }, false, 'updateBuildStatus');
            },

            upsertAthenaResult: (result) => {
                const state = get();
                const participationId = result.participationId;
                if (participationId === undefined) {
                    return;
                }
                if (!state.exerciseData) {
                    set({ pendingAthenaResults: withAthenaResult(state.pendingAthenaResults, result) }, false, 'upsertAthenaResult');
                    return;
                }
                const byParticipation = state.exerciseData.athenaResultsByParticipationId ?? {};
                set({
                    exerciseData: {
                        ...state.exerciseData,
                        athenaResultsByParticipationId: {
                            ...byParticipation,
                            [participationId]: withAthenaResult(byParticipation[participationId] ?? [], result),
                        },
                    },
                }, false, 'upsertAthenaResult');
            },

            updateSubmission: (payload) => {
                const state = get();
                if (!state.exerciseData) {
                    return;
                }

                const updatedData = structuredClone(state.exerciseData);

                let participation: ParticipationSummary | undefined;
                if (payload.participationId && updatedData.exercise?.studentParticipations) {
                    participation = updatedData.exercise.studentParticipations.find(
                        (p: ParticipationSummary) => p.id === payload.participationId
                    );
                }
                if (!participation) {
                    return;
                }

                if (!participation.submissions) {
                    participation.submissions = [];
                }

                const existingIndex = participation.submissions.findIndex((s: SubmissionSummary) => s.id === payload.id);
                if (existingIndex >= 0) {
                    participation.submissions[existingIndex] = payload;
                } else {
                    participation.submissions.push(payload);
                }

                set({ exerciseData: updatedData }, false, 'updateSubmission');
            },

            updateSubmissionProcessing: (payload) => {
                const state = get();
                if (!state.exerciseData) {
                    return;
                }

                // Guard: only accept events for participations belonging to this exercise
                const match = state.exerciseData.exercise?.studentParticipations?.find(
                    (p) => p.id === payload.participationId
                );
                if (!match) {
                    return;
                }

                set({
                    pendingSubmissionsByParticipationId: {
                        ...state.pendingSubmissionsByParticipationId,
                        [payload.participationId]: payload,
                    },
                }, false, 'updateSubmissionProcessing');
            },

            setRepoStatus: (status) => {
                set({ repoStatus: status }, false, 'setRepoStatus');
            },

            setDirtyPagesStatus: (status) => {
                set({ dirtyPagesStatus: status }, false, 'setDirtyPagesStatus');
            },

            setProactiveControl: (control) => {
                set({ proactiveControl: control }, false, 'setProactiveControl');
            },

            clearPendingSubmission: () => {
                set({ pendingSubmissionsByParticipationId: {} }, false, 'clearPendingSubmission');
            },

            setAiFeedbackRequest: (participationId, value) => {
                set((state) => ({
                    aiFeedbackRequest: { ...state.aiFeedbackRequest, [participationId]: value },
                }), false, 'setAiFeedbackRequest');
            },

            setAiFeedbackItems: (resultId, items) => {
                set((state) => {
                    const { [resultId]: _failed, ...aiFeedbackLoadFailed } = state.aiFeedbackLoadFailed;
                    return { aiFeedbackItems: { ...state.aiFeedbackItems, [resultId]: items }, aiFeedbackLoadFailed };
                }, false, 'setAiFeedbackItems');
            },

            markAiFeedbackLoadRequested: (resultId) => {
                set((state) => ({
                    aiFeedbackLoadRequested: { ...state.aiFeedbackLoadRequested, [resultId]: true },
                }), false, 'markAiFeedbackLoadRequested');
            },

            // A queued second load can fail after the first one delivered the items; those items stand.
            markAiFeedbackLoadFailed: (resultId) => {
                set((state) => (state.aiFeedbackItems[resultId] !== undefined ? {} : {
                    aiFeedbackLoadFailed: { ...state.aiFeedbackLoadFailed, [resultId]: true },
                }), false, 'markAiFeedbackLoadFailed');
            },

            retryAiFeedbackLoad: (resultId) => {
                set((state) => {
                    const { [resultId]: _requested, ...aiFeedbackLoadRequested } = state.aiFeedbackLoadRequested;
                    const { [resultId]: _failed, ...aiFeedbackLoadFailed } = state.aiFeedbackLoadFailed;
                    return { aiFeedbackLoadRequested, aiFeedbackLoadFailed };
                }, false, 'retryAiFeedbackLoad');
            },

            clearAiFeedbackItems: () => {
                set({ aiFeedbackItems: {}, aiFeedbackLoadRequested: {}, aiFeedbackLoadFailed: {} }, false, 'clearAiFeedbackItems');
            },
        }),
        {
            name: 'ExerciseDetailStore',
            enabled: process.env.NODE_ENV === 'development',
        }
    )
);
