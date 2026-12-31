import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { fileKey, isSameFile } from '../core/model';
import { Direction, expandSelection, findStop, NavigationScope, Place } from '../core/navigation';
import { EditEvents } from '../edit_events';
import { FileChecks } from '../file_checks';
import { WorkspaceFolders } from '../workspace_folders';
import { escapeIcons, escapeLinks, pathText } from './presentation';

const messageTime = 4000;
const maxShownFiles = 3;

export interface OpenMode {
    readonly preview: boolean; // in a tab that the next preview replaces
    readonly preserveFocus?: boolean;
}

export type OpenOutcome =
    // 'dormant': the file is there, but not the line any more
    | { readonly result: 'ok' | 'missing' | 'dormant' }
    | { readonly result: 'failed', readonly message: string };

// Moves the cursor to bookmarks.
export class Navigator {
    constructor(
        private readonly list: BookmarkList,
        private readonly folders: WorkspaceFolders,
        private readonly edits: EditEvents,
        private readonly checks: FileChecks
    ) { }

    // Goes to a bookmark. If its file is missing, no bookmark is changed. If the file changed since it was last
    // seen, its bookmarks are placed first.
    public async open(id: string, mode: OpenMode): Promise<OpenOutcome> {
        let bookmark = this.list.getBookmark(id);
        let uri = bookmark === undefined ? undefined : this.folders.getUri(bookmark);
        if (bookmark === undefined || uri === undefined) {
            return { result: 'failed', message: 'The bookmark is not available.' };
        }

        let path = escapeLinks(pathText(this.list, bookmark));
        switch (await this.folders.checkFile(bookmark)) {
            case 'missing': return { result: 'missing' };
            case 'outside': return { result: 'failed', message: `${path} is a link that leads out of the open folders.` };
        }
        try {
            let document = await vscode.workspace.openTextDocument(uri);
            await this.checks.check(bookmark);
            this.edits.flush();
            let { line, column, state } = this.list.getBookmark(id) ?? bookmark;
            if (state === 'dormant' && bookmark.state === 'placed') {
                return { result: 'dormant' };
            }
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
        let outcome = await this.openOrFindRenamed(id, mode);
        let bookmark = this.list.getBookmark(id);
        let path = bookmark && escapeLinks(pathText(this.list, bookmark));
        if (outcome.result === 'dormant' && path !== undefined) {
            void vscode.window.showWarningMessage(
                `The bookmarked line was removed from ${path}. The bookmark is now in the Dormant section of the bookmark view.`
            );
        } else if (outcome.result === 'missing' && path !== undefined) {
            void vscode.window.showWarningMessage(
                `${path} doesn't exist any more. Its bookmarks are now in the Dormant section of the bookmark view.`
            );
        } else if (outcome.result === 'failed') {
            void vscode.window.showWarningMessage(outcome.message);
        }
        return outcome.result === 'ok';
    }

    // Files that can't be opened are passed over, and named in one message at the end.
    public async step(scope: NavigationScope, direction: Direction) {
        let failed = new Map<string, string>(); // the messages by file
        await this.stepOver(failed, scope, direction);
        if (failed.size > 0) {
            let messages = [...failed.values()];
            void vscode.window.showWarningMessage(
                `Skipped: ${messages.slice(0, maxShownFiles).join(' ')}` + (messages.length > maxShownFiles ? ' …' : '')
            );
        }
    }

    private async stepOver(failed: Map<string, string>, scope: NavigationScope, direction: Direction) {
        let from = this.getPlace();
        let passed = new Set<string>(); // ids of bookmarks in the failed files
        for (; ;) {
            let stop = findStop(this.list, scope, direction, from);
            if (stop.bookmark === undefined) {
                vscode.window.setStatusBarMessage(this.nothingFound(scope, stop.hasDormant), messageTime);
                return;
            }
            let { id } = stop.bookmark;
            if (passed.has(id)) {
                return; // once around
            }
            if (!failed.has(fileKey(stop.bookmark))) {
                let outcome = await this.openOrFindRenamed(id, { preview: true });
                if (outcome.result === 'missing' || outcome.result === 'dormant') {
                    if (this.list.getBookmark(id)?.state === 'placed') {
                        return; // the file went missing again a moment ago
                    }
                    continue; // on to the following one, as there is one less each time
                }
                if (outcome.result !== 'failed') {
                    return;
                }
                failed.set(fileKey(this.list.getBookmark(id) ?? stop.bookmark), outcome.message);
            }
            passed.add(id);
            from = this.list.getBookmark(id) ?? stop.bookmark;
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

    // As open, but makes the bookmarks of a missing file dormant, unless git says that it was renamed.
    private async openOrFindRenamed(id: string, mode: OpenMode): Promise<OpenOutcome> {
        let outcome = await this.open(id, mode);
        let before = this.list.getBookmark(id);
        if (outcome.result !== 'missing' || before === undefined) {
            return outcome;
        }
        await this.checks.fileIsMissing(before);
        let after = this.list.getBookmark(id);
        if (after?.state === 'placed') {
            return this.open(id, mode);
        }
        // the file is there under its new name, but without the line
        return after === undefined || isSameFile(before, after) ? outcome : { result: 'dormant' };
    }

    private nothingFound(scope: NavigationScope, hasDormant: boolean): string {
        return `No ${hasDormant ? 'bookmarks, only dormant ones,' : 'bookmarks'}`
            + (scope === 'all groups in file' ? '' : ` of group "${escapeIcons(this.list.activeGroup.name)}"`)
            + (scope === 'active group' ? '' : ' in this file');
    }
}
