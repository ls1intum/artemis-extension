import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiFeedbackItem, VsCodeApi } from '@shared/messageContracts';
import type { ExerciseDetail, ParticipationSummary, ResultSummary } from '@shared/types/apiResponses';

import { renderWithProviders } from '@test/react/__helpers__/renderWithProviders';
import { createMockVsCodeApi, getPostMessageCalls } from '@test/react/__helpers__/vscodeApi';
import { AiFeedbackSection } from '@webview/components/exercise/AiFeedbackSection';
import { useExerciseDetailStore } from '@webview/stores/useExerciseDetailStore';

const NOW = Date.parse('2026-12-17T10:00:00Z');
const IN_FIVE_MINUTES = '2026-12-17T10:05:00Z';

function makeExercise(overrides: Partial<ExerciseDetail> = {}): ExerciseDetail {
    return {
        id: 42,
        type: 'programming',
        assessmentType: 'SEMI_AUTOMATIC',
        dueDate: '2026-12-20T00:00:00Z',
        course: { id: 1, athenaFormativeFeedbackEnabled: true },
        ...overrides,
    };
}

function makeParticipation(overrides: Partial<ParticipationSummary> = {}): ParticipationSummary {
    return {
        id: 99,
        repositoryUri: 'https://git.example.com/repo',
        submissions: [{ id: 1, submitted: true }],
        ...overrides,
    };
}

function athena(overrides: Partial<ResultSummary>): ResultSummary {
    return { participationId: 99, assessmentType: 'AUTOMATIC_ATHENA', ...overrides };
}

function item(overrides: Partial<AiFeedbackItem>): AiFeedbackItem {
    return { feedbackId: 1, title: 'Title', detail: 'Detail', hasThread: false, ...overrides };
}

function renderSection(opts: {
    exercise?: ExerciseDetail;
    participation?: ParticipationSummary;
    results?: ResultSummary[];
    vscodeApi?: VsCodeApi;
} = {}) {
    const vscodeApi = opts.vscodeApi ?? createMockVsCodeApi();
    return renderWithProviders(
        <AiFeedbackSection
            vscodeApi={vscodeApi}
            exercise={opts.exercise ?? makeExercise()}
            participation={opts.participation ?? makeParticipation()}
            results={opts.results}
        />,
        { vscodeApi },
    );
}

function commands(vscodeApi: VsCodeApi, command: string): unknown[] {
    return getPostMessageCalls(vscodeApi)
        .map(([message]) => message as { command?: string; payload?: unknown })
        .filter((message) => message.command === command)
        .map((message) => message.payload);
}

const requestButton = () => screen.getByRole('button', { name: 'Request AI feedback' });

