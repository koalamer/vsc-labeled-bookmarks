import { BookmarkList, ListChange } from './bookmark_list';
import { findLine, LineEdit, PlacedChange, TextChange, TextLines } from './line_edits';
import { Bookmark, FileRef, fileKey, getPresentLineText, isSameFile, normalizeLineText } from './model';

const maxHistory = 500; // per file, for undo and redo each
const maxDeletedBlocks = 100;

// 'outside': the file was changed by another program. Lines removed that way may come back.
export type EditKind = 'edit' | 'undo' | 'redo' | 'outside';

// A state that undo or redo can return to.
interface Snapshot {
    readonly lineCount: number;
    readonly bookmarks: ReadonlyArray<Bookmark>; // dormant ones too
    readonly deleted: ReadonlySet<string>; // see deletedByEdits
    readonly count: number; // how many edits in a row started from this state, usually typing
}

interface FileHistory {
    undo: Array<Snapshot>;
    redo: Array<Snapshot>;
}

// A deleted block that had bookmarks. The deleted text is not known, only the text of the bookmarked lines.
interface DeletedBlock {
    readonly lineBreaks: number;
    readonly bookmarks: Array<{ readonly bookmark: Bookmark, readonly offset: number }>;
}

interface Destination {
    readonly line: number;
    readonly uncertain: boolean;
}

// Keeps bookmarks on their lines while files are edited, renamed and deleted.
export class ChangeTracker {
    private histories = new Map<string, FileHistory>();
    private deletedBlocks = new Array<DeletedBlock>(); // latest first
    // Ids of bookmarks that an undo or a paste may bring back. Replaced when it changes, as snapshots refer to it.
    private deletedByEdits: ReadonlySet<string> = new Set();
    private isApplying = false;
    private subscription: { dispose: () => void };

    constructor(private readonly list: BookmarkList) {
        this.subscription = list.onDidChange(change => this.onListChanged(change));
    }

    public dispose() {
        this.subscription.dispose();
    }

    // Whether an edit of the file could matter: it has bookmarks, or some could return to it.
    public isConcerned(file: FileRef): boolean {
        let history = this.histories.get(fileKey(file));
        return this.deletedBlocks.length > 0
            || this.list.inFile(file).length > 0
            || history !== undefined && history.undo.length + history.redo.length > 0;
    }

    // Handles one edit of an open file. The lines are those after the edit.
    public documentChanged(file: FileRef, changes: ReadonlyArray<TextChange>, lines: TextLines, kind: EditKind) {
        if (changes.length === 0) {
            return;
        }

        let edit = new LineEdit(changes, lines);
        let old = this.list.inFile(file).filter(bookmark => bookmark.state === 'placed');
        let target = this.updateHistory(file, edit, old, lines, kind);
        let isRelevant = edit.isStructural
            || this.deletedBlocks.length > 0
            || old.some(bookmark => edit.touches(bookmark.line));
        if (!isRelevant && target === undefined) {
            return;
        }

        this.apply(() => {
            this.moveBookmarks(old, edit, lines, kind);
            this.returnDeletedBlocks(file, edit, lines);
            if (target !== undefined) {
                this.restore(file, target, lines);
            }
        });
    }

    // For files and folders. Without a new place, they were moved out of all open folders.
    public pathRenamed(from: FileRef, to: FileRef | undefined) {
        if (to === undefined) {
            this.pathDeleted(from);
            return;
        }
        this.apply(() => {
            for (let bookmark of this.inPath(from)) {
                this.list.setPosition(bookmark.id, movePath(bookmark, from, to));
            }
            for (let file of this.list.trackedFiles) {
                if (isInPath(file, from)) {
                    this.list.moveTrackedFile(file, movePath(file, from, to));
                }
            }
        });

        // what undo returns to has to be in the new place too
        for (let [key, history] of [...this.histories]) {
            let file = fromFileKey(key);
            if (!isInPath(file, from)) {
                continue;
            }
            let moveSnapshot = (snapshot: Snapshot): Snapshot => ({
                ...snapshot,
                bookmarks: snapshot.bookmarks.map(bookmark => ({ ...bookmark, ...movePath(bookmark, from, to) })),
            });
            this.histories.delete(key);
            this.histories.set(fileKey(movePath(file, from, to)), {
                undo: history.undo.map(moveSnapshot),
                redo: history.redo.map(moveSnapshot),
            });
        }
    }

