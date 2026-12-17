import * as vscode from 'vscode';

import type { AiFeedbackItem } from '@shared/messageContracts';
import type { AiFeedbackSeverity } from '@shared/utils/aiFeedback';

const LABEL = 'Artemis AI feedback';
const SEVERITY_LABEL: Record<AiFeedbackSeverity, string> = { high: 'High', medium: 'Medium', low: 'Low' };

/** The AI feedback items of one result as read-only comment threads in the workspace repository. */
export class AiFeedbackThreads implements vscode.Disposable {
    private readonly _controller = vscode.comments.createCommentController('artemis-ai-feedback', LABEL);
    private _threads = new Map<number, vscode.CommentThread>();
    /** Bumped by every show and clear, so a show that outlives either creates nothing. */
    private _version = 0;

    /** Replaces all threads. Returns the feedback ids that got a thread. */
    public async show(root: vscode.Uri, items: readonly AiFeedbackItem[]): Promise<Set<number>> {
        const version = ++this._version;
        const placed = await Promise.all(items.map(async (item) => ({ item, place: await this._place(root, item) })));
        if (version !== this._version) { return new Set(); }

        this._disposeThreads();
        for (const { item, place } of placed) {
            if (!place) { continue; }
            const thread = this._controller.createCommentThread(place.uri, place.range, [toComment(item)]);
            thread.canReply = false;
            thread.label = item.title;
            thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
            this._threads.set(item.feedbackId, thread);
        }
        return new Set(this._threads.keys());
    }

    public async reveal(feedbackId: number): Promise<boolean> {
        const thread = this._threads.get(feedbackId);
        if (!thread) { return false; }
        await vscode.window.showTextDocument(thread.uri, { selection: thread.range });
        thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
        return true;
    }

    public clear(): void {
        this._version++;
        this._disposeThreads();
    }

    public dispose(): void {
        this.clear();
        this._controller.dispose();
    }

    private _disposeThreads(): void {
        for (const thread of this._threads.values()) { thread.dispose(); }
        this._threads = new Map();
    }

    private async _place(root: vscode.Uri, item: AiFeedbackItem): Promise<{ uri: vscode.Uri; range: vscode.Range } | undefined> {
        const location = item.location;
        if (!location) { return undefined; }
        const uri = vscode.Uri.joinPath(root, location.path);
        // The path comes from the server; a `..` segment must not reach a file outside the repository.
        if (!uri.path.startsWith(`${root.path.replace(/\/$/, '')}/`)) { return undefined; }
        // Read, not opened: opening fires onDidOpenTextDocument, and the session recorder would
        // record a file open the student never made.
        let lines: string[];
        try {
            lines = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)).split(/\r?\n/);
        } catch {
            return undefined;
        }
        if (location.startLine >= lines.length) { return undefined; }
        const endLine = Math.min(location.endLine, lines.length - 1);
        return { uri, range: new vscode.Range(location.startLine, 0, endLine, lines[endLine].length) };
    }
}

function toComment(item: AiFeedbackItem): vscode.Comment {
    const parts = [`**${item.title}**`, item.detail];
    if (item.severity) { parts.unshift(`**${SEVERITY_LABEL[item.severity]}**`); }
    return {
        author: { name: LABEL },
        body: new vscode.MarkdownString(parts.join('\n\n')),
        mode: vscode.CommentMode.Preview,
    };
}
