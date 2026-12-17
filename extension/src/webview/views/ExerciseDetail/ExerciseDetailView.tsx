import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down';
import type { ReactNode } from 'react';
import { useState } from 'react';

import type { RenderedProblemStatementPayload } from '@shared/messageContracts';
import { WebviewCmd } from '@shared/messageContracts';
import { ExtensionMsg, postCommand, requestInit } from '@shared/messageContracts';
import { displayedResult, latestById } from '@shared/utils/latestById';
import { selectParticipation } from '@shared/utils/participationSelection';

import {
    AskIris,
    BackLink,
    Badge,
    Button,
    Container,
    ErrorMessage,
    IconButton,
    type ProactiveLevel,
    SkeletonList,
} from '@webview/components';
import { AiFeedbackSection, BuildStatusStrip, ParticipationActions, SubmissionStatus } from '@webview/components/exercise';
import { type ExerciseType, isExerciseType } from '@webview/components/exercise/ParticipationActions';
import { TestResultsOverlay } from '@webview/components/exercise/TestResultsOverlay';
import { useExerciseStatusMessages } from '@webview/hooks/useExerciseStatusMessages';
import { useExtensionMessage } from '@webview/hooks/useExtensionMessage';
import { useInViewport } from '@webview/hooks/useInViewport';
import { useWebSocketUpdates } from '@webview/hooks/useWebSocketUpdates';
import { useExerciseDetailStore } from '@webview/stores/useExerciseDetailStore';
import {
    classifyTaskTests,
    countsForTelemetry,
    determineParticipationStatus,
    determineSubmissionStatus,
    isTestCaseFeedback,
    transformFeedbacksToTestCases,
} from '@webview/utils/exerciseStatus';
import { formatDate } from '@webview/utils/formatDate';
import { getIcon } from '@webview/utils/iconMap';
import { makeViewId } from '@webview/utils/viewId';

import { ProblemStatement } from './components';
import styles from './ExerciseDetailView.module.css';
import type { ExerciseDetailViewProps } from './types';

interface OpenViewState {
    viewId: string;
    openedAt: number;
    closeIdentity: {
        viewId: string;
        exerciseId: number;
        participationId?: number;
        resultId?: number;
        taskName?: string;
    };
}

interface OpenTaskViewState extends OpenViewState {
    taskName: string;
    testIds: number[];
}

/** One cell of the collapsed metadata grid. */
function InfoItem({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className={styles.infoItem}>
            <div className={styles.infoLabel}>{label}</div>
            <div className={styles.infoValue}>{children}</div>
        </div>
    );
}

