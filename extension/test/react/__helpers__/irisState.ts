import type { ExtMsg } from '@shared/messageContracts';

type IrisStateSnapshot = ExtMsg<'updateIrisState'>['state'];

/**
 * A complete `updateIrisState` snapshot. The defaults are the host's snapshot
 * without an open conversation (`NO_CONVERSATION` in `chatViewStatePresenter`),
 * with detection settled so it stays out of the way of tests about other fields.
 */
export const makeIrisState = (overrides: Partial<IrisStateSnapshot> = {}): IrisStateSnapshot => ({
	exercises: [],
	courses: [],
	courseId: undefined,
	courseTitle: undefined,
	currentSessionId: undefined,
	conversationTitle: undefined,
	displayMessageCount: 0,
	committedContext: undefined,
	pendingContext: undefined,
	contentState: 'unknown',
	sendInFlight: false,
	navigationInFlight: false,
	conversations: [],
	workspaceExerciseId: undefined,
	detectionState: 'settled',
	coursesUnavailable: false,
	...overrides,
});