    // For files and folders. The bookmarks are kept, as the deletion can be undone.
    public pathDeleted(path: FileRef) {
        this.apply(() => {
            for (let bookmark of this.inPath(path)) {
                this.list.setPosition(bookmark.id, { state: 'dormant', uncertain: false });
                this.list.forgetContent(bookmark); // so that they return if the file does, even with the same content
            }
        });
        for (let key of [...this.histories.keys()]) {
            if (isInPath(fromFileKey(key), path)) {
                this.histories.delete(key);
            }
        }
    }

    // For positions that were found by comparing versions of a file. Undoing an edit from before still brings
    // back the earlier ones, unlike after a move by the user.
    public correct(action: () => void) {
        this.apply(action);
    }

    private moveBookmarks(old: ReadonlyArray<Bookmark>, edit: LineEdit, lines: TextLines, kind: EditKind) {
        let deleted = new Map<PlacedChange, Array<Bookmark>>();

        for (let bookmark of old) {
            let result = edit.follow(bookmark.line, getPresentLineText(bookmark) === '');

            if (result.kind === 'removed') {
                deleted.set(result.change, [...deleted.get(result.change) ?? [], bookmark]);
                continue;
            }
            if (result.kind === 'replaced') {
                this.place(bookmark, this.findInBlock(bookmark, result, lines), lines);
                continue;
            }
            if (result.kind === 'guessed') {
                this.place(bookmark, { line: result.line, uncertain: true }, lines);
                continue;
            }
            if (edit.touches(bookmark.line)) {
                this.place(bookmark, { line: result.line, uncertain: bookmark.uncertain }, lines);
            } else {
                this.list.setPosition(bookmark.id, { line: result.line });
            }
        }

        for (let [change, bookmarks] of deleted) {
            this.rememberBlock(change, bookmarks);
            if (kind === 'outside') {
                bookmarks.forEach(
                    bookmark => this.list.setPosition(bookmark.id, { state: 'dormant', uncertain: false })
                );
            } else {
                this.deleteByEdit(bookmarks.map(bookmark => bookmark.id));
            }
        }
    }

    private findInBlock(
        bookmark: Bookmark, block: { expected: number, first: number, last: number }, lines: TextLines
    ): Destination {
        let found = bookmark.lineText
            ? findLine(lines, bookmark.lineText, block.expected, block.first, block.last)
            : undefined;
        return found === undefined
            ? { line: block.expected, uncertain: true }
            : { line: found.line, uncertain: !found.isOnlyMatch };
    }

    private place(bookmark: Bookmark, destination: Destination, lines: TextLines) {
        this.list.setPosition(bookmark.id, {
            ...destination,
            ...lineTexts(destination.uncertain, bookmark.lineText, lines.lineAt(destination.line)),
        });
    }

    // -- cut and paste --

    // VS Code doesn't tell cutting from deleting, so every deletion may turn out to be a cut.
    private rememberBlock(change: PlacedChange, bookmarks: Array<Bookmark>) {
        // a new blank line would match a deleted one
        if (!bookmarks.some(getPresentLineText)) {
            return;
        }
        this.deletedBlocks.unshift({
            lineBreaks: change.endLine - change.startLine,
            bookmarks: bookmarks.map(bookmark => ({ bookmark, offset: bookmark.line - change.startLine })),
        });
        this.deletedBlocks.length = Math.min(this.deletedBlocks.length, maxDeletedBlocks);
    }

    private returnDeletedBlocks(file: FileRef, edit: LineEdit, lines: TextLines) {
        for (let change of edit.changes) {
            if (change.text.trim() === '') {
                continue;
            }
            for (let block of this.deletedBlocks) {
                let waiting = block.bookmarks.filter(({ bookmark }) => this.isWaiting(bookmark));
                let shift = waiting.length > 0 ? matchBlock(block.lineBreaks, waiting, change.newLines) : undefined;
                if (shift === undefined) {
                    continue;
                }
                for (let { bookmark, offset } of waiting) {
                    let line = change.newStartLine + offset + shift;
                    this.list.restoreBookmark({
                        ...this.list.getBookmark(bookmark.id) ?? bookmark,
                        folder: file.folder,
                        path: file.path,
                        line,
                        state: 'placed',
                        uncertain: bookmark.uncertain,
                        ...lineTexts(bookmark.uncertain, bookmark.lineText, lines.lineAt(line)),
                    });
                }
                break;
            }
        }
        this.deletedBlocks = this.deletedBlocks.filter(
            block => block.bookmarks.some(({ bookmark }) => this.isWaiting(bookmark))
        );
    }

