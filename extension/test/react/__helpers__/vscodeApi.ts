import { vi } from 'vitest';

import type { VsCodeApi } from '@shared/messageContracts';

/** A mock VS Code API whose members are Vitest spies. */
export function createMockVsCodeApi(overrides?: Partial<VsCodeApi>): VsCodeApi {
	return {
		postMessage: vi.fn(),
		getState: vi.fn(() => undefined),
		setState: vi.fn(),
		...overrides,
	};
}

/**
 * Dispatches a window message event, the way the extension host reaches the webview.
 *
 * `unknown`, because tests also send messages the contract forbids. A union with
 * `Record<string, unknown>` would not keep them compiling: whether TypeScript checks an
 * object literal against the matching `ExtensionToWebviewMessage` member depends on a
 * size heuristic over that union, so adding a message can turn such calls into errors.
 */
export function dispatchExtensionMessage(message: unknown): void {
	const messageEvent = new MessageEvent('message', { data: message });
	window.dispatchEvent(messageEvent);
}

/** Convenience accessor for the postMessage spy's calls. */
export function getPostMessageCalls(vscodeApi: VsCodeApi): unknown[][] {
	return (vscodeApi.postMessage as ReturnType<typeof vi.fn>).mock.calls;
}
