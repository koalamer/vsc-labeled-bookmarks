import * as vscode from 'vscode';
import { BookmarkList } from './core/bookmark_list';
import { ChangeTracker, EditKind } from './core/change_tracker';
import { splitLines, TextChange, TextLines } from './core/line_edits';
import { FileRef, normalizeLineText } from './core/model';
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
        private readonly list: BookmarkList,
        private readonly tracker: ChangeTracker,
        private readonly folders: WorkspaceFolders,
        private readonly onLinesChanged: (document: vscode.TextDocument) => void
    ) {
        this.subscriptions = [
            vscode.workspace.onDidChangeTextDocument(event => this.onChange(event)),
            vscode.workspace.onDidOpenTextDocument(document => this.fillInLineText(document)),
            vscode.workspace.onDidRenameFiles(({ files }) => {
                this.flush();
                for (let { oldUri, newUri } of files) {
                    let from = this.folders.locate(oldUri);
                    if (from !== undefined) {
                        this.tracker.pathRenamed(from, this.folders.locate(newUri));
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
        vscode.workspace.textDocuments.forEach(document => this.fillInLineText(document));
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
        this.held.set(key, {
            file, changes, document,
            lines: { lineCount: lines.length, lineAt: line => lines[line] },
            timer: setTimeout(() => this.release(key, 'outside'), holdTime),
        });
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
        this.tracker.documentChanged(file, changes, lines, kind);
        if (changes.some(change => change.startLine !== change.endLine || /[\r\n]/.test(change.text))) {
            this.onLinesChanged(document);
        }
    }

    // It is unknown if saving it is turned off, but cut and paste needs it.
    private fillInLineText(document: vscode.TextDocument) {
        let file = this.folders.locate(document.uri);
        let unknown = file === undefined ? [] : this.list.inFile(file).filter(({ state, uncertain, lineText, line }) =>
            state === 'placed' && !uncertain && lineText === undefined && line < document.lineCount
        );
        if (unknown.length > 0) {
            this.list.change('tracking', () => unknown.forEach(({ id, line }) =>
                this.list.setPosition(id, { lineText: normalizeLineText(document.lineAt(line).text) })
            ));
        }
    }
}

function linesOf(document: vscode.TextDocument): TextLines {
    return { lineCount: document.lineCount, lineAt: line => document.lineAt(line).text };
}
