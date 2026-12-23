/**
 * Extension -> Webview message contracts.
 */

import type { IrisCitationMeta } from '@shared/irisCitations';
import type {
    ExerciseDetailsResponse,
    IrisActivityDTO,
    IrisRunState,
    ResultSummary,
    SubmissionSummary,
} from '@shared/types/apiResponses';
import type { SubmissionSetupSnapshot } from '@shared/types/submissionSetup';
import type { AiFeedbackSeverity } from '@shared/utils/aiFeedback';

import type { AttemptId } from './domainTypes';
import type { ArchivedCourse, CourseDetailData, RecentCourseNode } from './domainTypes';
import type { ProactiveLevel } from './proactiveLevel';
import type { EpisodeHistoryEntry, LiveTick, SlotDebugSnapshot, StruggleDebugSnapshot } from './struggleDebug';


// ---------------------------------------------------------------------------
// AskIris proactive-availability card state 
// ---------------------------------------------------------------------------

/**
 * Which proactive-availability state the AskIris card renders.
 * The clean (no-engine) build sends a chat-availability card too (`proactiveControlAvailable: false`,
 * no level control) — it is never the "no card sent" case (see `proactiveControlCommands._push`).
 */
export type ProactiveCardState = 'available' | 'off-course' | 'unavailable' | 'degraded';
/** Why a non-"available" card is in that state (drives the notice / note copy). */
export type ProactiveCardReason = 'noai' | 'iris-off' | 'course-off' | 'limited' | 'consent-missing';


/**
 * Display-facing projection of the websocket connection state. Both the chat
 * webview and the status bar render off this. The webview store also has an
 * additional 'unknown' state for its first render, before any extension push
 * has arrived; the extension itself never emits 'unknown'.
 */
export type WebSocketDisplayStatus =
    | 'connecting'
    | 'connected'
    | 'reconnecting'
    | 'disconnected';

/**
 * A button of an Iris solution offer, as Artemis names it (`IrisSolutionChoice`). The first two
 * answer an offer of the complete solution, the last two the follow-up offer to summarize it.
 */
export type SolutionChoice = 'TRY_MYSELF' | 'SHOW_SOLUTION' | 'SUMMARIZE' | 'SKIP_SUMMARY';

/**
 * The `solution-offer` part of an Iris answer, projected for the chat. Artemis writes it only on
 * answers of Iris and stores the student's response inside it, like the answer of a quiz.
 */
export interface SolutionOfferView {
    /** The buttons in order; the first is the suggested one. */
    choices: SolutionChoice[];
    /** Set once the offer was answered or closed, whether by a click, a typed reply or a switch. */
    answered: boolean;
    /** The outcome Artemis recorded, when there is one (`TRY_MYSELF`, ..., `UNRELATED`, `CLOSED`). */
    outcome?: string;
}

