import * as vscode from 'vscode';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as assert from 'assert';
import * as sinon from 'sinon';

import type { AiFeedbackItem } from '@shared/messageContracts';

import { AiFeedbackThreads } from '@extension/services/aiFeedback';

function item(overrides: Partial<AiFeedbackItem>): AiFeedbackItem {
    return { feedbackId: 1, title: 'Title', detail: 'Detail', hasThread: false, ...overrides };
}

suite('AiFeedbackThreads', () => {
    let sandbox: sinon.SinonSandbox;
    let rootDir: string;
    let root: vscode.Uri;
    let createController: sinon.SinonSpy;
    let createdThreads: vscode.CommentThread[];
    let threads: AiFeedbackThreads;

    setup(() => {
        sandbox = sinon.createSandbox();
        rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'artemis-ai-feedback-'));
        fs.mkdirSync(path.join(rootDir, 'src'));
        fs.writeFileSync(path.join(rootDir, 'src', 'Main.java'), 'line 0\nline 1\nline 2 is longer\nline 3\n');
        root = vscode.Uri.file(rootDir);
        createdThreads = [];
        const realCreate = vscode.comments.createCommentController.bind(vscode.comments);
        createController = sandbox.stub(vscode.comments, 'createCommentController').callsFake((id: string, label: string) => {
            // The real controller is frozen, so a wrapper records the threads it creates.
            const controller = realCreate(id, label);
            const recording = Object.create(controller) as vscode.CommentController;
            Object.defineProperty(recording, 'createCommentThread', {
                value: (uri: vscode.Uri, range: vscode.Range, comments: vscode.Comment[]) => {
                    const thread = controller.createCommentThread(uri, range, comments);
                    createdThreads.push(thread);
                    return thread;
                },
            });
            return recording;
        });
        threads = new AiFeedbackThreads();
    });

    teardown(async () => {
        threads.dispose();
        sandbox.restore();
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        fs.rmSync(rootDir, { recursive: true, force: true });
    });

    test('creates one controller with the Artemis AI feedback id and label', async () => {
        await threads.show(root, [item({ location: { path: 'src/Main.java', startLine: 0, endLine: 0 } })]);
        await threads.show(root, [item({ location: { path: 'src/Main.java', startLine: 1, endLine: 1 } })]);

        sinon.assert.calledOnceWithExactly(createController, 'artemis-ai-feedback', 'Artemis AI feedback');
    });

    test('a thread covers the referenced lines, collapsed, read-only, with one preview comment', async () => {
        const ids = await threads.show(root, [item({
            feedbackId: 9,
            title: 'Loop bound',
            detail: 'Check the loop end.',
            severity: 'high',
            location: { path: 'src/Main.java', startLine: 1, endLine: 2 },
        })]);

        assert.deepStrictEqual([...ids], [9]);
        assert.strictEqual(createdThreads.length, 1);
        const thread = createdThreads[0];
        assert.strictEqual(thread.uri.fsPath, vscode.Uri.joinPath(root, 'src/Main.java').fsPath);
        assert.ok(thread.range.isEqual(new vscode.Range(1, 0, 2, 'line 2 is longer'.length)));
        assert.strictEqual(thread.canReply, false);
        assert.strictEqual(thread.label, 'High: Loop bound');
        assert.strictEqual(thread.collapsibleState, vscode.CommentThreadCollapsibleState.Collapsed);
        assert.strictEqual(thread.comments.length, 1);
        const comment = thread.comments[0];
        assert.strictEqual(comment.author.name, 'AI feedback (not graded)');
        assert.strictEqual(comment.mode, vscode.CommentMode.Preview);
        assert.ok(comment.body instanceof vscode.MarkdownString);
        assert.strictEqual(comment.body.value, 'Check&nbsp;the&nbsp;loop&nbsp;end.');
        assert.ok(!comment.body.isTrusted);
    });

    test('an unclassified item has no severity in its label', async () => {
        await threads.show(root, [item({ title: 'T', detail: 'D', location: { path: 'src/Main.java', startLine: 0, endLine: 0 } })]);

        assert.strictEqual(createdThreads[0].label, 'T');
        assert.strictEqual((createdThreads[0].comments[0].body as vscode.MarkdownString).value, 'D');
    });

    test('a URL in the detail is one link without the escapes of the text around it', async () => {
        const detail = 'See https://example.com/a_(b)_c). Or http://x.org/q?a=1, then stop';
        await threads.show(root, [item({ detail, location: { path: 'src/Main.java', startLine: 0, endLine: 0 } })]);

        const body = (createdThreads[0].comments[0].body as vscode.MarkdownString).value;
        assert.ok(body.includes('<https://example.com/a_(b)_c>'), body);
        assert.ok(body.includes('<http://x.org/q?a=1>'), body);
        assert.ok(!/\\>/.test(body), body);
    });

    test('an end line past the file is clamped to the last line', async () => {
        await threads.show(root, [item({ location: { path: 'src/Main.java', startLine: 3, endLine: 40 } })]);

        // The file ends in a newline, so its last line is the empty line 4.
        assert.ok(createdThreads[0].range.isEqual(new vscode.Range(3, 0, 4, 0)));
    });

    test('a CRLF file ends a line before its carriage return', async () => {
        fs.writeFileSync(path.join(rootDir, 'src', 'Crlf.java'), 'first\r\nsecond line\r\nthird');

        await threads.show(root, [item({ location: { path: 'src/Crlf.java', startLine: 0, endLine: 1 } })]);

        assert.ok(createdThreads[0].range.isEqual(new vscode.Range(0, 0, 1, 'second line'.length)));
    });

    test('building threads opens no document', async () => {
        const opened: string[] = [];
        const subscription = vscode.workspace.onDidOpenTextDocument(document => opened.push(document.uri.fsPath));
        try {
            const ids = await threads.show(root, [item({ feedbackId: 1, location: { path: 'src/Main.java', startLine: 0, endLine: 1 } })]);

            assert.deepStrictEqual([...ids], [1]);
        } finally {
            subscription.dispose();
        }
        assert.ok(!opened.includes(vscode.Uri.joinPath(root, 'src/Main.java').fsPath), `opened: ${JSON.stringify(opened)}`);
    });

    test('no thread for a missing file, no location, a start line past the end, or a path outside the root or rooted', async () => {
        const ids = await threads.show(root, [
            item({ feedbackId: 1, location: { path: 'src/Missing.java', startLine: 0, endLine: 0 } }),
            item({ feedbackId: 2 }),
            item({ feedbackId: 3, location: { path: 'src/Main.java', startLine: 99, endLine: 99 } }),
            item({ feedbackId: 4, location: { path: '../outside.txt', startLine: 0, endLine: 0 } }),
            item({ feedbackId: 5, location: { path: 'src/Main.java', startLine: 0, endLine: 0 } }),
            item({ feedbackId: 6, location: { path: '/src/Main.java', startLine: 0, endLine: 0 } }),
        ]);

        assert.deepStrictEqual([...ids], [5]);
        assert.strictEqual(createdThreads.length, 1);
    });

    test('no thread for a symlink inside the root that points outside it', async () => {
        const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'artemis-ai-feedback-outside-'));
        try {
            fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret 0\nsecret 1\n');
            fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(rootDir, 'src', 'link.txt'));
            fs.symlinkSync(outsideDir, path.join(rootDir, 'linkdir'));

            const ids = await threads.show(root, [
                item({ feedbackId: 1, location: { path: 'src/link.txt', startLine: 0, endLine: 0 } }),
                item({ feedbackId: 2, location: { path: 'linkdir/secret.txt', startLine: 0, endLine: 0 } }),
                item({ feedbackId: 3, location: { path: 'src/Main.java', startLine: 0, endLine: 0 } }),
            ]);

            assert.deepStrictEqual([...ids], [3]);
        } finally {
            fs.rmSync(outsideDir, { recursive: true, force: true });
        }
    });

    test('a root reached through a symlink still gets threads', async () => {
        const linkedRoot = `${rootDir}-link`;
        fs.symlinkSync(rootDir, linkedRoot);
        try {
            const ids = await threads.show(vscode.Uri.file(linkedRoot), [
                item({ feedbackId: 1, location: { path: 'src/Main.java', startLine: 0, endLine: 0 } }),
            ]);

            assert.deepStrictEqual([...ids], [1]);
        } finally {
            fs.rmSync(linkedRoot, { force: true });
        }
    });

    /** Serves `scheme` URIs from the local disk by their path; reading follows symlinks like any file system. */
    function serveFromDisk(scheme: string): vscode.Disposable {
        const unsupported = () => { throw vscode.FileSystemError.NoPermissions(); };
        const provider: vscode.FileSystemProvider = {
            onDidChangeFile: new vscode.EventEmitter<vscode.FileChangeEvent[]>().event,
            watch: () => new vscode.Disposable(() => undefined),
            stat: (uri) => {
                const stat = fs.statSync(uri.path);
                return { type: stat.isDirectory() ? vscode.FileType.Directory : vscode.FileType.File, ctime: 0, mtime: 0, size: stat.size };
            },
            readFile: (uri) => fs.readFileSync(uri.path),
            readDirectory: unsupported,
            createDirectory: unsupported,
            writeFile: unsupported,
            delete: unsupported,
            rename: unsupported,
        };
        return vscode.workspace.registerFileSystemProvider(scheme, provider, { isReadonly: true });
    }

    test('a vscode-remote root resolves symlinks before it reads', async () => {
        const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'artemis-ai-feedback-outside-'));
        const registration = serveFromDisk('vscode-remote');
        try {
            fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret 0\n');
            fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(rootDir, 'src', 'link.txt'));
            const remoteRoot = vscode.Uri.from({ scheme: 'vscode-remote', authority: 'ssh-remote+test', path: rootDir });

            const ids = await threads.show(remoteRoot, [
                item({ feedbackId: 1, location: { path: 'src/link.txt', startLine: 0, endLine: 0 } }),
                item({ feedbackId: 2, location: { path: 'src/Main.java', startLine: 0, endLine: 0 } }),
            ]);

            assert.deepStrictEqual([...ids], [2]);
        } finally {
            registration.dispose();
            fs.rmSync(outsideDir, { recursive: true, force: true });
        }
    });

    test('no thread under a root of any other scheme', async () => {
        const registration = serveFromDisk('artemis-test');
        try {
            const otherRoot = vscode.Uri.from({ scheme: 'artemis-test', path: rootDir });

            const ids = await threads.show(otherRoot, [item({ feedbackId: 1, location: { path: 'src/Main.java', startLine: 0, endLine: 0 } })]);

            assert.strictEqual(ids.size, 0);
        } finally {
            registration.dispose();
        }
    });

    test('no thread for a path with a backslash or a .. segment', async () => {
        const ids = await threads.show(root, [
            item({ feedbackId: 1, location: { path: 'src\\Main.java', startLine: 0, endLine: 0 } }),
            item({ feedbackId: 2, location: { path: 'src\\..\\..\\x', startLine: 0, endLine: 0 } }),
            item({ feedbackId: 3, location: { path: 'src/../src/Main.java', startLine: 0, endLine: 0 } }),
            item({ feedbackId: 4, location: { path: 'src/Main.java', startLine: 0, endLine: 0 } }),
        ]);

        assert.deepStrictEqual([...ids], [4]);
    });

    test('reveal opens nothing once the file became a symlink out of the root', async () => {
        const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'artemis-ai-feedback-outside-'));
        try {
            await threads.show(root, [item({ feedbackId: 9, location: { path: 'src/Main.java', startLine: 0, endLine: 0 } })]);
            fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret 0\n');
            fs.rmSync(path.join(rootDir, 'src', 'Main.java'));
            fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(rootDir, 'src', 'Main.java'));
            const showTextDocument = sandbox.spy(vscode.window, 'showTextDocument');

            assert.strictEqual(await threads.reveal(9), false);
            sinon.assert.notCalled(showTextDocument);
        } finally {
            fs.rmSync(outsideDir, { recursive: true, force: true });
        }
    });

    test('markdown in the detail renders as plain text', async () => {
        await threads.show(root, [item({
            detail: 'See [link](command:evil) and `code`',
            location: { path: 'src/Main.java', startLine: 0, endLine: 0 },
        })]);

        const body = createdThreads[0].comments[0].body as vscode.MarkdownString;
        assert.strictEqual(body.value, new vscode.MarkdownString().appendText('See [link](command:evil) and `code`').value);
        assert.ok(!body.value.includes('[link](command:evil)'), body.value);
        assert.ok(!body.isTrusted);
    });

    test('show replaces the previous threads', async () => {
        await threads.show(root, [item({ feedbackId: 1, location: { path: 'src/Main.java', startLine: 0, endLine: 0 } })]);
        const first = createdThreads[0];
        const disposeFirst = sandbox.spy(first, 'dispose');

        await threads.show(root, [item({ feedbackId: 2, location: { path: 'src/Main.java', startLine: 1, endLine: 1 } })]);

        sinon.assert.calledOnce(disposeFirst);
        assert.strictEqual(await threads.reveal(1), false);
        assert.strictEqual(await threads.reveal(2), true);
    });

    test('reveal opens the file with the range selected and expands the thread', async () => {
        await threads.show(root, [item({ feedbackId: 9, location: { path: 'src/Main.java', startLine: 1, endLine: 2 } })]);

        const revealed = await threads.reveal(9);

        assert.strictEqual(revealed, true);
        const editor = vscode.window.activeTextEditor;
        assert.ok(editor);
        assert.strictEqual(editor.document.uri.fsPath, vscode.Uri.joinPath(root, 'src/Main.java').fsPath);
        assert.ok(editor.selection.isEqual(new vscode.Selection(1, 0, 2, 'line 2 is longer'.length)));
        assert.strictEqual(createdThreads[0].collapsibleState, vscode.CommentThreadCollapsibleState.Expanded);
    });

    test('reveal of an unknown id does nothing', async () => {
        const showTextDocument = sandbox.spy(vscode.window, 'showTextDocument');

        assert.strictEqual(await threads.reveal(404), false);
        sinon.assert.notCalled(showTextDocument);
    });

    test('clear disposes every thread', async () => {
        await threads.show(root, [item({ feedbackId: 1, location: { path: 'src/Main.java', startLine: 0, endLine: 0 } })]);
        const dispose = sandbox.spy(createdThreads[0], 'dispose');

        threads.clear();

        sinon.assert.calledOnce(dispose);
        assert.strictEqual(await threads.reveal(1), false);
    });

    test('a clear while show opens files drops that show', async () => {
        const pending = threads.show(root, [item({ feedbackId: 1, location: { path: 'src/Main.java', startLine: 0, endLine: 0 } })]);
        threads.clear();

        const ids = await pending;

        assert.strictEqual(ids.size, 0);
        assert.strictEqual(createdThreads.length, 0);
    });
});
