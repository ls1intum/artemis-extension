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
    /**
     * Result ids whose items were asked for. Emptied with `aiFeedbackItems` and on every exercise load,
     * because the host answers a failed load with nothing and a reload is the student's retry.
     */
    aiFeedbackLoadRequested: Record<number, true>;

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
    clearAiFeedbackItems: () => void;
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
                    exerciseData: data,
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
                if (!state.exerciseData || participationId === undefined) {
                    return;
                }
                const byParticipation = state.exerciseData.athenaResultsByParticipationId ?? {};
                const current = byParticipation[participationId] ?? [];
                const index = current.findIndex((r) => r.id === result.id);
                const next = index >= 0
                    ? current.map((r, i) => (i === index ? result : r))
                    : [...current, result];
                set({
                    exerciseData: {
                        ...state.exerciseData,
                        athenaResultsByParticipationId: { ...byParticipation, [participationId]: next },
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
                set((state) => ({
                    aiFeedbackItems: { ...state.aiFeedbackItems, [resultId]: items },
                }), false, 'setAiFeedbackItems');
            },

            markAiFeedbackLoadRequested: (resultId) => {
                set((state) => ({
                    aiFeedbackLoadRequested: { ...state.aiFeedbackLoadRequested, [resultId]: true },
                }), false, 'markAiFeedbackLoadRequested');
            },

            clearAiFeedbackItems: () => {
                set({ aiFeedbackItems: {}, aiFeedbackLoadRequested: {} }, false, 'clearAiFeedbackItems');
            },
        }),
        {
            name: 'ExerciseDetailStore',
            enabled: process.env.NODE_ENV === 'development',
        }
    )
);