/** All Extension->Webview message types (const object for string-literal compatibility) */
export const ExtensionMsg = {
    // View initialization
    DashboardInit: 'dashboardInit',
    CourseListInit: 'courseListInit',
    CourseDetailInit: 'courseDetailInit',
    ExerciseDetailInit: 'exerciseDetailInit',
    StruggleDetectionInit: 'struggleDetectionInit',
    StruggleLiveBackfill: 'struggleLiveBackfill',
    StruggleLiveTick: 'struggleLiveTick',
    StruggleLiveReset: 'struggleLiveReset',
    StruggleLiveSessionState: 'struggleLiveSessionState',
    StruggleSlotUpdate: 'struggleSlotUpdate',
    ViewInitError: 'viewInitError',

    // Auth
    LoginSuccess: 'loginSuccess',
    LoginError: 'loginError',
    LoginHandoverFailed: 'loginHandoverFailed',
    LoginHandoverFailedInit: 'loginHandoverFailedInit',
    LoginSessionEnded: 'loginSessionEnded',
    SetServerUrl: 'setServerUrl',
    LoginOptionsResult: 'loginOptionsResult',
    LoginOptionsError: 'loginOptionsError',

    // Loading
    ShowLoading: 'showLoading',
    HideLoading: 'hideLoading',
    UpdateLoading: 'updateLoading',

    // Dashboard/Course
    ArchivedCoursesLoaded: 'archivedCoursesLoaded',

    // WebSocket
    WebsocketUpdate: 'websocketUpdate',

    // Iris Chat
    UpdateIrisState: 'updateIrisState',
    AddMessage: 'addMessage',
    LoadMessages: 'loadMessages',
    OpenSessionError: 'openSessionError',
    UpdateReferencedFiles: 'updateReferencedFiles',
    UpdateWebSocketStatus: 'updateWebSocketStatus',
    ShowDisabledState: 'showDisabledState',
    HideDisabledState: 'hideDisabledState',
    ShowUnavailableState: 'showUnavailableState',
    HideUnavailableState: 'hideUnavailableState',
    UpdateNoAiStatus: 'updateNoAiStatus',
    UpdateProactiveControl: 'updateProactiveControl',
    UpdateProactiveConsent: 'updateProactiveConsent',
    UpdateIrisRunUi: 'updateIrisRunUi',
    SendRejected: 'sendRejected',
    FoldEpisode: 'foldEpisode',
    SetLiveEpisode: 'setLiveEpisode',
    RemoveMessage: 'removeMessage',
    ResolveOffer: 'resolveOffer',
    SetProactiveThinking: 'setProactiveThinking',
    CollapseProactiveEpisodes: 'collapseProactiveEpisodes',
    MergeSessionMessages: 'mergeSessionMessages',
    ConfirmSentMessage: 'confirmSentMessage',
    ShowChatNotice: 'showChatNotice',
    SolutionChoiceFailed: 'solutionChoiceFailed',

    // Exercise/Repo responses
    UpdateRepoStatus: 'updateRepoStatus',
    UpdateDirtyPagesStatus: 'updateDirtyPagesStatus',
    SubmissionSetupResult: 'submissionSetupResult',
    SubmissionSetupInfo: 'submissionSetupInfo',

    // Server-side problem statement rendering
    ProblemStatementRendered: 'problemStatementRendered',

    // Proactive nudge banner
    ShowNudgeBanner: 'showNudgeBanner',
    HideNudgeBanner: 'hideNudgeBanner',

    // AI feedback (Athena)
    AiFeedbackRequestResult: 'aiFeedbackRequestResult',
    AiFeedbackItems: 'aiFeedbackItems',
    AiFeedbackItemsFailed: 'aiFeedbackItemsFailed',
    AiFeedbackWorkspaceChanged: 'aiFeedbackWorkspaceChanged',

} as const;

/** Union of all Extension->Webview message type strings */
export type ExtensionMsg = (typeof ExtensionMsg)[keyof typeof ExtensionMsg];

/** Server-rendered problem statement fragment (body HTML returned by Artemis SSR endpoint). */
export interface RenderedProblemStatementPayload {
    html: string;
    /**
     * The participation whose test results this HTML was rendered with.
     *
     * Host and view pick the same participation but settle on it at different moments, so without a
     * label the view cannot tell a render meant for the other one from its own.
     *
     * Absent for a render made before this field existed, or an exercise with no participation.
     */
    participationId?: number;
}

/**
 * The host's view of run-scoped chat UI. Sent as a standalone snapshot
 * (`updateIrisRunUi`) while streaming, and embedded in `addMessage` so a commit
 * and its resulting UI state are applied atomically. The webview must never be
 * able to observe the draft cleared before the committed message landed.
 */
export interface IrisRunUiProjection {
    /** The conversation this projection belongs to; the webview drops any
     *  projection for a conversation it has already left. */
    sessionId: number;
    /** Monotonic; the webview drops anything not strictly newer. */
    revision: number;
    /** `null` clears the draft. Always `null` on a commit. */
    draft: { runId: string; text: string } | null;
    activities: IrisActivityDTO[];
    waiting: boolean;
    runState: IrisRunState | null;
    error?: { message?: string } | null;
}

