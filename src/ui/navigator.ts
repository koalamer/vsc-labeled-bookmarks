import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { ChangeTracker } from '../core/change_tracker';
import { Direction, expandSelection, findStop, NavigationScope, Place } from '../core/navigation';
import { EditEvents } from '../edit_events';
import { WorkspaceFolders } from '../workspace_folders';
import { pathText } from './presentation';

const messageTime = 4000;

export interface OpenMode {
    readonly preview: boolean; // in a tab that the next preview replaces
    readonly preserveFocus?: boolean;
}

export type OpenOutcome =
    | { readonly result: 'ok' | 'missing' }
    | { readonly result: 'failed', readonly message: string };

// Moves the cursor to bookmarks.
export class Navigator {
    constructor(
        private readonly list: BookmarkList,
        private readonly folders: WorkspaceFolders,
        private readonly tracker: ChangeTracker,
        private readonly edits: EditEvents
    ) { }

    // Goes to a bookmark without changing any, also if its file is missing.
    public async open(id: string, mode: OpenMode): Promise<OpenOutcome> {
        let bookmark = this.list.getBookmark(id);
        let uri = bookmark === undefined ? undefined : this.folders.getUri(bookmark);
        if (bookmark === undefined || uri === undefined) {
            return { result: 'failed', message: 'The bookmark is not available.' };
        }

        let path = pathText(this.list, bookmark);
        switch (await this.folders.checkFile(bookmark)) {
            case 'missing': return { result: 'missing' };
            case 'outside': return { result: 'failed', message: `${path} is a link that leads out of the open folders.` };
        }
        try {
            let document = await vscode.workspace.openTextDocument(uri);
            // it may have changed while the file was opened
            this.edits.flush();
            let { line, column } = this.list.getBookmark(id) ?? bookmark;
            let position = document.validatePosition(new vscode.Position(line, column));
            let selection = new vscode.Range(position, position);
            let editor = await vscode.window.showTextDocument(document, { ...mode, selection });
            editor.revealRange(selection, vscode.TextEditorRevealType.InCenter);
            return { result: 'ok' };
        } catch {
            return { result: 'failed', message: `${path} can't be opened as text.` };
        }
    }

    // For a bookmark the user chose. If its file is missing, the bookmarks in it become dormant.
    public async goTo(id: string, mode: OpenMode): Promise<boolean> {
        let outcome = await this.open(id, mode);
        let bookmark = this.list.getBookmark(id);
        if (outcome.result === 'missing' && bookmark !== undefined) {
            this.tracker.pathDeleted(bookmark);
            void vscode.window.showWarningMessage(
                `${pathText(this.list, bookmark)} doesn't exist any more. Its bookmarks are now in the Dormant section of the bookmark view.`
            );
        } else if (outcome.result === 'failed') {
            void vscode.window.showWarningMessage(outcome.message);
        }
        return outcome.result === 'ok';
    }

    public async step(scope: NavigationScope, direction: Direction) {
        let from = this.getPlace();
        for (; ;) {
            let stop = findStop(this.list, scope, direction, from);
            if (stop.bookmark === undefined) {
                vscode.window.setStatusBarMessage(this.nothingFound(scope, stop.hasDormant), messageTime);
                return;
            }
            let outcome = await this.open(stop.bookmark.id, { preview: true });
            if (outcome.result === 'missing') {
                // on to the following one, as there is one less each time
                this.tracker.pathDeleted(stop.bookmark);
                continue;
            }
            if (outcome.result === 'failed') {
                void vscode.window.showWarningMessage(outcome.message);
            }
            return;
        }
    }

    public expandSelection(direction: Direction) {
        let editor = vscode.window.activeTextEditor;
        let file = editor === undefined ? undefined : this.folders.locate(editor.document.uri);
        if (editor === undefined || file === undefined) {
            return;
        }
        let { document, selection: { start, end } } = editor;
        let expanded = expandSelection(this.list, file, {
            startLine: start.line, startColumn: start.character, endLine: end.line, endColumn: end.character
        }, direction, line => line < document.lineCount ? document.lineAt(line).text.length : 0);
        if (expanded === undefined) {
            return;
        }
        let selection = new vscode.Selection(
            expanded.startLine, expanded.startColumn, expanded.endLine, expanded.endColumn
        );
        editor.selection = selection;
        let target = direction === 'next' ? selection.end : selection.start;
        editor.revealRange(new vscode.Range(target, target));
    }

    // Where the main cursor is. Undefined without an editor, or in a file outside every folder.
    public getPlace(): Place | undefined {
        let editor = vscode.window.activeTextEditor;
        let file = editor === undefined ? undefined : this.folders.locate(editor.document.uri);
        return editor === undefined || file === undefined ? undefined : { ...file, line: editor.selection.start.line };
    }

    // Remembers where the user is, and returns a function that goes back there.
    public rememberPlace(): () => Promise<void> {
        let editor = vscode.window.activeTextEditor;
        if (editor === undefined) {
            return async () => { };
        }
        let { document, selections, visibleRanges, viewColumn } = editor;
        let preview = vscode.window.tabGroups.activeTabGroup.activeTab?.isPreview ?? false;
        return async () => {
            let returned = await vscode.window.showTextDocument(document, { viewColumn, preview });
            returned.selections = selections;
            if (visibleRanges.length > 0) {
                returned.revealRange(visibleRanges[0], vscode.TextEditorRevealType.AtTop);
            }
        };
    }


    private nothingFound(scope: NavigationScope, hasDormant: boolean): string {
        return `No ${hasDormant ? 'bookmarks, only dormant ones,' : 'bookmarks'}`
            + (scope === 'all groups in file' ? '' : ` of group "${this.list.activeGroup.name}"`)
            + (scope === 'active group' ? '' : ' in this file');
    }
}
