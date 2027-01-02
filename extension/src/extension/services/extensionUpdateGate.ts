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
        // VS Code keeps the key when only the extensions are restarted, which is how an update is finished.
        this.refresh();
    }

    public require(serverUrl: string): void {
        if (getTheiaEnvironment().isTheia) {
            logger.warn(`${serverUrl} needs a newer version of this extension`, LogCategory.GENERAL);
            return;
        }
        this._blockedServers.add(serverUrl);
        this.refresh();
        if (this._isBlocked()) {
            // Also as a message: the sidebar may be closed, and the Iris chat disappears without a word.
            void this._offerUpdate(`${serverUrl} needs a newer version of the Artemis extension.`);
        }
    }

    public async recommend(serverUrl: string): Promise<void> {
        if (getTheiaEnvironment().isTheia) {
            return;
        }
        await this._offerUpdate(`${serverUrl} recommends a newer version of the Artemis extension.`);
    }

    /** Shows the update view if it replaces the other views. Returns whether it does. */
    public reveal(): boolean {
        const blocked = this._isBlocked();
        if (blocked) {
            void vscode.commands.executeCommand(`${UPDATE_REQUIRED_VIEW}.focus`);
        }
        return blocked;
    }

    /** Applies the state of the connected server. Call it when the server changes. */
    public refresh(): void {
        void vscode.commands.executeCommand('setContext', UPDATE_REQUIRED_KEY, this._isBlocked());
    }

    private _isBlocked(): boolean {
        const server = normalizeServerUrl(resolveServerUrl());
        return server !== null && this._blockedServers.has(server);
    }

    private async _offerUpdate(message: string): Promise<void> {
        const update = 'Show Update';
        if (await vscode.window.showInformationMessage(message, update) === update) {
            await vscode.commands.executeCommand('extension.open', this._extensionId);
        }
    }

    public dispose(): void {
        this._view.dispose();
    }
}