/** One feedback item of an Athena result. Lines are 0-based and inclusive. */
export interface AiFeedbackItem {
    feedbackId: number;
    title: string;
    detail: string;
    severity?: AiFeedbackSeverity;
    location?: { path: string; startLine: number; endLine: number };
    /** A comment thread for this item exists in the open workspace. */
    hasThread: boolean;
}

/**
 * `unavailable`: the server or course offers no AI feedback for this exercise.
 * `settingsPath` is the Artemis page that resolves the failure, opened through `openWebsite`.
 */
export interface AiFeedbackRequestResult {
    participationId: number;
    outcome: 'accepted' | 'failed' | 'unavailable';
    message?: string;
    settingsPath?: string;
}

/** Payload definitions for each Extension->Webview message */
interface ExtensionMsgPayloads {
    // View initialization
    dashboardInit: {
        courses: RecentCourseNode[];
        /** No dashboard answer behind `courses` (failed, skipped or not run), so an
         *  empty list must not be read as "not enrolled". */
        coursesUnavailable: boolean;
        workspaceExercise?: {
            id: number;
            title: string;
        } | null;
        /** True when NOT in developer mode. Hides developer-only dashboard entries (the
         *  struggle-detection page, which is itself developer-only). Required + fail-closed so
         *  a forgotten producer is a type error, not a silently-shown dev surface. */
        hideDeveloperTools: boolean;
    };
    courseListInit: {
        courses: CourseDetailData[];
        archivedCourses?: ArchivedCourse[];
        /** Same meaning as on `dashboardInit`. */
        coursesUnavailable: boolean;
    };
    courseDetailInit: {
        courseData: CourseDetailData;
        workspaceExerciseId?: number | null;
        hideDeveloperTools?: boolean;
    };
    exerciseDetailInit: {
        exerciseData: ExerciseDetailsResponse;
        hideDeveloperTools: boolean;
        repoStatus?: { isConnected: boolean; hasChanges: boolean; hasUnpushedCommits: boolean; isPracticeRepo: boolean; hasLocalClone: boolean };
        serverRenderedProblemStatement?: RenderedProblemStatementPayload;
        /** EduIDE (managed Theia): hide clone affordances, show "Open in Artemis". */
        isManagedEnvironment?: boolean;
    };
    struggleDetectionInit: {
        /** v3 decision signal (S_base): the value the Urgency card renders and thresholds against θ. */
        urgency: number;
        isEnabled: boolean;
        developerMode: boolean;
        /** Latest engine timers/counters for the dev dashboard (developer mode only; omitted otherwise). */
        debug?: StruggleDebugSnapshot;
        /** True when rendered as a standalone editor-tab copy (hides the back-link, live chart, and
         *  pop-out button). The sidebar leaves this false. */
        embedded?: boolean;
    };
    struggleLiveBackfill: { ticks: LiveTick[] };
    struggleLiveTick: { tick: LiveTick };
    struggleLiveReset: undefined;
    /** Whether an exercise struggle-session is currently active (drives the live
     *  view's session indicator + empty-state wording). */
    struggleLiveSessionState: { active: boolean };
    struggleSlotUpdate: { snapshot: SlotDebugSnapshot; episodes: EpisodeHistoryEntry[] };
    viewInitError: { error: string };

    // Auth
    //
    // `attemptId` correlates an answer with the request that asked for it. It is
    // unique per view MOUNT, not just per attempt: `render()` replaces the
    // document, and a counter that restarted at 1 in the new one would let a
    // message still in flight for the old view match a question the new view
    // happens to have numbered the same.
    loginSuccess: { username: string; attemptId?: AttemptId };
    loginError: { error: string; attemptId?: AttemptId };
    /**
     * The credential was committed and then the host failed to wire up the
     * authenticated UI. Deliberately not a `loginError`: the sign-in worked, and
     * reporting it as a failed login would send the user back to authenticate
     * against a session they already have.
     */
    loginHandoverFailed: { error: string; attemptId?: AttemptId };
    /**
     * The same outcome, replayed to a view that was created after the fact.
     *
     * A separate message because the acceptance rules differ: the live one above
     * requires a matching handover owner, which a freshly mounted view does not
     * have, so routing the replay through it would reject the one case the
     * replay exists for.
     */
    loginHandoverFailedInit: { error: string; generation: number };
    /**
     * The stored credential went away: a logout, a rejected token, a server
     * change. Only the handover phase and its failure screen care, because both
     * of them tell the user they are signed in.
     *
     * Nothing else reaches the view for this. The app state is already `login`
     * throughout a handover, so `showLogin()` returns without a transition and
     * no render replaces the document; the view would otherwise go on promising
     * an Artemis that is no longer coming.
     */
    loginSessionEnded: undefined;
    /**
     * `locked` where the environment dictates the server (managed Theia/EduIDE): the
     * login page then names it without offering to change it.
     */
    setServerUrl: { serverUrl: string; locked: boolean };
    loginOptionsResult: {
        loginMethod: 'PASSWORD' | 'OIDC' | 'SAML2';
        /** Null for password accounts; the view falls back to its own label. */
        idpName?: string | null;
        attemptId?: AttemptId;
    };
    loginOptionsError: {
        error?: string;
        attemptId?: AttemptId;
    };