describe('AiFeedbackSection', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('visibility', () => {
        it('shows the section for a semi-automatic programming exercise with Athena enabled', () => {
            renderSection();
            expect(screen.getByRole('heading', { name: 'AI feedback' })).toBeInTheDocument();
            expect(screen.getByText('not graded')).toBeInTheDocument();
        });

        it.each([
            ['a non-programming exercise', makeExercise({ type: 'text' })],
            ['an automatic exercise', makeExercise({ assessmentType: 'AUTOMATIC' })],
            ['a course without Athena', makeExercise({ course: { id: 1, athenaFormativeFeedbackEnabled: false } })],
            ['a course without the flag', makeExercise({ course: { id: 1 } })],
        ])('hides the section for %s', (_label, exercise) => {
            const { container } = renderSection({ exercise });
            expect(container).toBeEmptyDOMElement();
        });

        it('hides the section once the server reported AI feedback as unavailable', () => {
            useExerciseDetailStore.getState().setAiFeedbackRequest(99, { pending: false, baselineResultId: 0, unavailable: true });
            const { container } = renderSection();
            expect(container).toBeEmptyDOMElement();
        });
    });

    describe('request button', () => {
        it('is enabled with a submitted submission and shows the counter', () => {
            renderSection({ results: [athena({ id: 5, successful: true }), athena({ id: 6, successful: false })] });
            expect(requestButton()).toBeEnabled();
            expect(screen.getByText('1 of 10 requests used')).toBeInTheDocument();
        });

        it('is disabled without a submitted submission', () => {
            renderSection({ participation: makeParticipation({ submissions: [{ id: 1 }] }) });
            expect(requestButton()).toBeDisabled();
            expect(screen.getByText('Submit your code first.')).toBeInTheDocument();
        });

        it('is disabled while a request runs', () => {
            renderSection({ results: [athena({ id: 5, completionDate: IN_FIVE_MINUTES })] });
            expect(requestButton()).toBeDisabled();
            expect(screen.getByText('Generating AI feedback...')).toBeInTheDocument();
        });

        it('is disabled while a request is pending', () => {
            useExerciseDetailStore.getState().setAiFeedbackRequest(99, { pending: true, baselineResultId: 0, requestedAt: NOW });
            renderSection();
            expect(requestButton()).toBeDisabled();
            expect(screen.getByText('Generating AI feedback...')).toBeInTheDocument();
        });

        it('is disabled after 10 successful requests', () => {
            const results = Array.from({ length: 10 }, (_, i) => athena({ id: i + 1, successful: true }));
            renderSection({ results });
            expect(requestButton()).toBeDisabled();
            expect(screen.getByText('You have used all 10 requests.')).toBeInTheDocument();
            expect(screen.getByText('10 of 10 requests used')).toBeInTheDocument();
        });

        it('is disabled for a graded participation after the due date', () => {
            renderSection({ exercise: makeExercise({ dueDate: '2026-12-16T00:00:00Z' }) });
            expect(requestButton()).toBeDisabled();
            expect(screen.getByText('The due date has passed.')).toBeInTheDocument();
        });

        it('stays enabled for a practice participation after the due date', () => {
            renderSection({
                exercise: makeExercise({ dueDate: '2026-12-16T00:00:00Z' }),
                participation: makeParticipation({ testRun: true }),
            });
            expect(requestButton()).toBeEnabled();
            expect(screen.queryByText('The due date has passed.')).not.toBeInTheDocument();
        });
    });

    describe('requesting', () => {
        it('stores the pending request with the latest Athena id as baseline, then posts the command', () => {
            const { vscodeApi } = renderSection({
                results: [athena({ id: 7, successful: true }), athena({ id: 3, successful: false })],
            });
            fireEvent.click(requestButton());
            expect(useExerciseDetailStore.getState().aiFeedbackRequest[99]).toEqual({ pending: true, baselineResultId: 7, requestedAt: NOW });
            expect(commands(vscodeApi, 'requestAiFeedback')).toEqual([{ exerciseId: 42, participationId: 99 }]);
            expect(requestButton()).toBeDisabled();
            expect(screen.getByText('Generating AI feedback...')).toBeInTheDocument();
        });

        it('uses 0 as baseline without any Athena result', () => {
            renderSection();
            fireEvent.click(requestButton());
            expect(useExerciseDetailStore.getState().aiFeedbackRequest[99]?.baselineResultId).toBe(0);
        });

        it('clears an earlier error on a new request', () => {
            useExerciseDetailStore.getState().setAiFeedbackRequest(99, { pending: false, baselineResultId: 0, error: 'Nope.' });
            renderSection();
            fireEvent.click(requestButton());
            expect(screen.queryByText('Nope.')).not.toBeInTheDocument();
        });

        it('counts as running once the placeholder arrived, whether before or after the accepted reply', () => {
            useExerciseDetailStore.getState().setAiFeedbackRequest(99, { pending: true, baselineResultId: 7, requestedAt: NOW });
            renderSection({ results: [athena({ id: 7, successful: true }), athena({ id: 8, completionDate: IN_FIVE_MINUTES })] });
            expect(requestButton()).toBeDisabled();
            expect(screen.getByText('Generating AI feedback...')).toBeInTheDocument();
        });

        it('no longer counts as running once a result above the baseline is final', () => {
            useExerciseDetailStore.getState().setAiFeedbackRequest(99, { pending: true, baselineResultId: 7, requestedAt: NOW });
            renderSection({ results: [athena({ id: 7, successful: true }), athena({ id: 8, successful: true })] });
            expect(requestButton()).toBeEnabled();
            expect(screen.queryByText('Generating AI feedback...')).not.toBeInTheDocument();
        });

        it('shows the message of a failed request', () => {
            useExerciseDetailStore.getState().setAiFeedbackRequest(99, { pending: false, baselineResultId: 0, error: 'Something broke.' });
            renderSection();
            expect(screen.getByText('Something broke.')).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'Open Artemis settings' })).not.toBeInTheDocument();
            expect(requestButton()).toBeEnabled();
        });

        it('hides the error once a newer Athena result arrived', () => {
            useExerciseDetailStore.getState().setAiFeedbackRequest(99, { pending: false, baselineResultId: 7, error: 'Something broke.' });
            renderSection({ results: [athena({ id: 7, successful: true }), athena({ id: 8, successful: true, score: 50 })] });
            expect(screen.queryByText('Something broke.')).not.toBeInTheDocument();
            expect(screen.getByText('50 %')).toBeInTheDocument();
        });

        it('ends a pending request with the timed-out line when no Athena result arrives within 5 minutes', () => {
            useExerciseDetailStore.getState().setAiFeedbackRequest(99, { pending: true, baselineResultId: 7, requestedAt: NOW });
            renderSection({ results: [athena({ id: 7, successful: true })] });
            expect(requestButton()).toBeDisabled();
            act(() => {
                vi.advanceTimersByTime(5 * 60 * 1000 - 1);
            });
            expect(screen.getByText('Generating AI feedback...')).toBeInTheDocument();
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(requestButton()).toBeEnabled();
            expect(screen.queryByText('Generating AI feedback...')).not.toBeInTheDocument();
            expect(screen.getByText('The last request took too long. Try again.')).toBeInTheDocument();
        });

        it('links to the Artemis settings when the failure names them', () => {
            useExerciseDetailStore.getState().setAiFeedbackRequest(99, {
                pending: false, baselineResultId: 0, error: 'Make your AI choice.', settingsPath: '/user-settings/ide',
            });
            const { vscodeApi } = renderSection();
            fireEvent.click(screen.getByRole('button', { name: 'Open Artemis settings' }));
            expect(commands(vscodeApi, 'openWebsite')).toEqual([{ path: '/user-settings/ide' }]);
        });
    });

    describe('state line', () => {
        it('reports a failed last request', () => {
            renderSection({ results: [athena({ id: 1, successful: true }), athena({ id: 2, successful: false })] });
            expect(screen.getByText('The last request failed. Try again.')).toBeInTheDocument();
        });

        it('reports a timed-out last request', () => {
            renderSection({ results: [athena({ id: 2, completionDate: '2026-12-17T09:59:00Z' })] });
            expect(screen.getByText('The last request took too long. Try again.')).toBeInTheDocument();
            expect(requestButton()).toBeEnabled();
        });

        it('reports a lost request as too long even after an older failed result', () => {
            useExerciseDetailStore.getState().setAiFeedbackRequest(99, { pending: true, baselineResultId: 2, requestedAt: NOW - 5 * 60 * 1000 });
            renderSection({ results: [athena({ id: 2, successful: false })] });
            expect(screen.getByText('The last request took too long. Try again.')).toBeInTheDocument();
            expect(screen.queryByText('The last request failed. Try again.')).not.toBeInTheDocument();
        });

        it('hides the old failure while a new request is pending', () => {
            useExerciseDetailStore.getState().setAiFeedbackRequest(99, { pending: true, baselineResultId: 2, requestedAt: NOW });
            renderSection({ results: [athena({ id: 2, successful: false })] });
            expect(screen.queryByText('The last request failed. Try again.')).not.toBeInTheDocument();
        });

        it('switches from running to timed out when the deadline passes, without a message', () => {
            renderSection({ results: [athena({ id: 2, completionDate: IN_FIVE_MINUTES })] });
            expect(screen.getByText('Generating AI feedback...')).toBeInTheDocument();
            act(() => {
                vi.advanceTimersByTime(5 * 60 * 1000);
            });
            expect(screen.getByText('Generating AI feedback...')).toBeInTheDocument();
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(screen.queryByText('Generating AI feedback...')).not.toBeInTheDocument();
            expect(screen.getByText('The last request took too long. Try again.')).toBeInTheDocument();
        });
    });

    describe('result', () => {
        it('shows the AI score in a ring next to the counter', () => {
            const { container } = renderSection({ results: [athena({ id: 5, successful: true, score: 40 })] });
            const length = 2 * Math.PI * 24;
            expect(container.querySelector('circle[stroke-dasharray]')).toHaveAttribute('stroke-dasharray', `${0.4 * length} ${length}`);
            expect(screen.getByText('not graded')).toBeInTheDocument();
            expect(screen.getByText('40 %')).toBeInTheDocument();
            expect(screen.getByText('AI score')).toBeInTheDocument();
            expect(screen.getByText('1 of 10 requests used')).toBeInTheDocument();
        });

        it('says the feedback is ready when the result has no score', () => {
            renderSection({ results: [athena({ id: 5, successful: true })] });
            expect(screen.getByText('AI feedback ready')).toBeInTheDocument();
            expect(screen.queryByText('AI score')).not.toBeInTheDocument();
        });

        it('keeps the earlier successful result next to a later failure', () => {
            renderSection({ results: [athena({ id: 5, successful: true, score: 60 }), athena({ id: 6, successful: false })] });
            expect(screen.getByText('60 %')).toBeInTheDocument();
            expect(screen.getByText('The last request failed. Try again.')).toBeInTheDocument();
        });

        it('shows no result without a successful request', () => {
            renderSection({ results: [athena({ id: 6, successful: false, score: 10 })] });
            expect(screen.queryByText('10 %')).not.toBeInTheDocument();
            expect(screen.queryByText('AI feedback ready')).not.toBeInTheDocument();
        });

        it('loads the items of the shown result once', () => {
            const { vscodeApi, rerender } = renderSection({ results: [athena({ id: 5, successful: true })] });
            rerender(
                <AiFeedbackSection
                    vscodeApi={vscodeApi}
                    exercise={makeExercise()}
                    participation={makeParticipation()}
                    results={[athena({ id: 5, successful: true, score: 1 })]}
                />,
            );
            expect(commands(vscodeApi, 'loadAiFeedback')).toEqual([
                { participationId: 99, resultId: 5, repositoryUri: 'https://git.example.com/repo' },
            ]);
        });

        it('says the items are loading while the load is unanswered', () => {
            renderSection({ results: [athena({ id: 5, successful: true })] });
            expect(screen.getByText('Loading AI feedback...')).toBeInTheDocument();
            act(() => {
                useExerciseDetailStore.getState().setAiFeedbackItems(5, []);
            });
            expect(screen.queryByText('Loading AI feedback...')).not.toBeInTheDocument();
        });

        it('reports a failed load and loads again on Try again', () => {
            const { vscodeApi } = renderSection({ results: [athena({ id: 5, successful: true })] });
            act(() => {
                useExerciseDetailStore.getState().markAiFeedbackLoadFailed(5);
            });
            expect(screen.getByText('Could not load the AI feedback.')).toBeInTheDocument();
            expect(screen.queryByText('Loading AI feedback...')).not.toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
            expect(commands(vscodeApi, 'loadAiFeedback')).toEqual([
                { participationId: 99, resultId: 5, repositoryUri: 'https://git.example.com/repo' },
                { participationId: 99, resultId: 5, repositoryUri: 'https://git.example.com/repo' },
            ]);
            expect(screen.queryByText('Could not load the AI feedback.')).not.toBeInTheDocument();
            expect(screen.getByText('Loading AI feedback...')).toBeInTheDocument();
        });

        it('ignores a failed load of another result', () => {
            renderSection({ results: [athena({ id: 5, successful: true })] });
            act(() => {
                useExerciseDetailStore.getState().markAiFeedbackLoadFailed(4);
            });
            expect(screen.queryByText('Could not load the AI feedback.')).not.toBeInTheDocument();
            expect(screen.getByText('Loading AI feedback...')).toBeInTheDocument();
        });

        it('does not load items that are cached', () => {
            useExerciseDetailStore.getState().setAiFeedbackItems(5, []);
            const { vscodeApi } = renderSection({ results: [athena({ id: 5, successful: true })] });
            expect(commands(vscodeApi, 'loadAiFeedback')).toEqual([]);
        });

        it('lists the items in the given order with severity, title and 1-based location', () => {
            useExerciseDetailStore.getState().setAiFeedbackItems(5, [
                item({ feedbackId: 1, severity: 'high', title: 'The swap loses a value', location: { path: 'src/BubbleSort.java', startLine: 15, endLine: 16 } }),
                item({ feedbackId: 2, severity: 'medium', title: 'Inner loop compares again', location: { path: 'src/BubbleSort.java', startLine: 13, endLine: 13 } }),
                item({ feedbackId: 3, severity: 'low', title: 'Comment is vague' }),
                item({ feedbackId: 4, title: 'General remark' }),
            ]);
            renderSection({ results: [athena({ id: 5, successful: true })] });
            const items = screen.getAllByRole('listitem');
            expect(items.map((li) => li.textContent)).toEqual([
                'The swap loses a valueBubbleSort.java, lines 16-17',
                'Inner loop compares againBubbleSort.java, line 14',
                'Comment is vague',
                'General remark',
            ]);
            expect(items.map((li) => li.querySelector('[aria-label]')?.getAttribute('aria-label') ?? null))
                .toEqual(['High', 'Medium', 'Low', null]);
            expect(screen.getByText('BubbleSort.java, lines 16-17')).toHaveAttribute('title', 'src/BubbleSort.java');
            expect(screen.getByText('4 hints')).toBeInTheDocument();
        });

        it('leads a whole-file item with its detail and names the file', () => {
            useExerciseDetailStore.getState().setAiFeedbackItems(5, [
                item({ feedbackId: 1, title: 'File src/Client.java', detail: 'Move the parsing out of main.\nIt is hard to test there.' }),
            ]);
            renderSection({ results: [athena({ id: 5, successful: true })] });
            expect(screen.getByRole('listitem').textContent).toBe('Move the parsing out of main.Client.java, whole file');
        });

        it('names no location for a path outside the repository', () => {
            useExerciseDetailStore.getState().setAiFeedbackItems(5, [
                item({ feedbackId: 1, title: 'Up', location: { path: '../../etc/hosts', startLine: 0, endLine: 0 } }),
                item({ feedbackId: 2, title: 'Rooted', location: { path: '/etc/hosts', startLine: 0, endLine: 0 } }),
                item({ feedbackId: 3, title: 'Drive', location: { path: 'C:/hosts', startLine: 0, endLine: 0 } }),
                item({ feedbackId: 4, title: 'File ../../etc/hosts', detail: 'Whole file outside' }),
            ]);
            renderSection({ results: [athena({ id: 5, successful: true })] });
            expect(screen.getAllByRole('listitem').map((li) => li.textContent))
                .toEqual(['Up', 'Rooted', 'Drive', 'File ../../etc/hosts']);
        });

        it('reveals the thread of an item that has one', () => {
            useExerciseDetailStore.getState().setAiFeedbackItems(5, [
                item({ feedbackId: 11, title: 'Has thread', detail: 'Thread detail', hasThread: true, location: { path: 'A.java', startLine: 0, endLine: 0 } }),
            ]);
            const { vscodeApi } = renderSection({ results: [athena({ id: 5, successful: true })] });
            fireEvent.click(screen.getByRole('button', { name: /Has thread/ }));
            expect(commands(vscodeApi, 'revealAiFeedback')).toEqual([{ participationId: 99, feedbackId: 11 }]);
            expect(screen.queryByText('Thread detail')).not.toBeInTheDocument();
        });

        it('toggles the detail inline for an item without a thread', () => {
            useExerciseDetailStore.getState().setAiFeedbackItems(5, [
                item({ feedbackId: 12, title: 'No thread', detail: 'Inline detail' }),
            ]);
            const { vscodeApi } = renderSection({ results: [athena({ id: 5, successful: true })] });
            const button = screen.getByRole('button', { name: /No thread/ });
            fireEvent.click(button);
            expect(screen.getByText('Inline detail')).toBeInTheDocument();
            expect(button).toHaveAttribute('aria-expanded', 'true');
            fireEvent.click(button);
            expect(screen.queryByText('Inline detail')).not.toBeInTheDocument();
            expect(commands(vscodeApi, 'revealAiFeedback')).toEqual([]);
        });
    });
});