export function ExerciseDetailView({ vscodeApi }: ExerciseDetailViewProps) {
    const {
        exerciseData,
        hideDeveloperTools,
        isLoading,
        error,
        repoStatus,
        dirtyPagesStatus,
        pendingSubmissionsByParticipationId,
        proactiveControl,
        setExerciseData,
        setError,
        setProactiveControl,
        loadExerciseDetail,
    } = useExerciseDetailStore();

    const [showCommitMessage, setShowCommitMessage] = useState(false);
    const [commitMessage, setCommitMessage] = useState('');

    // EduIDE (managed Theia): the exercise repo is already the workspace, so
    // clone affordances are hidden in favor of an "Open in Artemis" button.
    // Session constant delivered on the exerciseDetailInit message.
    const [isManagedEnvironment, setIsManagedEnvironment] = useState(false);

    const [openOverviewView, setOpenOverviewView] = useState<OpenViewState | null>(null);
    const [openTaskView, setOpenTaskView] = useState<OpenTaskViewState | null>(null);

    // Tracks whether the SubmissionStatus card is visible; the sticky strip
    // only shows while it is scrolled out of view. Callback-ref state (not
    // useRef): the card mounts only after the loading early-returns below
    // resolve, so the observer must attach when the element appears, not on
    // first render.
    const [submissionStatusEl, setSubmissionStatusEl] = useState<HTMLDivElement | null>(null);
    const submissionStatusInView = useInViewport(submissionStatusEl);

    useWebSocketUpdates();

    const [serverRenderedPS, setServerRenderedPS] = useState<RenderedProblemStatementPayload | null>(null);
    useExtensionMessage((msg) => {
        if (msg.type === ExtensionMsg.ExerciseDetailInit) {
            if (!msg.exerciseData) { return; }

            setExerciseData(msg.exerciseData, msg.hideDeveloperTools, msg.repoStatus);
            setIsManagedEnvironment(msg.isManagedEnvironment ?? false);
            if (msg.serverRenderedProblemStatement) {
                setServerRenderedPS(msg.serverRenderedProblemStatement);
            } else {
                setServerRenderedPS(null);
            }
            // (Re)request the proactive control state on every init — the provider re-posts init on each sidebar
            // visibility refresh, so this refreshes the badge (incl. a backoff "Auto-paused" that flipped while hidden).
            if (msg.exerciseData.exercise?.id !== undefined) {
                postCommand(vscodeApi, 'requestProactiveControl', {
                    exerciseId: msg.exerciseData.exercise.id,
                    courseId: msg.exerciseData.exercise.course?.id,
                });
            }
        }
        if (msg.type === ExtensionMsg.ViewInitError) {
            setError(msg.error);
        }
        // Progressive upgrade: server-rendered problem statement arrived. This is broadcast to every
        // open webview, so apply it only when it belongs to the exercise THIS view is showing. Read
        // the live id from the store at message time (not the closed-over exerciseData) to avoid the
        // useExtensionMessage stale-closure hazard, matching the noAi/consent handlers below.
        if (msg.type === ExtensionMsg.ProblemStatementRendered) {
            const currentId = useExerciseDetailStore.getState().exerciseData?.exercise?.id;
            if (currentId !== undefined && msg.exerciseId === currentId) {
                // Kept whatever it says and filtered at render time: a render can arrive before the
                // status that selects its participation, and nothing would resend it.
                setServerRenderedPS({ html: msg.html, participationId: msg.participationId });
            }
        }
        // Proactive control state. Stored UNCONDITIONALLY here, tagged with its exerciseId; the render
        // below only paints it when the tag matches the live exercise, so a late update for a previous exercise can
        // never show a stale badge (and we avoid closing over a stale exerciseData in this handler).
        if (msg.type === ExtensionMsg.UpdateProactiveControl) {
            setProactiveControl({
                exerciseId: msg.exerciseId,
                level: msg.level,
                cardState: msg.cardState,
                reason: msg.cardReason,
                proactiveControlAvailable: msg.proactiveControlAvailable,
            });
        }
        // .noai can be created/deleted mid-session and the proactive card derives from it, so re-request the
        // card when the marker flips. Read the live exercise from the store at message time — NOT a closed-over render
        // value — to avoid the useExtensionMessage stale-closure hazard (the handler is frozen until its deps change).
        if (msg.type === ExtensionMsg.UpdateNoAiStatus) {
            const current = useExerciseDetailStore.getState().exerciseData?.exercise;
            if (current?.id !== undefined) {
                postCommand(vscodeApi, 'requestProactiveControl', { exerciseId: current.id, courseId: current.course?.id });
            }
        }
        // Consent flip (#342): repaint the proactive card so a grant restores the remembered level and a
        // revoke parks the control at Off. Same live-store read as the .noai path above.
        if (msg.type === ExtensionMsg.UpdateProactiveConsent) {
            const current = useExerciseDetailStore.getState().exerciseData?.exercise;
            if (current?.id !== undefined) {
                postCommand(vscodeApi, 'requestProactiveControl', { exerciseId: current.id, courseId: current.course?.id });
            }
        }
        if (msg.type === ExtensionMsg.AiFeedbackRequestResult) {
            const { aiFeedbackRequest, setAiFeedbackRequest } = useExerciseDetailStore.getState();
            const baselineResultId = aiFeedbackRequest[msg.participationId]?.baselineResultId ?? 0;
            if (msg.outcome === 'failed') {
                setAiFeedbackRequest(msg.participationId, {
                    pending: false, baselineResultId, error: msg.message, settingsPath: msg.settingsPath,
                });
            } else if (msg.outcome === 'unavailable') {
                setAiFeedbackRequest(msg.participationId, { pending: false, baselineResultId, unavailable: true });
            }
        }
        if (msg.type === ExtensionMsg.AiFeedbackItems) {
            useExerciseDetailStore.getState().setAiFeedbackItems(msg.resultId, msg.items);
        }
        if (msg.type === ExtensionMsg.AiFeedbackItemsFailed) {
            useExerciseDetailStore.getState().markAiFeedbackLoadFailed(msg.resultId);
        }
        if (msg.type === ExtensionMsg.AiFeedbackWorkspaceChanged) {
            useExerciseDetailStore.getState().clearAiFeedbackItems();
        }
    }, [vscodeApi, setExerciseData, setError, setProactiveControl]);

    useExerciseStatusMessages(vscodeApi);

    const handleBackToCourse = () => {
        postCommand(vscodeApi, 'backToCourseDetails');
    };

    const handleReload = () => {
        if (exerciseData?.exercise?.id) {
            loadExerciseDetail(vscodeApi, exerciseData.exercise.id);
        } else {
            requestInit(vscodeApi);
        }
    };

    const handleRetry = () => {
        setError(null);
        requestInit(vscodeApi);
    };

    const handleFullscreen = () => {
        postCommand(vscodeApi, 'toggleFullscreen');
    };

    const handleSettings = () => {
        postCommand(vscodeApi, 'openSettings', { setting: 'Artemis' });
    };

    const handleAskIris = () => {
        const exercise = exerciseData?.exercise;
        if (exercise && exercise.id !== undefined && exercise.title !== undefined) {
            postCommand(vscodeApi, 'askIrisAboutExercise', {
                exerciseId: exercise.id,
                exerciseTitle: exercise.title,
                exerciseShortName: exercise.shortName,
                courseId: exercise.course?.id,
                courseTitle: exercise.course?.title,
                courseShortName: exercise.course?.shortName,
            });
        }
    };

    const handleOpenRawJSON = () => {
        if (exerciseData) {
            postCommand(vscodeApi, 'openInEditor', { data: exerciseData });
        }
    };

    if (isLoading) {
        return (
            <div className={styles.exerciseDetailView}>
                <BackLink onClick={handleBackToCourse}>Back to Course</BackLink>
                <SkeletonList count={5} />
            </div>
        );
    }

    if (error) {
        return (
            <div className={styles.exerciseDetailView}>
                <BackLink onClick={handleBackToCourse}>Back to Course</BackLink>
                <ErrorMessage error={error} onRetry={handleRetry} />
            </div>
        );
    }

    if (!exerciseData || !exerciseData.exercise) {
        return (
            <div className={styles.exerciseDetailView}>
                <BackLink onClick={handleBackToCourse}>Back to Course</BackLink>
                <Container>
                    <div style={{ padding: '20px', textAlign: 'center' }}>
                        <p>No exercise data available.</p>
                        <Button variant="secondary" onClick={handleReload}>
                            Reload
                        </Button>
                    </div>
                </Container>
            </div>
        );
    }

    const exercise = exerciseData.exercise;
    const exerciseType: ExerciseType = isExerciseType(exercise.type) ? exercise.type : 'programming';
    const isProgramming = exerciseType === 'programming';

    // View-model for the standalone Proactive-help card, built only when the host has
    // supplied the control for THIS exercise.
    const proactiveVM = proactiveControl && proactiveControl.exerciseId === exercise.id ? {
        level: proactiveControl.level,
        cardState: proactiveControl.cardState,
        reason: proactiveControl.reason,
        controlAvailable: proactiveControl.proactiveControlAvailable,
        onLevelChange: (level: ProactiveLevel) =>
            postCommand(vscodeApi, 'setProactiveLevel', { exerciseId: exercise.id!, level, courseId: exercise.course?.id }),
        // #342: the consent-missing hint's enable path; AskIris stays presentational.
        onOpenConsentSettings: () =>
            postCommand(vscodeApi, 'openSettings', { setting: 'artemis.iris.proactiveCodeEgress' }),
    } : undefined;

    // The same rule the host uses for the server-rendered problem statement.
    //
    // Until a status arrives this view has only a default, while the host has already said which
    // participation it chose by labelling its render, so that label wins. Otherwise a recreated
    // view over a known practice exercise shows graded controls beside practice markers, and on a
    // failed detection no status is coming at all.
    const allParticipations = exercise.studentParticipations ?? [];
    const hostRendered = serverRenderedPS?.participationId !== undefined
        ? allParticipations.find(p => p.id === serverRenderedPS.participationId)
        : undefined;
    const isPractice = repoStatus?.isPracticeRepo ?? false;
    const participation = repoStatus === null && hostRendered
        ? hostRendered
        : selectParticipation(exercise.studentParticipations, isPractice);
    const hasParticipation = !!participation;
    const participationId = participation?.id;
    const repositoryUri = participation?.repositoryUri;

    // Pick the pending build entry that belongs to the participation we
    // actually surface in this view. The map can carry concurrent pending
    // builds for other participations (graded + practice) without their
    // status leaking into the selected view.
    // Shown only while it describes the participation this view has selected; an unlabelled render
    // predates the field. Hiding one is not free: there is no client-side fallback, so it leaves a
    // skeleton and then "Failed to load the exercise description" ten seconds later.
    const displayedServerRenderedPS =
        serverRenderedPS
        && (serverRenderedPS.participationId === undefined || serverRenderedPS.participationId === participationId)
            ? serverRenderedPS
            : null;

    const pendingSubmission = participationId !== undefined
        ? pendingSubmissionsByParticipationId[participationId] ?? null
        : null;

    // In Artemis, "latest" = highest ID (not date-sorted).
    const latestSubmission = latestById(participation?.submissions);
    // Results live on submission.results (not on participation directly)
    const latestResult = latestById(latestSubmission?.results);

    // Feedback modals show the previous result while a build is running, so a
    // fresh resultless submission does not blank the feedback. The fallback to
    // an earlier submission is gated on an ACTIVE pending build: without one, a
    // resultless newest submission (e.g. a completed build-failed submission)
    // must keep the existing `latestResult` behaviour and NOT resurface stale
    // feedback from an older submission. Card/status/score stay on latestResult.
    const displayResult = displayedResult(participation?.submissions, pendingSubmission !== null);

    // Build test cases from feedbacks for detailed display. Test-case feedback
    // is identified by isTestCaseFeedback (Artemis parity); the test name may be
    // hidden (showTestNamesToStudents=false) and is not required.
    const buildFailed = latestSubmission?.buildFailed ?? false;
    const feedbacks = latestResult?.feedbacks ?? [];
    const testFeedbacks = feedbacks.filter(isTestCaseFeedback);
    const displayTestCases = transformFeedbacksToTestCases(displayResult?.feedbacks ?? []);

    // Use Artemis-provided test case counts when available, fall back to feedbacks
    const totalTests = latestResult?.testCaseCount || testFeedbacks.length;
    const passedTests = latestResult?.passedTestCaseCount ?? testFeedbacks.filter(f => f.positive).length;
    const hasTestInfo = totalTests > 0;

    const handleOverviewClose = (reason: 'button' | 'escape') => {
        if (!openOverviewView) { return; }
        postCommand(vscodeApi, WebviewCmd.TestResultsOverviewClosed, {
            viewId: openOverviewView.closeIdentity.viewId,
            exerciseId: openOverviewView.closeIdentity.exerciseId,
            participationId: openOverviewView.closeIdentity.participationId,
            resultId: openOverviewView.closeIdentity.resultId,
            durationMs: Date.now() - openOverviewView.openedAt,
            closeReason: reason,
        });
        setOpenOverviewView(null);
    };

    const handleTaskClose = (reason: 'button' | 'escape') => {
        if (!openTaskView) { return; }
        postCommand(vscodeApi, WebviewCmd.TaskFeedbackClosed, {
            viewId: openTaskView.closeIdentity.viewId,
            exerciseId: openTaskView.closeIdentity.exerciseId,
            participationId: openTaskView.closeIdentity.participationId,
            resultId: openTaskView.closeIdentity.resultId,
            taskName: openTaskView.taskName,
            durationMs: Date.now() - openTaskView.openedAt,
            closeReason: reason,
        });
        setOpenTaskView(null);
    };

    const handleOverviewOpen = () => {
        if (!exerciseData?.exercise?.id) { return; }
        const viewId = makeViewId();
        const openedAt = Date.now();
        const exerciseId = exerciseData.exercise.id;
        const resultId = displayResult?.id;
        const totalTestCount = displayTestCases.length;
        const passedTestCount = displayTestCases.filter(t => t.passed).length;
        const failedTests = totalTestCount - passedTestCount;
        postCommand(vscodeApi, WebviewCmd.TestResultsOverviewOpened, {
            viewId, exerciseId, participationId, resultId,
            totalTests: totalTestCount, passedTests: passedTestCount, failedTests,
        });
        setOpenOverviewView({
            viewId,
            openedAt,
            closeIdentity: { viewId, exerciseId, participationId, resultId },
        });
    };

    const handleTaskOpen = ({ taskName, testIds }: { taskName: string; testIds: number[] }) => {
        if (!exerciseData?.exercise?.id) { return; }
        const classification = classifyTaskTests(testIds, displayResult);
        // Telemetry: totalTests/passedTests/failedTests count only the tests
        // matched to this task; notExecutedTests is reported separately.
        const { passedCount, failedCount, notExecutedCount } = countsForTelemetry(classification);
        const totalTestCount = passedCount + failedCount;
        const viewId = makeViewId();
        const openedAt = Date.now();
        const exerciseId = exerciseData.exercise.id;
        const resultId = displayResult?.id;
        postCommand(vscodeApi, WebviewCmd.TaskFeedbackOpened, {
            viewId, exerciseId, participationId, resultId,
            taskName, testIds,
            totalTests: totalTestCount, passedTests: passedCount, failedTests: failedCount,
            notExecutedTests: notExecutedCount,
        });
        setOpenTaskView({
            viewId,
            openedAt,
            taskName,
            testIds,
            closeIdentity: { viewId, exerciseId, participationId, resultId, taskName },
        });
    };

    // result.score is already a percentage (0-100) in Artemis
    const scorePercentage = latestResult?.score ?? 0;

    // Banner only when we are actually substituting a previous result for the
    // running build. No previous result -> no banner (first-build stays as-is).
    const buildRunning = pendingSubmission !== null && displayResult !== undefined;

    const submissionStatus = determineSubmissionStatus(pendingSubmission, latestResult, latestSubmission);

    const participationStatus = determineParticipationStatus(hasParticipation, latestResult, latestSubmission);

    const maxPoints = exercise.maxPoints ?? 0;
    const bonusPoints = exercise.bonusPoints ?? 0;
    const dueDate = exercise.dueDate;
    const releaseDate = exercise.releaseDate || exercise.startDate;
    const mode = exercise.mode ?? 'individual';
    const includedInScore = exercise.includedInScore !== false ? 'Graded' : 'Not graded';
    const courseName = exercise.course?.title || 'Unknown Course';
    const semester = exercise.course?.semester;
    const filePattern = exercise.filePattern;

    let timeRemaining = '';
    let isDueSoon = false;
    if (dueDate) {
        const now = new Date().getTime();
        const due = new Date(dueDate).getTime();
        const diff = due - now;
        if (diff > 0) {
            const days = Math.floor(diff / (1000 * 60 * 60 * 24));
            const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
            if (days > 1) {
                timeRemaining = `${days} days remaining`;
            } else if (days === 1) {
                timeRemaining = `1 day remaining`;
                isDueSoon = true;
            } else if (hours > 0) {
                timeRemaining = `${hours} hours remaining`;
                isDueSoon = true;
            } else {
                timeRemaining = 'Due soon';
                isDueSoon = true;
            }
        } else {
            timeRemaining = 'Overdue';
            isDueSoon = true;
        }
    }

    // Practice availability: exercise is overdue, programming, and user has no (graded) participation
    const isOverdue = dueDate ? new Date(dueDate).getTime() < Date.now() : false;
    const isPracticeAvailable = isProgramming && isOverdue && !hasParticipation;

    const workspaceStatus = !repoStatus ? 'checking'
        : !repoStatus.isConnected ? (repoStatus.hasLocalClone ? 'cloned' : 'disconnected')
        : repoStatus.hasChanges ? 'dirty'
        : repoStatus.hasUnpushedCommits ? 'unpushed' : 'clean';

    return (
        <div className={styles.exerciseDetailView}>
            <BackLink onClick={handleBackToCourse} actions={
                <>
                    <IconButton.Reload onClick={handleReload} title="Reload Exercise" />
                    <IconButton.Fullscreen onClick={handleFullscreen} title="Open in new tab" />
                    <IconButton.Settings onClick={handleSettings} title="Settings" />
                </>
            }>Back to Course</BackLink>

            <details className={styles.exerciseCard}>
                <summary className={styles.exerciseSummary}>
                    <div className={styles.summaryContent}>
                        <div className={styles.summaryText}>
                            <div className={styles.exerciseTitleRow}>
                                {(() => {
                                    const ExerciseTypeIcon = getIcon(exercise.type);
                                    return <ExerciseTypeIcon size={18} />;
                                })()}
                                <div className={styles.exerciseTitle}>{exercise.title}</div>
                            </div>
                            <div className={styles.exerciseMeta}>
                                <Badge variant="default">
                                    {maxPoints} {maxPoints === 1 ? 'point' : 'points'}
                                    {bonusPoints > 0 && ` + ${bonusPoints} bonus`}
                                </Badge>
                                {timeRemaining && (
                                    <Badge variant={isDueSoon ? 'warning' : 'default'}>
                                        {timeRemaining}
                                    </Badge>
                                )}
                            </div>
                        </div>
                        <ChevronDown size={14} className={styles.toggleIcon} />
                    </div>
                </summary>
                <div className={styles.expandedContent}>
                    <div className={styles.infoGrid}>
                        <InfoItem label="Release Date">{releaseDate ? formatDate(releaseDate) : 'N/A'}</InfoItem>
                        <InfoItem label="Mode">{mode.charAt(0).toUpperCase() + mode.slice(1).toLowerCase()}</InfoItem>
                        <InfoItem label="Grading">{includedInScore}</InfoItem>
                        <InfoItem label="Course">
                            <span>{courseName}</span>
                            {semester && (
                                <Badge variant="muted">{semester}</Badge>
                            )}
                        </InfoItem>
                        {filePattern && <InfoItem label="File Formats">{filePattern}</InfoItem>}
                    </div>
                </div>
            </details>

            <Container id="participation-section">
                <ParticipationActions
                    exerciseType={exerciseType}
                    participationStatus={participationStatus}
                    canSubmit={hasParticipation && isProgramming}
                    workspaceStatus={workspaceStatus}
                    isPracticeMode={repoStatus?.isPracticeRepo ?? false}
                    isPracticeAvailable={isPracticeAvailable}
                    hasUnsavedChanges={dirtyPagesStatus?.hasDirtyPages === true && !dirtyPagesStatus?.autoSaveEnabled}
                    isManagedEnvironment={isManagedEnvironment}
                    onConfigureAutoSave={() => postCommand(vscodeApi, 'openSettings', { setting: 'files.autoSave' })}
                    onStart={() => {
                        if (exercise.id === undefined) { return; }
                        postCommand(vscodeApi, 'startExercise', { exerciseId: exercise.id });
                    }}
                    showCommitMessageInput={showCommitMessage}
                    commitMessage={commitMessage}
                    onToggleCommitMessage={() => setShowCommitMessage(prev => !prev)}
                    onCommitMessageChange={setCommitMessage}
                    onSubmit={() => {
                        if (participationId) {
                            // Only a dirty tree gets a new commit; with nothing but unpushed
                            // commits a message would be dropped.
                            postCommand(vscodeApi, 'submitExercise', {
                                participationId,
                                ...(commitMessage && workspaceStatus === 'dirty' ? { commitMessage } : {}),
                            });
                            setCommitMessage('');
                            setShowCommitMessage(false);
                        }
                    }}
                    onClone={() => {
                        if (participationId && repositoryUri) {
                            postCommand(vscodeApi, 'cloneRepository', {
                                participationId,
                                repositoryUri,
                                exerciseTitle: exercise.title || 'Exercise',
                            });
                        }
                    }}
                    onOpenRepository={repositoryUri
                        ? () => postCommand(vscodeApi, 'openRepository', { repositoryUri })
                        : undefined}
                    onOpenClonedRepository={() => {
                        if (repositoryUri) {
                            postCommand(vscodeApi, 'openClonedRepository', { repositoryUri });
                        }
                    }}
                    onCheckWorkspace={() => {
                        postCommand(vscodeApi, 'checkRepositoryStatus');
                    }}
                    onPullChanges={() => {
                        postCommand(vscodeApi, 'pullChanges', { exerciseTitle: exercise.title || 'Exercise' });
                    }}
                    onCopyCloneUrl={() => {
                        if (repositoryUri) {
                            postCommand(vscodeApi, 'copyToClipboard', { text: repositoryUri });
                        }
                    }}
                    onCopyAuthenticatedCloneUrl={() => {
                        if (participationId && repositoryUri) {
                            postCommand(vscodeApi, 'copyAuthenticatedCloneUrl', {
                                participationId,
                                repositoryUri,
                            });
                        }
                    }}
                    onStartPractice={() => {
                        if (exercise.id === undefined) {return;}
                        postCommand(vscodeApi, 'startPractice', { exerciseId: exercise.id, exerciseTitle: exercise.title });
                    }}
                    onOpenInBrowser={() => {
                        postCommand(vscodeApi, 'openWebsite', {
                            path: `/courses/${exercise.course?.id}/exercises/${exercise.id}`,
                        });
                    }}
                />

                {hasParticipation && (
                    <div ref={setSubmissionStatusEl}>
                        <SubmissionStatus
                            status={submissionStatus}
                            score={scorePercentage * maxPoints / 100}
                            maxScore={maxPoints}
                            scorePercentage={scorePercentage}
                            exerciseType={exerciseType}
                            buildFailed={buildFailed}
                            hasTestInfo={hasTestInfo}
                            totalTests={totalTests}
                            passedTests={passedTests}
                            estimatedCompletionDate={pendingSubmission?.buildTimingInfo?.estimatedCompletionDate}
                            buildStartDate={pendingSubmission?.buildTimingInfo?.buildStartDate}
                            onOpenTestResults={handleOverviewOpen}
                            onViewBuildLog={() => {
                                if (participationId) {
                                    postCommand(vscodeApi, 'viewBuildLog', {
                                        participationId,
                                        resultId: latestResult?.id,
                                    });
                                }
                            }}
                            onGoToSource={() => {
                                if (participationId) {
                                    postCommand(vscodeApi, 'goToSource', {
                                        participationId,
                                        resultId: latestResult?.id,
                                    });
                                }
                            }}
                        />
                    </div>
                )}

                {participation && (
                    <AiFeedbackSection
                        vscodeApi={vscodeApi}
                        exercise={exercise}
                        participation={participation}
                        results={participationId === undefined ? undefined : exerciseData.athenaResultsByParticipationId?.[participationId]}
                    />
                )}

            </Container>

            {/* Fixed to the top of the webview while a build runs and the
                SubmissionStatus card is out of view. */}
            {hasParticipation && isProgramming && (
                <BuildStatusStrip
                    status={submissionStatus}
                    cardInView={submissionStatusInView}
                    estimatedCompletionDate={pendingSubmission?.buildTimingInfo?.estimatedCompletionDate}
                    buildStartDate={pendingSubmission?.buildTimingInfo?.buildStartDate}
                    buildFailed={buildFailed}
                    hasTestInfo={hasTestInfo}
                    totalTests={totalTests}
                    passedTests={passedTests}
                    onScrollToCard={() => submissionStatusEl?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                />
            )}

 {/* Ask Iris Section, with the proactive-help control divided off inside the same card. */}
            <AskIris
                description="Open the Iris chat to discuss this exercise or get guidance."
                onClick={handleAskIris}
                proactiveControl={proactiveVM}
            />

            <ProblemStatement
                serverRenderedHtml={displayedServerRenderedPS?.html}
                onTaskClick={handleTaskOpen}
                vscodeApi={vscodeApi}
            />

            {!hideDeveloperTools && (
                <Container header={<h3>Developer Tools</h3>} variant="muted">
                    <div className={styles.devTools}>
                        <Button variant="secondary" onClick={handleOpenRawJSON}>
                            Open Raw JSON
                        </Button>
                        <Button
                            variant="secondary"
                            onClick={() => setServerRenderedPS(null)}
                        >
                            Simulate SSR Loading
                        </Button>
                        {displayedServerRenderedPS && (
                            <>
                                <Button
                                    variant="secondary"
                                    onClick={() => postCommand(vscodeApi, 'openInEditor', { data: displayedServerRenderedPS.html, language: 'html' })}
                                >
                                    View SSR HTML
                                </Button>
                                <Button
                                    variant="secondary"
                                    onClick={() => postCommand(vscodeApi, 'freshSsrPreview', { darkMode: false })}
                                >
                                    Preview Light
                                </Button>
                                <Button
                                    variant="secondary"
                                    onClick={() => postCommand(vscodeApi, 'freshSsrPreview', { darkMode: true })}
                                >
                                    Preview Dark
                                </Button>
                            </>
                        )}
                    </div>
                </Container>
            )}

            <TestResultsOverlay
                open={openOverviewView !== null}
                onClose={handleOverviewClose}
                buildRunning={buildRunning}
                state={{ kind: 'all', testCases: displayTestCases }}
            />

            {openTaskView !== null && (
                <TestResultsOverlay
                    open
                    onClose={handleTaskClose}
                    buildRunning={buildRunning}
                    state={classifyTaskTests(openTaskView.testIds, displayResult)}
                    taskName={openTaskView.taskName}
                />
            )}
        </div>
    );
}