    // Loading
    showLoading: { message: string };
    hideLoading: undefined;
    updateLoading: { message: string; subtext?: string; attemptId?: AttemptId };

    // Dashboard/Course
    archivedCoursesLoaded: { archivedCourses: ArchivedCourse[] };

    // WebSocket
    websocketUpdate:
        | { updateType: 'newResult'; data: ResultSummary }
        | { updateType: 'athenaResult'; data: ResultSummary }
        | { updateType: 'newSubmission'; data: SubmissionSummary }
        | { updateType: 'submissionProcessing'; data: { state: string; participationId: number; buildTimingInfo?: { buildStartDate?: string; estimatedCompletionDate?: string } } };

    // Iris Chat
    /**
     * The whole visible chat state, in one snapshot. Every field is REQUIRED:
     * a producer that cannot fill a field has to say so with an explicit
     * `undefined`/`null` rather than by omitting a key the webview would then
     * silently default.
     */
    updateIrisState: {
        state: {
            exercises: Array<{ id: number; title: string; shortName?: string; courseId?: number; repositoryUri?: string; releaseDate?: string; dueDate?: string }>;
            courses: Array<{ id: number; title: string; shortName?: string; lastViewed?: number }>;
            courseId: number | undefined;
            courseTitle: string | undefined;
            currentSessionId: number | undefined;
            conversationTitle: string | undefined;
            /** Excludes CTXSWAP rows. Display only; never the ownership predicate. */
            displayMessageCount: number;
            committedContext: { mode: string; entityId: number; name?: string } | undefined;
            pendingContext: { mode: string; entityId: number; name?: string } | undefined;
            /** 'unknown' disables the picker, the chip remove icon and Ask-Iris. */
            contentState: 'unknown' | 'empty' | 'content';
            sendInFlight: boolean;
            navigationInFlight: boolean;
            conversations: Array<{
                sessionId: number;
                courseId: number;
                mode: string;
                entityId: number;
                entityName?: string;
                title?: string;
                lastActivity: number;
            }>;
            /** The detected workspace exercise, when any. Comes from
             *  workspace detection, not from `IrisConversationService`. */
            workspaceExerciseId: number | undefined;
            /**
             * Workspace detection's own progress, independent of whether it
             * found anything. `'unsettled'` means detection has not answered
             * yet: the webview must not treat "nothing open" as "no exercise
             * here" while that is still true, or a student is told to pick a
             * course while the extension is still working it out.
             * `'unavailable'` means detection could not reach the server at
             * all, which is not an answer either. Sourced from
             * `ChatStartupCoordinator`'s `DetectionUiState`.
             */
            detectionState: 'unsettled' | 'settled' | 'unavailable';
            /**
             * The newest dashboard request could not reach the server. An
             * empty `courses` alone cannot say whether the student has no
             * courses or whether nobody could be asked, and only one of those
             * two is a statement about their enrolment.
             */
            coursesUnavailable: boolean;
        };
        showDiagnostics?: boolean;
        /**
         * This snapshot is the answer to the webview's `refreshCourses`. The
         * host posts snapshots for many reasons, and one arriving while a
         * refresh is open is not a reply to it: without this marker the picker
         * ends its wait on an unrelated snapshot and renders whatever the
         * catalog held at the time, which on a cold start is "No courses
         * found" while the real request is still in flight.
         */
        answersCourseRefresh?: boolean;
    };
    addMessage: {
        /**
         * Conversation this bubble belongs to; the webview drops a bubble for
         * a conversation it has already left. Every producer only emits when
         * it has a conversation to attribute the bubble to.
         */
        sessionId: number;
        message: {
            id?: number;
            /**
             * `contextSwap` is a persisted CTXSWAP marker row (the
             * conversation-first path), not chat: the webview renders it as a
             * transcript divider, never as a user/assistant bubble.
             */
            role: 'user' | 'assistant' | 'contextSwap';
            content: string;
            timestamp: number;
            helpful?: boolean | null;
            origin?: 'proactive';
            proactiveOutcome?: 'DISMISSED' | 'RECOVERED' | 'ABANDONED';
            proactiveEpisodeId?: string;
            solutionOffer?: SolutionOfferView;
            offer?: { offerId: string; moment: 'stuck' | 'abandon'; answered?: 'accept' | 'decline' | 'timeout' };
            activities?: IrisActivityDTO[];
            final?: boolean;
            /** Unit titles for the lecture units this row cites (`IrisCitationMeta`). Omitted when none. */
            citations?: IrisCitationMeta[];
        };
        /**
         * Omitted for non-run bubbles (the provider's error messages and
         * proactive pushes), which must leave run state untouched.
         */
        runUi?: IrisRunUiProjection;
    };
    loadMessages: {
        /** The conversation this transcript belongs to. The webview ignores
         *  loads for a conversation it has already left, so a slow response
         *  cannot pollute a freshly opened one. */
        sessionId: number;
        messages: Array<{
            id?: number;
            /** `contextSwap`: see `addMessage.message.role`. */
            role: 'user' | 'assistant' | 'contextSwap';
            content: string;
            timestamp: number;
            helpful?: boolean | null;
            origin?: 'proactive';
            proactiveOutcome?: 'DISMISSED' | 'RECOVERED' | 'ABANDONED';
            proactiveEpisodeId?: string;
            solutionOffer?: SolutionOfferView;
            activities?: IrisActivityDTO[];
            final?: boolean;
            /** Unit titles for the lecture units this row cites (`IrisCitationMeta`). Omitted when none. */
            citations?: IrisCitationMeta[];
        }>;
    };
    /**
     * Non-destructive reconnect reconciliation: same shape as `loadMessages`
     * but merged by id into the live list instead of replacing it, so a
     * mid-answer disconnect that missed the terminal frame recovers the
     * persisted answer without wiping optimistic/error bubbles.
     */
    mergeSessionMessages: {
        sessionId: number;
        messages: Array<{
            id?: number;
            /** `contextSwap`: see `addMessage.message.role`. */
            role: 'user' | 'assistant' | 'contextSwap';
            content: string;
            timestamp: number;
            helpful?: boolean | null;
            /**
             * Same persisted proactive fields as `loadMessages`, and for the same producer
             * (`toWireMessages` serves both modes). A merge is where a proactive row that landed
             * while the client was disconnected gets its episode identity for the first time, so
             * omitting them here would leave exactly those rows as plain bubbles. Safe because the
             * producer emits them conditionally and `toChatMessage` omits absent keys, so an
             * incoming row can add identity but never blank it (see `mergeHistory`).
             */
            origin?: 'proactive';
            proactiveOutcome?: 'DISMISSED' | 'RECOVERED' | 'ABANDONED';
            proactiveEpisodeId?: string;
            solutionOffer?: SolutionOfferView;
            activities?: IrisActivityDTO[];
            final?: boolean;
            /** Unit titles for the lecture units this row cites (`IrisCitationMeta`). Omitted when none. */
            citations?: IrisCitationMeta[];
        }>;
    };
    /**
     * Reconciles the optimistic user bubble with its persisted server id from
     * the send POST response, so a later history merge matches it by id (no
     * duplicate) and the bubble leaves its `sending` state.
     */
    confirmSentMessage: {
        sessionId: number;
        localId: string;
        id: number;
    };
    /**
     * A navigation the student asked for that the host could not carry out:
     * the open failed, the course switch failed, or a send could not be
     * prepared. Deliberately carries no `sessionId`: nothing was mutated and
     * the open conversation is untouched, so there is no conversation to
     * attribute it to. The popover the student is looking at surfaces it
     * inline; the global banners are reserved for availability.
     */
    openSessionError: { message: string };
    updateReferencedFiles: {
        includedFiles: string[];
        excludedFiles: Array<{ path: string; reason?: string }>;
        totalCount: number;
    };
    updateWebSocketStatus: { status: WebSocketDisplayStatus };
    showDisabledState: { message: string };
    hideDisabledState: undefined;
    showUnavailableState: {
        message: string;
        /** A page in Artemis that resolves the cause, opened through `openWebsite`. */
        link?: { label: string; path: string };
    };
    hideUnavailableState: undefined;
    updateNoAiStatus: {
        isNoAiDetected: boolean;
        noAiFilePath?: string;
    };
    updateProactiveControl: {
        exerciseId: number;
        level: ProactiveLevel;
        /** Which availability card the AskIris control renders. */
        cardState: ProactiveCardState;
 /** Why a non-"available" card is in that state (drives the notice / note copy). */
        cardReason?: ProactiveCardReason;
        /** False in the clean/no-engine build: the card is a chat-availability reflection with no level control. */
        proactiveControlAvailable: boolean;
    };
    /** Posted when the proactive code-egress consent setting changes; the exercise view re-requests its control (#342). */
    updateProactiveConsent: undefined;
    updateIrisRunUi: {
        projection: IrisRunUiProjection;
    };
    /**
     * Posted by the extension host when a user-initiated `sendMessage`
     * command was rejected synchronously (e.g. no chat context, .noai
     * detected, Iris disabled for this exercise). The webview uses
     * `localId` + `sessionId` to find the optimistic user message and
     * mark it failed so the thinking indicator does not get stuck.
     */
    sendRejected: {
        localId: string;
        sessionId: number;
        /**
         * Covers every rejection `IrisConversationService`'s send path can
         * produce: the coordinator cannot report a reason the wire refuses to
         * carry.
         */
        reason:
            | 'no-ai'
            | 'no-context'
            | 'iris-disabled'
            | 'iris-unavailable'
            | 'ai-not-allowed'
            | 'send-in-flight'
            | 'navigation-in-flight'
            | 'no-conversation'
            | 'conversation-changed'
            | 'rate-limit'
            | 'preparation-failed'
            | 'unknown';
        errorMessage: string;
    };
    /**
     * An actionless notice on the composer's own line (e.g. a navigation the
     * student did not ask for, or a topic change the host refused). No undo:
     * a context-swap marker has already made the conversation non-empty, so a
     * dropped staging could never be restored.
     *
     * `tone: 'error'` is what a refused topic change or a failed new
     * conversation uses: those two clicks have no popover left to hold an
     * `openSessionError`, so this line is the only place they can answer.
     */
    showChatNotice: { text: string; tone?: 'info' | 'error' };
    /**
     * A click on a solution offer that Artemis did not accept. The webview drops its optimistic
     * choice for that message; the error itself travels as a chat notice.
     */
    solutionChoiceFailed: { sessionId: number; messageId: number };