    // Once a bookmark is back, pasting the same text again doesn't bring it back a second time.
    private isWaiting(bookmark: Bookmark): boolean {
        let current = this.list.getBookmark(bookmark.id);
        return current === undefined
            ? this.deletedByEdits.has(bookmark.id) && this.list.getGroup(bookmark.group) !== undefined
            : current.state === 'dormant';
    }

    // -- undo and redo --

    // One undo can take back several edits, and VS Code doesn't say which. So every state before
    // an edit is remembered, and an undo goes back to the latest one that fits the text.
    private updateHistory(
        file: FileRef, edit: LineEdit, old: ReadonlyArray<Bookmark>, lines: TextLines, kind: EditKind
    ): Snapshot | undefined {
        let key = fileKey(file);
        let addedLines = edit.changes.reduce(
            (sum, change) => sum + change.newLines.length - 1 - (change.endLine - change.startLine), 0
        );
        let history = this.histories.get(key) ?? { undo: [], redo: [] };
        this.histories.set(key, history);
        let before: Snapshot = {
            lineCount: lines.lineCount - addedLines,
            bookmarks: this.list.inFile(file),
            deleted: this.deletedByEdits,
            count: 1,
        };

        if (kind === 'edit' || kind === 'outside') {
            history.redo = [];
            remember(history.undo, before);
            return undefined;
        }

        let [from, to] = kind === 'undo' ? [history.undo, history.redo] : [history.redo, history.undo];
        remember(to, before);
        for (let i = from.length - 1; i >= 0; i--) {
            if (this.fits(from[i], edit, old, lines)) {
                let [target] = from.splice(i);
                if (target.count > 1) {
                    from.push({ ...target, count: target.count - 1 });
                }
                return target;
            }
        }
        return undefined;
    }

    private fits(snapshot: Snapshot, edit: LineEdit, old: ReadonlyArray<Bookmark>, lines: TextLines): boolean {
        if (snapshot.lineCount !== lines.lineCount) {
            return false;
        }
        let current = new Map(old.map(bookmark => [bookmark.id, bookmark]));
        return snapshot.bookmarks.every(bookmark => {
            if (bookmark.state === 'dormant') {
                return true;
            }
            let now = current.get(bookmark.id);
            if (now !== undefined && !edit.touches(now.line)) {
                let result = edit.follow(now.line, false);
                return result.kind === 'kept' && result.line === bookmark.line;
            }
            let text = getPresentLineText(bookmark);
            return bookmark.line < lines.lineCount
                && (text === undefined || normalizeLineText(lines.lineAt(bookmark.line)) === text);
        });
    }

    // Only positions are restored. Labels and groups may have been changed since.
    private restore(file: FileRef, snapshot: Snapshot, lines: TextLines) {
        this.deleteByEdit(
            this.list.inFile(file).map(bookmark => bookmark.id).filter(id => snapshot.deleted.has(id))
        );
        for (let bookmark of snapshot.bookmarks) {
            let current = this.list.getBookmark(bookmark.id);
            if (current === undefined) {
                if (!this.deletedByEdits.has(bookmark.id) || this.list.getGroup(bookmark.group) === undefined) {
                    continue;
                }
                this.list.restoreBookmark(bookmark);
                continue;
            }
            let { folder, path, line, column, state, uncertain, lineText } = bookmark;
            // a bookmark can be after the end if the file was not checked yet
            let text = line < lines.lineCount ? normalizeLineText(lines.lineAt(line)) : undefined;
            this.list.setPosition(bookmark.id, {
                folder, path, line, column, state, uncertain,
                presentLineText: uncertain ? text : undefined,
                lineText: uncertain || state === 'dormant' ? lineText : text ?? lineText,
            });
        }
    }

