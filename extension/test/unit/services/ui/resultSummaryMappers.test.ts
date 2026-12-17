import * as assert from 'assert';

import { toFeedbackSummary } from '@extension/services/ui/resultSummaryMappers';

suite('toFeedbackSummary', () => {
    test('keeps reference, severity and hasLongFeedbackText', () => {
        const summary = toFeedbackSummary({
            id: 1,
            reference: 'file:src/A.java_line:3',
            severity: 'high',
            hasLongFeedbackText: true,
        });

        assert.strictEqual(summary.reference, 'file:src/A.java_line:3');
        assert.strictEqual(summary.severity, 'high');
        assert.strictEqual(summary.hasLongFeedbackText, true);
    });
});
