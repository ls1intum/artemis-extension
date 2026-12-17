import clsx from 'clsx';
import { useEffect, useReducer, useState } from 'react';

import { type AiFeedbackItem, postCommand, type VsCodeApi } from '@shared/messageContracts';
import type { ExerciseDetail, ParticipationSummary, ResultSummary } from '@shared/types/apiResponses';
import { AI_FEEDBACK_REQUEST_LIMIT, type AiFeedbackSeverity, deriveAiFeedbackStatus } from '@shared/utils/aiFeedback';

import { Button } from '@webview/components/Button';
import { useExerciseDetailStore } from '@webview/stores/useExerciseDetailStore';

import styles from './AiFeedbackSection.module.css';

/** The window Artemis gives an Athena placeholder before it counts as lost. */
const REQUEST_WINDOW_MS = 5 * 60 * 1000;

const SEVERITY_LABEL: Record<AiFeedbackSeverity, string> = { high: 'High', medium: 'Medium', low: 'Low' };

interface AiFeedbackSectionProps {
    vscodeApi: VsCodeApi;
    exercise: ExerciseDetail;
    participation: ParticipationSummary;
    /** The Athena results of `participation`. */
    results: ResultSummary[] | undefined;
}

/** Shown to people 1-based; `location` lines are 0-based. */
function formatLocation({ path, startLine, endLine }: NonNullable<AiFeedbackItem['location']>): string {
    return endLine > startLine ? `${path}:${startLine + 1}-${endLine + 1}` : `${path}:${startLine + 1}`;
}

