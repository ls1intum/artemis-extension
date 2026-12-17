import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

import type { AiFeedbackItem } from '@shared/messageContracts';
import type { AiFeedbackSeverity } from '@shared/utils/aiFeedback';

const LABEL = 'Artemis AI feedback';
const SEVERITY_LABEL: Record<AiFeedbackSeverity, string> = { high: 'High', medium: 'Medium', low: 'Low' };
/**
 * Schemes whose paths node `fs` on the extension host reaches. In a remote window (WSL, SSH,
 * container) the extension host runs on the remote machine and workspace URIs use `vscode-remote`.
 */
const FS_SCHEMES: ReadonlySet<string> = new Set(['file', 'vscode-remote']);

/** The AI feedback items of one result as read-only comment threads in the workspace repository. */
export class AiFeedbackThreads implements vscode.Disposable {
    private readonly _controller = vscode.comments.createCommentController('artemis-ai-feedback', LABEL);
    private _threads = new Map<number, vscode.CommentThread>();
    /** Root the current threads were placed under. `reveal` checks against it again, since a file can become a symlink after `show`. */
    private _root: vscode.Uri | undefined;
    /** Bumped by every show and clear, so a show that outlives either creates nothing. */
    private _version = 0;

    /** Replaces all threads. Returns the feedback ids that got a thread. */
    public async show(root: vscode.Uri, items: readonly AiFeedbackItem[]): Promise<Set<number>> {
        const version = ++this._version;
        const placed = await Promise.all(items.map(async (item) => ({ item, place: await this._place(root, item) })));
        if (version !== this._version) { return new Set(); }

        this._disposeThreads();
        this._root = root;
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
        if (!thread || !this._root || !(await isInside(this._root, thread.uri))) { return false; }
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
        // The path comes from the server and must not reach a file outside the repository. A
        // backslash is a separator on Windows, so `src\..\..\x` is rejected like `src/../../x`.
        if (location.path.includes('\\') || location.path.split('/').includes('..')) { return undefined; }
        const uri = vscode.Uri.joinPath(root, location.path);
        if (!(await isInside(root, uri))) { return undefined; }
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

/**
 * Lexically and after resolving symlinks, since reading a file follows them. A root whose scheme
 * node `fs` cannot resolve, or a path that cannot be resolved, counts as outside.
 */
async function isInside(root: vscode.Uri, uri: vscode.Uri): Promise<boolean> {
    if (!FS_SCHEMES.has(root.scheme) || uri.scheme !== root.scheme) { return false; }
    if (!uri.path.startsWith(`${root.path.replace(/\/$/, '')}/`)) { return false; }
    try {
        const [realRoot, realTarget] = await Promise.all([fs.promises.realpath(root.fsPath), fs.promises.realpath(uri.fsPath)]);
        const relative = path.relative(realRoot, realTarget);
        return relative !== '' && relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative);
    } catch {
        return false;
    }
}

/** Title, severity and detail are model output, so they render as plain text. */
function toComment(item: AiFeedbackItem): vscode.Comment {
    const body = new vscode.MarkdownString();
    if (item.severity) { body.appendMarkdown('**').appendText(SEVERITY_LABEL[item.severity]).appendMarkdown('**\n\n'); }
    body.appendMarkdown('**').appendText(item.title).appendMarkdown('**\n\n').appendText(item.detail);
    return { author: { name: LABEL }, body, mode: vscode.CommentMode.Preview };
}