    // -- helpers --

    private apply(action: () => void) {
        this.isApplying = true;
        try {
            this.list.change('tracking', action);
        } finally {
            this.isApplying = false;
        }
    }

    // What the user moves or deletes is not brought back by undoing an edit of the text.
    private onListChanged(change: ListChange) {
        if (this.isApplying) {
            // a bookmark that is back is no longer a deleted one
            this.forgetDeleted(id => change.positions.has(id) && this.list.getBookmark(id) !== undefined);
            return;
        }
        if (change.positions.size === 0) {
            return;
        }
        let withoutChanged = (snapshot: Snapshot): Snapshot => ({
            ...snapshot,
            bookmarks: snapshot.bookmarks.filter(bookmark => !change.positions.has(bookmark.id)),
            deleted: without(snapshot.deleted, id => change.positions.has(id)),
        });
        for (let history of this.histories.values()) {
            history.undo = history.undo.map(withoutChanged);
            history.redo = history.redo.map(withoutChanged);
        }
        this.forgetDeleted(id => change.positions.has(id));
    }

    private deleteByEdit(ids: ReadonlyArray<string>) {
        if (ids.length > 0) {
            this.deletedByEdits = new Set([...this.deletedByEdits, ...ids]);
            this.list.deleteBookmarks(ids);
        }
    }

    private forgetDeleted(condition: (id: string) => boolean) {
        this.deletedByEdits = without(this.deletedByEdits, condition);
    }

    private inPath(path: FileRef): Array<Bookmark> {
        return this.list.bookmarks.filter(bookmark => isInPath(bookmark, path));
    }
}

function remember(snapshots: Array<Snapshot>, snapshot: Snapshot) {
    if (snapshot.bookmarks.length === 0 && snapshot.deleted.size === 0) {
        return; // nothing to return to
    }
    let last = snapshots[snapshots.length - 1];
    if (last !== undefined && last.lineCount === snapshot.lineCount
        && last.bookmarks === snapshot.bookmarks && last.deleted === snapshot.deleted) {
        snapshots[snapshots.length - 1] = { ...last, count: last.count + 1 };
        return;
    }
    snapshots.push(snapshot);
    if (snapshots.length > maxHistory) {
        snapshots.shift();
    }
}

// The same set if nothing has to be left out.
function without(ids: ReadonlySet<string>, condition: (id: string) => boolean): ReadonlySet<string> {
    let rest = [...ids].filter(id => !condition(id));
    return rest.length === ids.size ? ids : new Set(rest);
}

// How far the bookmarked lines are from where they were in the block, or undefined if the text is not that block.
// A line can be cut with the line break before or after it, and pasted with the other one.
function matchBlock(
    lineBreaks: number, bookmarks: DeletedBlock['bookmarks'], newLines: ReadonlyArray<string>
): number | undefined {
    if (newLines.length - 1 !== lineBreaks) {
        return undefined;
    }
    return [0, -1, 1].find(shift => bookmarks.every(({ bookmark, offset }) => {
        let text = newLines[offset + shift];
        let deletedText = getPresentLineText(bookmark);
        return text !== undefined && (deletedText === undefined || normalizeLineText(text) === deletedText);
    }));
}

// The texts of a bookmark on a line. An uncertain one keeps the text of the line it lost, so that it can be found.
function lineTexts(
    uncertain: boolean, lostText: string | undefined, text: string
): Pick<Bookmark, 'lineText' | 'presentLineText'> {
    let presentLineText = normalizeLineText(text);
    return uncertain ? { lineText: lostText, presentLineText } : { lineText: presentLineText, presentLineText: undefined };
}

function fromFileKey(key: string): FileRef {
    let separator = key.indexOf('\n');
    return { folder: key.substring(0, separator), path: key.substring(separator + 1) };
}

function isInPath(file: FileRef, path: FileRef): boolean {
    return isSameFile(file, path) || file.folder === path.folder && file.path.startsWith(path.path + '/');
}

function movePath(file: FileRef, from: FileRef, to: FileRef): FileRef {
    return { folder: to.folder, path: to.path + file.path.substring(from.path.length) };
}