export function AiFeedbackSection({ vscodeApi, exercise, participation, results }: AiFeedbackSectionProps) {
    const participationId = participation.id;
    const request = useExerciseDetailStore((s) => (participationId === undefined ? undefined : s.aiFeedbackRequest[participationId]));
    const aiFeedbackItems = useExerciseDetailStore((s) => s.aiFeedbackItems);
    const aiFeedbackLoadRequested = useExerciseDetailStore((s) => s.aiFeedbackLoadRequested);
    const setAiFeedbackRequest = useExerciseDetailStore((s) => s.setAiFeedbackRequest);
    const markAiFeedbackLoadRequested = useExerciseDetailStore((s) => s.markAiFeedbackLoadRequested);
    const aiFeedbackLoadFailed = useExerciseDetailStore((s) => s.aiFeedbackLoadFailed);
    const retryAiFeedbackLoad = useExerciseDetailStore((s) => s.retryAiFeedbackLoad);
    const [, rerender] = useReducer((n: number) => n + 1, 0);
    const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());

    const visible = participationId !== undefined
        && exercise.type === 'programming'
        && exercise.assessmentType === 'SEMI_AUTOMATIC'
        && exercise.course?.athenaFormativeFeedbackEnabled === true
        && request?.unavailable !== true;

    const now = Date.now();
    const status = deriveAiFeedbackStatus(results, now);
    const answered = request !== undefined && (results ?? []).some((r) => (r.id ?? 0) > request.baselineResultId);
    const pendingUntil = request?.pending === true && request.requestedAt !== undefined && !answered
        ? request.requestedAt + REQUEST_WINDOW_MS
        : undefined;
    const pending = pendingUntil !== undefined && now < pendingUntil;
    const wakeAt = Math.min(pending ? pendingUntil : Infinity, (status.runningUntil ?? Infinity) + 1);
    const shownResultId = status.latestSuccessful?.id;
    const items = shownResultId === undefined ? undefined : aiFeedbackItems[shownResultId];
    const loadRequested = shownResultId !== undefined && aiFeedbackLoadRequested[shownResultId] === true;
    const loadFailed = shownResultId !== undefined && aiFeedbackLoadFailed[shownResultId] === true;
    const repositoryUri = participation.repositoryUri;

    // A pending request times out at its deadline, a running result (still running at its deadline) 1 ms
    // after it, and no message announces either.
    useEffect(() => {
        if (wakeAt === Infinity) { return; }
        const timer = setTimeout(rerender, wakeAt - Date.now());
        return () => clearTimeout(timer);
    }, [wakeAt]);

    useEffect(() => {
        if (!visible || shownResultId === undefined || items !== undefined || loadRequested) { return; }
        markAiFeedbackLoadRequested(shownResultId);
        postCommand(vscodeApi, 'loadAiFeedback', { participationId, resultId: shownResultId, repositoryUri });
    }, [visible, shownResultId, items, loadRequested, participationId, repositoryUri, vscodeApi, markAiFeedbackLoadRequested]);

    if (!visible || exercise.id === undefined) { return null; }
    const exerciseId = exercise.id;

    const lostRequest = pendingUntil !== undefined && !pending;
    const running = pending || status.state === 'running';
    const dueDatePassed = participation.testRun !== true
        && exercise.dueDate !== undefined
        && Date.parse(exercise.dueDate) < Date.now();

    let disabledReason: string | undefined;
    if (!participation.submissions?.some((s) => s.submitted === true)) {
        disabledReason = 'Submit your code first.';
    } else if (running) {
        disabledReason = 'Generating AI feedback...';
    } else if (status.usedRequests >= AI_FEEDBACK_REQUEST_LIMIT) {
        disabledReason = `You have used all ${AI_FEEDBACK_REQUEST_LIMIT} requests.`;
    } else if (dueDatePassed) {
        disabledReason = 'The due date has passed.';
    }

    // A lost request is newer than any result, so it decides the line before an older failure.
    let stateLine: string | undefined;
    if (!running && (lostRequest || status.state === 'timedOut')) {
        stateLine = 'The last request took too long. Try again.';
    } else if (!running && status.state === 'failed') {
        stateLine = 'The last request failed. Try again.';
    }

    const handleRequest = () => {
        setAiFeedbackRequest(participationId, { pending: true, baselineResultId: status.latest?.id ?? 0, requestedAt: Date.now() });
        postCommand(vscodeApi, 'requestAiFeedback', { exerciseId, participationId });
    };

    const handleItem = (item: AiFeedbackItem) => {
        if (item.hasThread) {
            postCommand(vscodeApi, 'revealAiFeedback', { participationId, feedbackId: item.feedbackId });
            return;
        }
        setExpanded((current) => {
            const next = new Set(current);
            if (!next.delete(item.feedbackId)) { next.add(item.feedbackId); }
            return next;
        });
    };

    const score = status.latestSuccessful?.score;

    return (
        <section className={styles.section} aria-labelledby="ai-feedback-heading">
            <div className={styles.header}>
                <h3 id="ai-feedback-heading" className={styles.title}>AI feedback</h3>
                <span className={styles.notGraded}>not graded</span>
            </div>
            <Button variant="secondary" fullWidth disabled={disabledReason !== undefined} onClick={handleRequest}>
                Request AI feedback
            </Button>
            {disabledReason && <div className={styles.muted}>{disabledReason}</div>}
            <div className={styles.muted}>
                {status.usedRequests} of {AI_FEEDBACK_REQUEST_LIMIT} requests used
            </div>
            {stateLine && <div className={styles.stateLine}>{stateLine}</div>}
            {request?.error && !answered && (
                <div className={styles.error} role="alert">
                    <span>{request.error}</span>
                    {request.settingsPath && (
                        <Button
                            variant="link"
                            onClick={() => postCommand(vscodeApi, 'openWebsite', { path: request.settingsPath })}
                        >
                            Open Artemis settings
                        </Button>
                    )}
                </div>
            )}
            {status.latestSuccessful && (
                <>
                    {typeof score === 'number' && Number.isFinite(score) ? (
                        <div className={styles.scoreRow}>
                            <span className={styles.score}>{parseFloat(score.toFixed(1))} %</span>
                            <span className={styles.muted}>AI score</span>
                        </div>
                    ) : (
                        <div className={styles.ready}>AI feedback ready</div>
                    )}
                    <div className={styles.muted}>This score does not count toward your grade.</div>
                    {items === undefined && loadRequested && !loadFailed && (
                        <div className={styles.muted}>Loading AI feedback...</div>
                    )}
                    {loadFailed && shownResultId !== undefined && (
                        <div className={styles.error} role="alert">
                            <span>Could not load the AI feedback.</span>
                            <Button variant="link" onClick={() => retryAiFeedbackLoad(shownResultId)}>
                                Try again
                            </Button>
                        </div>
                    )}
                    {items && items.length > 0 && (
                        <ul className={styles.items}>
                            {items.map((item) => (
                                <li key={item.feedbackId}>
                                    <button
                                        type="button"
                                        className={clsx(styles.item, expanded.has(item.feedbackId) && styles.itemExpanded)}
                                        aria-expanded={item.hasThread ? undefined : expanded.has(item.feedbackId)}
                                        onClick={() => handleItem(item)}
                                    >
                                        <span className={styles.itemHead}>
                                            {item.severity && (
                                                <span className={clsx(styles.chip, styles[item.severity])}>
                                                    {SEVERITY_LABEL[item.severity]}
                                                </span>
                                            )}
                                            <span className={styles.itemTitle}>{item.title}</span>
                                        </span>
                                        {item.location && (
                                            <span className={styles.location}>{formatLocation(item.location)}</span>
                                        )}
                                    </button>
                                    {!item.hasThread && expanded.has(item.feedbackId) && (
                                        <div className={styles.detail}>{item.detail}</div>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                </>
            )}
        </section>
    );
}
