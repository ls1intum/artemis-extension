import * as vscode from 'vscode';

import { LogCategory, logger } from '@extension/services/loggingService';
import { normalizeServerUrl } from '@extension/services/session/identityKeys';
import { getTheiaEnvironment } from '@extension/theia/theiaEnvironment';
import { resolveServerUrl } from '@extension/utils';

/** Hides the Artemis views and shows "Update required" instead. See `contributes.views` in package.json. */
export const UPDATE_REQUIRED_KEY = 'iris:updateRequired';

const UPDATE_REQUIRED_VIEW = 'artemis.updateRequiredView';

/**
 * Blocks the Artemis views while the connected server asks for a newer extension.
 *
 * Remembered per server, so that a user with two servers can go on using the one
 * that accepts this version. An online IDE ships the extension and the user cannot
 * update it there, so nothing is blocked or recommended in it.
 */
export class ExtensionUpdateGate implements vscode.Disposable {
    private readonly _blockedServers = new Set<string>();
    private readonly _view: vscode.Disposable;

    constructor(private readonly _extensionId: string) {
        // VS Code shows the welcome content of a view only if the view has a provider without entries.
        this._view = vscode.window.registerTreeDataProvider(UPDATE_REQUIRED_VIEW, {
            getChildren: () => [],
            getTreeItem: () => new vscode.TreeItem(''),
        });
    }

    public require(serverUrl: string): void {
        if (getTheiaEnvironment().isTheia) {
            logger.warn(`${serverUrl} needs a newer version of this extension`, LogCategory.GENERAL);
            return;
        }
        this._blockedServers.add(serverUrl);
        this.refresh();
    }

    public async recommend(serverUrl: string): Promise<void> {
        if (getTheiaEnvironment().isTheia) {
            return;
        }
        const update = 'Show Update';
        const choice = await vscode.window.showInformationMessage(
            `${serverUrl} recommends a newer version of the Artemis extension.`,
            update,
        );
        if (choice === update) {
            await vscode.commands.executeCommand('extension.open', this._extensionId);
        }
    }

    /** Applies the state of the connected server. Call it when the server changes. */
    public refresh(): void {
        const server = normalizeServerUrl(resolveServerUrl());
        void vscode.commands.executeCommand('setContext', UPDATE_REQUIRED_KEY, server !== null && this._blockedServers.has(server));
    }

    public dispose(): void {
        this._view.dispose();
    }
}