    // Exercise/Repo responses
    updateRepoStatus: {
        isConnected: boolean;
        hasChanges: boolean;
        /** Only meaningful while connected: commits on the branch that are not on Artemis yet. */
        hasUnpushedCommits: boolean;
        isPracticeRepo: boolean;
        /**
         * Only meaningful while disconnected: the participation a disconnected view
         * shows has a clone on disk that is not the open workspace.
         */
        hasLocalClone: boolean;
    };
    updateDirtyPagesStatus: {
        hasDirtyPages: boolean;
        dirtyFileCount: number;
        autoSaveEnabled: boolean;
    };
    /** One line of feedback about an action the page just took (save, renew, recheck). */
    submissionSetupResult: {
        status: 'success' | 'error' | 'warning' | 'info';
        message: string;
    };
    /** The whole Submission Setup state, recomputed by the host; the page renders it as-is. */
    submissionSetupInfo: { snapshot: SubmissionSetupSnapshot };

    // Server-side problem statement rendering. Broadcast to every open webview,
    // so it carries the exerciseId it belongs to; each exercise-detail view
    // applies it only when the id matches the exercise it is currently showing.
    problemStatementRendered: RenderedProblemStatementPayload & { exerciseId: number };

    /**
     * Emitted by the extension host on every DELIVERED terminal (dismiss / progress-close /
     * stale-free / force-free). The webview folds the episode group to a single summary line.
     * `praise` is present only on a progress-close terminal and carries the non-persisted
     * `episodeLabel` (fold copy) and `closeMessageId` (order-safe: C7 waits for the closing
     * row with that id before starting the ~5 s timer).
     */
    foldEpisode: {
        episodeId: string;
        outcome: 'RECOVERED' | 'DISMISSED' | 'ABANDONED';
        praise?: { episodeLabel: string; closeMessageId: number };
    };
    /**
     * Host-authoritative live-episode snapshot (state frame, latest wins): the episodeId of
     * the currently DELIVERED slot episode, or null when no episode is live. Sent on every
     * slot transition and re-sent on webview init, so a freshly created webview renders the
     * live episode as the open timeline instead of auto-folding it as an earlier hint.
     */
    setLiveEpisode: { episodeId: string | null };
    /**
     * Posted by the extension host when a stale control frame is dropped and the frame's
     * persisted chat row must be removed from the webview (stale-row suppression, C4).
     * The store removes the row if present AND records `id` in `suppressedIds` so a
     * chat-ws row with the same id arriving after the drop is never inserted.
     */
    removeMessage: { id: number };
    /**
     * Host-authoritative resolution of an offer bubble (spec B+): the webview finds the bubble by
     * `offerId` and sets its `offer.answered` (renders the condensed line in C10). The offer marker
     * itself is client-local/ephemeral (see `ChatMessage.offer`), so this is the only wire round-trip.
     */
    resolveOffer: { offerId: string; answered: 'accept' | 'decline' | 'timeout' };
    /**
     * "Iris is preparing the hint you asked for." Host-owned mirror of a student-initiated
     * `help_request` being in flight, so an accepted offer gets feedback during the seconds the
     * round trip takes. Deliberately its own bit rather than the run's `streaming.isStreaming`:
     * that one belongs to the normal chat run, and a run projection, a history load or a
     * disconnect would clear it out from under us.
     */
    setProactiveThinking: { thinking: boolean };
    /**
     * Posted when the student switches proactive help to Off: the webview collapses every proactive
     * episode in the transcript to a fold line (Off = get out of the way). No payload — the store folds
     * every episode it holds.
     */
    collapseProactiveEpisodes: undefined;

    // Proactive nudge banner
    showNudgeBanner: { title: string; sub: string; episodeId?: string; moment?: 'stuck' | 'abandon'; offerId?: string; timerMs: number };
    hideNudgeBanner: undefined;

    // AI feedback (Athena)
    aiFeedbackRequestResult: AiFeedbackRequestResult;
    aiFeedbackItems: { participationId: number; resultId: number; items: AiFeedbackItem[] };
    aiFeedbackItemsFailed: { participationId: number; resultId: number };
    /**
     * The workspace exercise or folders changed and every AI feedback thread is gone. Broadcast,
     * because threads belong to the workspace and every open exercise view may list them.
     */
    aiFeedbackWorkspaceChanged: undefined;
}

/** Discriminated union of all Extension->Webview messages. */
export type ExtensionToWebviewMessage = {
    [K in ExtensionMsg]: ExtensionMsgPayloads[K] extends undefined
        ? { type: K }
        : { type: K } & ExtensionMsgPayloads[K]
}[ExtensionMsg];

export type ExtMsg<T extends ExtensionMsg> = Extract<ExtensionToWebviewMessage, { type: T }>;
