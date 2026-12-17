import clsx from 'clsx';
import type { LucideIcon } from 'lucide-react';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right';
import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right';
import CircleX from 'lucide-react/dist/esm/icons/circle-x';
import Info from 'lucide-react/dist/esm/icons/info';
import LoaderCircle from 'lucide-react/dist/esm/icons/loader-circle';
import Sparkles from 'lucide-react/dist/esm/icons/sparkles';
import TriangleAlert from 'lucide-react/dist/esm/icons/triangle-alert';
import { useEffect, useReducer, useState } from 'react';

import { type AiFeedbackItem, postCommand, type VsCodeApi } from '@shared/messageContracts';
import type { ExerciseDetail, ParticipationSummary, ResultSummary } from '@shared/types/apiResponses';
import {
    AI_FEEDBACK_REQUEST_LIMIT,
    type AiFeedbackSeverity,
    deriveAiFeedbackStatus,
    isRepositoryRelativePath,
    wholeFilePath,
} from '@shared/utils/aiFeedback';

import { Button } from '@webview/components/Button';
import { useExerciseDetailStore } from '@webview/stores/useExerciseDetailStore';

import styles from './AiFeedbackSection.module.css';

/** The window Artemis gives an Athena placeholder before it counts as lost. */
const REQUEST_WINDOW_MS = 5 * 60 * 1000;

const SEVERITIES: readonly AiFeedbackSeverity[] = ['high', 'medium', 'low'];
const SEVERITY_LABEL: Record<AiFeedbackSeverity, string> = { high: 'High', medium: 'Medium', low: 'Low' };
const SEVERITY_ICON: Record<AiFeedbackSeverity, LucideIcon> = { high: CircleX, medium: TriangleAlert, low: Info };
const RING_RADIUS = 24;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

interface AiFeedbackSectionProps {
    vscodeApi: VsCodeApi;
    exercise: ExerciseDetail;
    participation: ParticipationSummary;
    /** The Athena results of `participation`. */
    results: ResultSummary[] | undefined;
}

function fileName(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
}

/** What a row shows. `location` lines are 0-based and shown 1-based. */
function describeItem(item: AiFeedbackItem): { title: string; where?: string; fullPath?: string } {
    const { location } = item;
    if (location && !isRepositoryRelativePath(location.path)) { return { title: item.title }; }
    if (location) {
        const { path, startLine, endLine } = location;
        const lines = endLine > startLine ? `lines ${startLine + 1}-${endLine + 1}` : `line ${startLine + 1}`;
        return { title: item.title, where: `${fileName(path)}, ${lines}`, fullPath: path };
    }
    const path = wholeFilePath(item.title);
    if (path === undefined || !isRepositoryRelativePath(path)) { return { title: item.title }; }
    // The title only names the file, so the row leads with the start of the detail.
    return { title: item.detail.split('\n', 1)[0] || item.title, where: `${fileName(path)}, whole file`, fullPath: path };
}

