import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ExtensionMsg } from '@shared/messageContracts';

import { dispatchExtensionMessage } from '@test/react/__helpers__/vscodeApi';
import { useWebSocketUpdates } from '@webview/hooks/useWebSocketUpdates';
import { useExerciseDetailStore } from '@webview/stores/useExerciseDetailStore';

describe('useWebSocketUpdates', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('routes an athenaResult update to upsertAthenaResult', () => {
		const upsertAthenaResult = vi.fn();
		const updateBuildStatus = vi.fn();
		useExerciseDetailStore.setState({ upsertAthenaResult, updateBuildStatus });
		renderHook(() => useWebSocketUpdates());
		const data = { id: 11, participationId: 5, assessmentType: 'AUTOMATIC_ATHENA' };

		act(() => {
			dispatchExtensionMessage({ type: ExtensionMsg.WebsocketUpdate, updateType: 'athenaResult', data });
			vi.advanceTimersByTime(1000);
		});

		expect(upsertAthenaResult).toHaveBeenCalledWith(data);
		expect(updateBuildStatus).not.toHaveBeenCalled();
	});
});
