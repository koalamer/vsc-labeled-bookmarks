import * as vscode from 'vscode';
import { ChangeTracker, EditKind } from './core/change_tracker';
import { splitLines, TextChange, TextLines } from './core/line_edits';
import { FileRef } from './core/model';
import { FileChecks } from './file_checks';
import { WorkspaceFolders } from './workspace_folders';

const holdTime = 50;

interface HeldChange {
    readonly file: FileRef;
    readonly changes: ReadonlyArray<TextChange>;
    readonly lines: TextLines;
    readonly document: vscode.TextDocument;
    readonly timer: NodeJS.Timeout;
}

// Tells the tracker what happens to files in VS Code.
export class EditEvents {
    private readonly held = new Map<string, HeldChange>();
    private readonly subscriptions: Array<vscode.Disposable>;

    // onLinesChanged is called after lines of a file with bookmarks were added or removed,
    // even if no bookmark had to move.
    constructor(
        private readonly tracker: ChangeTracker,
        private readonly folders: WorkspaceFolders,
        private readonly checks: Pick<FileChecks, 'documentChanged' | 'updateContentIds' | 'checkBelow'>,
        private readonly onLinesChanged: (document: vscode.TextDocument) => void
    ) {
        this.subscriptions = [
            vscode.workspace.onDidChangeTextDocument(event => this.onChange(event)),
            vscode.workspace.onDidRenameFiles(({ files }) => {
                this.flush();
                this.checks.updateContentIds();
                for (let { oldUri, newUri } of files) {
                    let from = this.folders.locate(oldUri);
                    let to = this.folders.locateNew(newUri);
                    if (from !== undefined) {
                        this.tracker.pathRenamed(from, to);
                    }
                    if (to !== undefined) {
                        this.checks.checkBelow(to);
                    }
                }
            }),
            // undoing the deletion of a file creates it again
            vscode.workspace.onDidCreateFiles(({ files }) => {
                for (let uri of files) {
                    let file = this.folders.locate(uri);
                    if (file !== undefined) {
                        this.checks.checkBelow(file);
                    }
                }
            }),
            vscode.workspace.onDidDeleteFiles(({ files }) => {
                this.flush();
                for (let uri of files) {
                    let file = this.folders.locate(uri);
                    if (file !== undefined) {
                        this.tracker.pathDeleted(file);
                    }
                }
            }),
        ];
    }

    public dispose() {
        this.flush();
        this.subscriptions.forEach(subscription => subscription.dispose());
    }

    // Handles what is still held back. Has to be called before positions of bookmarks are used or changed.
    public flush() {
        [...this.held.keys()].forEach(key => this.release(key, 'outside'));
    }

    // The first edit of a saved file and an outside change look the same at first. After an edit,
    // an event without changes follows at once, which says that the file is unsaved.
    private onChange({ document, contentChanges, reason }: vscode.TextDocumentChangeEvent) {
        let key = document.uri.toString();
        if (contentChanges.length === 0) {
            if (document.isDirty) {
                this.release(key, 'edit');
            }
            return;
        }

        this.release(key, 'outside');
        let file = this.folders.locate(document.uri);
        if (file === undefined || !this.tracker.isConcerned(file)) {
            return;
        }

        let changes = contentChanges.map(({ range, text }) => ({
            startLine: range.start.line, startColumn: range.start.character,
            endLine: range.end.line, endColumn: range.end.character, text,
        }));
        if (reason !== undefined || document.isDirty) {
            let kind: EditKind = reason === vscode.TextDocumentChangeReason.Undo ? 'undo'
                : reason === vscode.TextDocumentChangeReason.Redo ? 'redo' : 'edit';
            this.apply(document, file, changes, linesOf(document), kind);
            return;
        }

        // the document may change again before this is decided
        let lines = splitLines(document.getText());
        let held: HeldChange = {
            file, changes, document,
            lines: { lineCount: lines.length, lineAt: line => lines[line] },
            // If extensions are slow, the event that says it was an edit may be waiting already. It comes first.
            timer: setTimeout(() => setImmediate(() => {
                if (this.held.get(key) === held) {
                    this.release(key, 'outside');
                }
            }), holdTime),
        };
        this.held.set(key, held);
    }

    private release(key: string, kind: EditKind) {
        let held = this.held.get(key);
        if (held !== undefined) {
            this.held.delete(key);
            clearTimeout(held.timer);
            this.apply(held.document, held.file, held.changes, held.lines, kind);
        }
    }

    private apply(
        document: vscode.TextDocument, file: FileRef, changes: ReadonlyArray<TextChange>, lines: TextLines, kind: EditKind
    ) {
        this.checks.documentChanged(document, file, changes, lines, kind === 'outside', () =>
            this.tracker.documentChanged(file, changes, lines, kind)
        );
        if (changes.some(change => change.startLine !== change.endLine || /[\r\n]/.test(change.text))) {
            this.onLinesChanged(document);
        }
    }
}

function linesOf(document: vscode.TextDocument): TextLines {
    return { lineCount: document.lineCount, lineAt: line => document.lineAt(line).text };
}