function ScoreRing({ score }: { score: number }) {
    const filled = (Math.min(Math.max(score, 0), 100) / 100) * RING_LENGTH;
    return (
        <span className={styles.ring}>
            <svg width="60" height="60" viewBox="0 0 60 60" aria-hidden="true">
                <circle className={styles.ringTrack} cx="30" cy="30" r={RING_RADIUS} />
                <circle
                    className={styles.ringValue}
                    cx="30"
                    cy="30"
                    r={RING_RADIUS}
                    strokeDasharray={`${filled} ${RING_LENGTH}`}
                    transform="rotate(-90 30 30)"
                />
            </svg>
            <span className={styles.ringLabel}>{parseFloat(score.toFixed(1))} %</span>
        </span>
    );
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
    const counter = `${status.usedRequests} of ${AI_FEEDBACK_REQUEST_LIMIT} requests used`;
    const severityCounts = SEVERITIES
        .map((severity) => ({ severity, count: (items ?? []).filter((i) => i.severity === severity).length }))
        .filter(({ count }) => count > 0);

    return (
        <section className={styles.section} aria-labelledby="ai-feedback-heading">
            <div className={styles.header}>
                <h3 id="ai-feedback-heading" className={styles.title}>AI feedback</h3>
                <span className={styles.notGraded}>not graded</span>
            </div>
            {status.latestSuccessful && (
                <div className={styles.scoreRow}>
                    {typeof score === 'number' && Number.isFinite(score) && <ScoreRing score={score} />}
                    <div className={styles.scoreText}>
                        <span className={styles.strong}>
                            {typeof score === 'number' && Number.isFinite(score) ? 'AI score' : 'AI feedback ready'}
                        </span>
                        <span className={styles.muted}>{counter}</span>
                    </div>
                </div>
            )}
            <Button
                variant="secondary"
                fullWidth
                disabled={disabledReason !== undefined}
                onClick={handleRequest}
                icon={running ? <span className={styles.spin}><LoaderCircle size={14} /></span> : <Sparkles size={14} />}
            >
                Request AI feedback
            </Button>
            {running ? (
                <div className={styles.noteStack}>
                    <span>Generating AI feedback...</span>
                    <span>You can keep working. The hints appear here and in your code.</span>
                </div>
            ) : disabledReason && (
                <div className={styles.note}><Info size={14} aria-hidden="true" /><span>{disabledReason}</span></div>
            )}
            {!status.latestSuccessful && <div className={styles.muted}>{counter}</div>}
            {stateLine && (
                <div className={styles.alert}><CircleX size={14} aria-hidden="true" /><span>{stateLine}</span></div>
            )}
            {request?.error && !answered && (
                <div className={styles.alert} role="alert">
                    <CircleX size={14} aria-hidden="true" />
                    <span className={styles.alertBody}>
                        <span>{request.error}</span>
                        {request.settingsPath && (
                            <Button
                                variant="link"
                                onClick={() => postCommand(vscodeApi, 'openWebsite', { path: request.settingsPath })}
                            >
                                Open Artemis settings
                            </Button>
                        )}
                    </span>
                </div>
            )}
            {status.latestSuccessful && (
                <>
                    {items === undefined && loadRequested && !loadFailed && (
                        <div className={styles.muted}>Loading AI feedback...</div>
                    )}
                    {loadFailed && shownResultId !== undefined && (
                        <div className={styles.alert} role="alert">
                            <CircleX size={14} aria-hidden="true" />
                            <span className={styles.alertBody}>
                                <span>Could not load the AI feedback.</span>
                                <Button variant="link" onClick={() => retryAiFeedbackLoad(shownResultId)}>
                                    Try again
                                </Button>
                            </span>
                        </div>
                    )}
                    {items && items.length > 0 && (
                        <>
                            <div className={styles.listHeader}>
                                <span className={styles.listTitle}>{items.length === 1 ? '1 hint' : `${items.length} hints`}</span>
                                <span className={styles.counts}>
                                    {severityCounts.map(({ severity, count }) => {
                                        const Icon = SEVERITY_ICON[severity];
                                        return (
                                            <span key={severity} className={styles.count} title={SEVERITY_LABEL[severity]}>
                                                <Icon size={13} className={styles[severity]} aria-label={SEVERITY_LABEL[severity]} />
                                                {count}
                                            </span>
                                        );
                                    })}
                                </span>
                            </div>
                            <ul className={styles.items}>
                                {items.map((item) => {
                                    const { title, where, fullPath } = describeItem(item);
                                    const isExpanded = expanded.has(item.feedbackId);
                                    const Icon = item.severity ? SEVERITY_ICON[item.severity] : undefined;
                                    let Trail = isExpanded ? ChevronDown : ChevronRight;
                                    if (item.hasThread) { Trail = ArrowRight; }
                                    return (
                                        <li key={item.feedbackId}>
                                            <button
                                                type="button"
                                                className={clsx(styles.item, isExpanded && styles.itemExpanded)}
                                                aria-expanded={item.hasThread ? undefined : isExpanded}
                                                onClick={() => handleItem(item)}
                                            >
                                                <span className={styles.itemIcon}>
                                                    {Icon && item.severity && (
                                                        <Icon size={16} className={styles[item.severity]} aria-label={SEVERITY_LABEL[item.severity]} />
                                                    )}
                                                </span>
                                                <span className={styles.itemBody}>
                                                    <span className={styles.itemTitle} title={title}>{title}</span>
                                                    {where && <span className={styles.location} title={fullPath}>{where}</span>}
                                                </span>
                                                <Trail size={14} className={styles.itemTrail} aria-hidden="true" />
                                            </button>
                                            {!item.hasThread && isExpanded && (
                                                <div className={styles.detail}>{item.detail}</div>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        </>
                    )}
                </>
            )}
        </section>
    );
}
