import clsx from 'clsx';

import type { SolutionChoice as SolutionChoiceValue } from '@shared/messageContracts';

import styles from './SolutionChoice.module.css';

/** The labels of the web client (`artemisApp.iris.solutionChoice`). */
const SOLUTION_CHOICE_LABELS: Record<SolutionChoiceValue, string> = {
    TRY_MYSELF: 'Try it myself with help',
    SHOW_SOLUTION: 'Show me the complete solution',
    SUMMARIZE: "Yes, I'll summarize it",
    SKIP_SUMMARY: 'No thanks',
};

interface SolutionChoiceProps {
    /** The buttons in order; the first one is the suggested choice. */
    choices: SolutionChoiceValue[];
    /** The choice the offer was answered with, if it was answered by one of its buttons. */
    selected?: SolutionChoiceValue;
    /** Every button is inert, e.g. while Iris answers or once the offer is no longer the latest. */
    disabled: boolean;
    onChoose: (choice: SolutionChoiceValue) => void;
}

/**
 * The buttons of an Iris solution offer, the counterpart of the web client's
 * `IrisSolutionChoiceComponent`. Once chosen, only the chosen button remains.
 */
export function SolutionChoice({ choices, selected, disabled, onChoose }: SolutionChoiceProps) {
    const shown = selected === undefined ? choices : [selected];
    return (
        <div className={styles.choices} data-testid="iris-solution-choice">
            {shown.map((choice, index) => (
                <button
                    key={choice}
                    type="button"
                    className={clsx(styles.choice, index === 0 ? styles.solid : styles.outlined)}
                    data-testid={`iris-choice-${choice}`}
                    disabled={disabled || selected !== undefined}
                    aria-pressed={selected === choice}
                    onClick={() => onChoose(choice)}
                >
                    {SOLUTION_CHOICE_LABELS[choice]}
                </button>
            ))}
        </div>
    );
}
