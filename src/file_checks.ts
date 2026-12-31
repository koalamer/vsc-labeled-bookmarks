import * as path from 'path';
import * as vscode from 'vscode';
import { BookmarkList, ListChange } from './core/bookmark_list';
import { ChangeTracker } from './core/change_tracker';
import { FoundLine } from './core/file_diff';
import { LineEdit, splitLines, TextChange, TextLines } from './core/line_edits';
import { Bookmark, FileRef, fileKey, isSameFile, normalizeLineText, TrackedFile } from './core/model';
import { getContentId, isRecorded, placeByText, recordPlacements } from './core/placement_history';
import { Git } from './git/git';
import { findRenamed, GitFile, openRepository, Repository } from './git/git_file';
import { WorkspaceFolders } from './workspace_folders';

const settleTime = 500; // after the last outside change, as a checkout or rebase can cause several
const typingPause = 1000;
const gitTimeout = 5000;
const maxFileSize = 50 * 1024 * 1024; // VS Code gives extensions no larger ones
const checksAtOnce = 4;

export interface GitSource {
    getGit(): Promise<Git | undefined>;
}

// A content of a file for which bookmarks have to be placed.
interface Snapshot {
    readonly file: FileRef;
    readonly text: string;
    readonly bookmarks: ReadonlyArray<Bookmark>; // where they were taken to be in this content
    // The bookmarks whose position isn't known for certain, as they were before.
    readonly unsure: ReadonlyMap<string, Bookmark>;
    // What to do if git can't help. 'keep': the change tracker has done what is possible.
    readonly fallback: 'keep' | 'changed' | 'unchecked';
    readonly mustRecord: boolean;
    readonly edits: Array<{ readonly edit: LineEdit, readonly lines: ReadonlyArray<string> }>; // made since
    readonly movedByUser: Set<string>; // since
    readonly done: Promise<void>;
    readonly finish: () => void;
}

// Notices when files were changed by other programs, and puts their bookmarks where they belong.
export class FileChecks {
    private readonly snapshots = new Map<string, Snapshot>(); // the latest of each file, until it is dealt with
    // Files that are open, and whose bookmarks have been moved along with every edit.
    private readonly followed = new Set<string>();
    private readonly edited = new Map<string, vscode.TextDocument>(); // since their content id was calculated
    private readonly timers = new Map<string, NodeJS.Timeout>();
    // Files that have to be checked again after the check that is running, as it began too early to know why.
    private readonly forgotten = new Set<string>();
    // Files that are open, but behind a link that leads out of the open folders. Their bookmarks are left alone,
    // as nothing of such a file may be saved.
    private readonly outside = new Set<string>();
    private readonly confirmed = new Set<string>(); // bookmarks placed by the user, but not recorded yet
    private readonly imported = new Map<string, FileRef>(); // files with imported bookmarks, to be checked
    private readonly subscriptions: Array<{ dispose: () => void }>;
    private isClosed = false;

    // flush hands changes to the tracker that are still held back.
    constructor(
        private readonly list: BookmarkList,
        private readonly tracker: ChangeTracker,
        private readonly folders: WorkspaceFolders,
        private readonly git: GitSource,
        private readonly flush: () => void
    ) {
        this.subscriptions = [
            list.onDidChange(change => this.onListChanged(change)),
            vscode.workspace.onDidOpenTextDocument(document => this.checkDocument(document)),
            vscode.workspace.onDidSaveTextDocument(document => {
                let file = this.folders.locate(document.uri);
                if (file !== undefined) {
                    void this.check(file, true);
                }
            }),
            vscode.workspace.onDidCloseTextDocument(document => {
                this.updateContentIds();
                let file = this.folders.locate(document.uri);
                // it can still be open under a name in other case
                if (file !== undefined && this.findDocument(file) === undefined) {
                    this.followed.delete(fileKey(file));
                    this.outside.delete(fileKey(file));
                    this.list.inFile(file).forEach(({ id }) => this.confirmed.delete(id));
                }
            }),
            vscode.workspace.onDidGrantWorkspaceTrust(() => { void this.checkAll(); }),
        ];
    }

    // Nothing is calculated any more, but what the bookmarks belong to is noted.
    public dispose() {
        if (this.isClosed) {
            return;
        }
        this.updateContentIds();
        this.isClosed = true;
        this.subscriptions.forEach(subscription => subscription.dispose());
        this.timers.forEach(timer => clearTimeout(timer));
        this.snapshots.forEach(snapshot => snapshot.finish());
        this.snapshots.clear();
    }

    // Checks every file with bookmarks.
    public async checkAll() {
        await this.checkFiles(this.list.bookmarks);
    }

    // Not all at once, as each can start git several times.
    private async checkFiles(refs: ReadonlyArray<FileRef>) {
        let files = [...new Map(refs.map(
            ({ folder, path }) => [fileKey({ folder, path }), { folder, path }] as const
        )).values()];
        let next = async (): Promise<void> => {
            for (let file = files.shift(); file !== undefined && !this.isClosed; file = files.shift()) {
                if (await this.folders.checkFile(file) === 'missing') {
                    await this.fileIsMissing(file);
                } else {
                    await this.check(await this.takeOverCase(file));
                }
            }
        };
        await Promise.all(Array.from({ length: checksAtOnce }, next));
    }

    // Renames the file in the bookmarks if only upper and lower case of its name have changed. The old name still works
    // on a disk that ignores the case, so the file isn't missing. Returns the file with its present name.
    private async takeOverCase(file: FileRef): Promise<FileRef> {
        let present = await this.folders.withPresentCase(file);
        if (isSameFile(file, present)) {
            return file;
        }
        await this.settled(fileKey(file));
        if (this.isClosed) {
            return file;
        }
        this.flush();
        this.updateContentIds();
        this.followed.delete(fileKey(file));
        this.tracker.pathRenamed(file, present);
        return present;
    }

    // Returns when the bookmarks of the file are where they belong. Does nothing if the file is missing.
    public async check(file: FileRef, mustRecord: boolean = false): Promise<void> {
        let key = fileKey(file);
        if (this.isClosed || this.list.inFile(file).length === 0) {
            return;
        }
        this.flush();
        if (this.snapshots.has(key)) {
            await this.settled(key);
            return mustRecord || this.forgotten.has(key) ? this.check(file, mustRecord) : undefined;
        }

        let document = this.findDocument(file);
        if (document !== undefined) {
            this.start(file, document.getText(), mustRecord);
            return this.settled(key);
        }
        // its unsaved changes are restored, but not loaded yet
        if (this.isOpenWithChanges(file)) {
            return;
        }
        let content = await this.readFile(file);
        if (content === undefined || this.isClosed) {
            return;
        }
        // it can have been opened in the meantime
        if (this.snapshots.has(key) || this.findDocument(file) !== undefined) {
            return this.check(file, mustRecord);
        }
        this.start(file, content.text, mustRecord);
        return this.settled(key);
    }

    // The bookmarks become dormant, unless git says that the file was renamed.
    public async fileIsMissing(file: FileRef) {
        let renamed = await this.findRenamedFile(file);
        if (this.isClosed) {
            return;
        }
        let isRenamed = renamed !== undefined && await this.folders.checkFile(renamed) === 'ok';
        this.flush(); // a change that is held back would bring the bookmarks back
        if (renamed !== undefined && isRenamed) {
            this.tracker.pathRenamed(file, renamed);
            await this.check(renamed);
        } else {
            this.tracker.pathDeleted(file);
        }
    }

    // For files that were renamed or created in VS Code, and for those in such a folder.
    public checkBelow(path: FileRef) {
        let files = new Map(this.list.bookmarks
            .filter(file => file.folder === path.folder && (file.path === path.path || file.path.startsWith(path.path + '/')))
            .map(file => [fileKey(file), { folder: file.folder, path: file.path }]));
        files.forEach(file => { void this.check(file); });
    }

    // To be called for every edit. The action lets the tracker move the bookmarks.
    public documentChanged(
        document: vscode.TextDocument, file: FileRef, changes: ReadonlyArray<TextChange>,
        lines: TextLines, isOutside: boolean, action: () => void
    ) {
        let key = fileKey(file);
        if (this.outside.has(key)) {
            // it can be a normal file again
            if (isOutside) {
                this.schedule('place ' + key, settleTime, () => { void this.check(file); });
            }
            return;
        }
        let snapshot = this.snapshots.get(key);
        if (!isOutside) {
            action();
            if (snapshot !== undefined) {
                let after = splitLines(document.getText());
                snapshot.edits.push({ edit: new LineEdit(changes, toTextLines(after)), lines: after });
            }
            this.edited.set(key, document);
            this.schedule('typing', typingPause, () => this.updateContentIds());
            return;
        }

        let edit = new LineEdit(changes, lines);
        let isFollowed = this.isFollowed(file);
        let unsure = new Map([...snapshot?.unsure ?? []].filter(([id]) => !snapshot?.movedByUser.has(id)));
        for (let bookmark of this.list.inFile(file)) {
            let isExact = (isFollowed || snapshot !== undefined) && bookmark.state === 'placed' && !bookmark.uncertain && !edit.touches(bookmark.line);
            if (!isExact && !unsure.has(bookmark.id)) {
                unsure.set(bookmark.id, bookmark);
            }
        }
        action();
        let text = Array.from({ length: lines.lineCount }, (_, i) => lines.lineAt(i)).join('\n');
        this.addSnapshot(file, text, unsure, snapshot?.fallback ?? (isFollowed ? 'keep' : 'unchecked'), true);
        this.edited.set(key, document);
        this.schedule('place ' + key, settleTime, () => { void this.run(key); });
        // at once, so that no text of a file outside is saved until then
        void this.leaveIfOutside(key, this.snapshots.get(key) as Snapshot);
    }

    // Notes which contents the bookmarks belong to, for files that were edited.
    public updateContentIds() {
        for (let [key, document] of this.edited) {
            let file = this.folders.locate(document.uri);
            let tracked = file === undefined ? undefined : this.list.getTrackedFile(file);
            if (file !== undefined && tracked !== undefined && this.isFollowed(file) && !this.snapshots.has(key)) {
                let contentId = getContentId(document.getText());
                if (contentId !== tracked.contentId) {
                    this.list.change('tracking', () => this.list.setTrackedFile({ ...tracked, contentId }));
                }
            }
        }
        this.edited.clear();
    }

    private checkDocument(document: vscode.TextDocument) {
        let file = this.folders.locate(document.uri);
        if (file !== undefined && this.list.inFile(file).length > 0 && !this.isFollowed(file)) {
            void this.check(file);
        }
    }

    private isFollowed(file: FileRef): boolean {
        return this.followed.has(fileKey(file)) && this.list.getTrackedFile(file)?.contentId !== undefined;
    }

    private async settled(key: string) {
        for (let snapshot = this.snapshots.get(key); snapshot !== undefined; snapshot = this.snapshots.get(key)) {
            await snapshot.done;
        }
    }

    // Finds out which bookmarks have to be placed. If there is nothing to do, it is done at once.
    private start(file: FileRef, text: string, mustRecord: boolean) {
        let key = fileKey(file);
        let tracked = this.list.getTrackedFile(file);
        let isFollowed = this.isFollowed(file);
        let isChanged = !isFollowed && tracked?.contentId !== getContentId(text);
        let bookmarks = this.list.inFile(file);
        // what the user has just placed in the open file is right, whatever the history says
        let isPlacedNow = (id: string) => this.confirmed.has(id) && this.findDocument(file) !== undefined;
        let unsure = isChanged ? bookmarks.filter(({ id }) => !isPlacedNow(id)) : [];
        this.addSnapshot(
            file, text, new Map(unsure.map(bookmark => [bookmark.id, bookmark])),
            // A later change inherits this. If all positions are right so far, the tracker can follow it from here.
            !isChanged ? 'keep' : tracked?.contentId === undefined ? 'unchecked' : 'changed',
            mustRecord || isChanged || bookmarks.some(({ id }) => this.confirmed.has(id))
                || !isRecorded(tracked, bookmarks.filter(isCertain).map(({ id }) => id))
        );
        void this.run(key);
    }

    private addSnapshot(
        file: FileRef, text: string, unsure: Snapshot['unsure'], fallback: Snapshot['fallback'], mustRecord: boolean
    ) {
        let key = fileKey(file);
        let finish = () => { };
        let done = new Promise<void>(resolve => { finish = resolve; });
        if (!this.snapshots.has(key)) {
            this.forgotten.delete(key); // this check knows about it
        }
        this.snapshots.get(key)?.finish();
        this.snapshots.set(key, {
            file, text, unsure, fallback, mustRecord, done, finish,
            bookmarks: this.list.inFile(file), edits: [], movedByUser: new Set(),
        });
    }

    private async run(key: string) {
        let snapshot = this.snapshots.get(key);
        if (snapshot === undefined) {
            return;
        }
        // If the file was edited and saved since, the later content is the one git can compare.
        let document = this.findDocument(snapshot.file);
        if (snapshot.edits.length > 0 && document?.isDirty === false) {
            let unsure = new Map([...snapshot.unsure].filter(([id]) => !snapshot?.movedByUser.has(id)));
            this.addSnapshot(snapshot.file, document.getText(), unsure, snapshot.fallback, true);
            snapshot = this.snapshots.get(key) as Snapshot;
        }

        try {
            await this.place(key, snapshot);
        } finally {
            if (this.snapshots.get(key) === snapshot) {
                this.snapshots.delete(key);
            }
            snapshot.finish();
        }
    }

    // If the file is behind a link that leads out of the open folders, its bookmarks get back what they had before
    // the snapshot, and are left alone from then on.
    private async leaveIfOutside(key: string, snapshot: Snapshot): Promise<boolean> {
        if (!await this.folders.leadsOutside(snapshot.file)) {
            this.outside.delete(key);
            return false;
        }
        this.flush();
        if (this.isClosed || this.snapshots.get(key) !== snapshot) {
            return true; // a later snapshot has taken over what was before
        }
        this.outside.add(key);
        this.followed.delete(key);
        this.edited.delete(key);
        this.tracker.correct(() => {
            for (let bookmark of snapshot.bookmarks) {
                let { id } = bookmark;
                let before = snapshot.unsure.get(id) ?? bookmark;
                if (snapshot.movedByUser.has(id)) {
                    continue;
                }
                if (this.list.getBookmark(id) === undefined) {
                    this.list.restoreBookmark(before);
                } else {
                    let { line, column, lineText, presentLineText, state, uncertain } = before;
                    this.list.setPosition(id, { line, column, lineText, presentLineText, state, uncertain });
                }
            }
        });
        return true;
    }

    private async place(key: string, snapshot: Snapshot) {
        if (await this.leaveIfOutside(key, snapshot)) {
            return;
        }
        let { file, bookmarks, unsure } = snapshot;
        let lines = splitLines(snapshot.text);
        let tracked = this.list.getTrackedFile(file) ?? { ...file, versions: [], placements: [] };
        let signal = AbortSignal.timeout(gitTimeout);

        let gitFile: GitFile | undefined;
        let found = new Map<string, FoundLine>();
        let absent = new Set<string>(); // according to git
        let inHead: Awaited<ReturnType<GitFile['describeInHead']>> = [];
        let certain = new Array<{ id: string, line: number }>();
        if (unsure.size > 0 || snapshot.mustRecord) {
            gitFile = await withSignal(this.openInGit(file, snapshot.text, signal), signal);
        }
        for (let bookmark of bookmarks) {
            let before = unsure.get(bookmark.id);
            let result = before && await gitFile?.place(tracked, bookmark.id, before.lineText);
            if (result === 'absent') {
                absent.add(bookmark.id);
            }
            if (before !== undefined && result === undefined && snapshot.fallback !== 'keep'
                // without git, there is no telling whether a removed line is back
                && (bookmark.state === 'placed' || snapshot.fallback === 'unchecked')) {
                result = placeByText(bookmark, toTextLines(lines), snapshot.fallback === 'unchecked');
            }
            // the tracker puts it at the end of the replaced block, but the file has become too short for it
            if (before !== undefined && result === undefined && snapshot.fallback === 'keep'
                && bookmark.uncertain && before.line >= lines.length) {
                result = 'absent';
            }
            // for git, a line break at the end doesn't begin another line
            if (result !== undefined && result !== 'absent' && result.line >= lines.length) {
                result = { line: lines.length - 1, uncertain: true };
            }
            if (result !== undefined) {
                found.set(bookmark.id, result);
            }
            let place = found.get(bookmark.id)
                ?? (bookmark.state === 'dormant' ? 'absent' : { line: bookmark.line, uncertain: bookmark.uncertain });
            if (place !== 'absent' && !place.uncertain && place.line < lines.length) {
                certain.push({ id: bookmark.id, line: place.line });
            }
        }
        if (gitFile !== undefined) {
            inHead = await gitFile.describeInHead(certain.map(({ line }) => line));
        }

        // Reading the document below must not run ahead of the positions.
        this.flush();
        // a later change replaces this one, and everything unsure is passed on to it
        if (this.snapshots.get(key) !== snapshot || this.isClosed || this.list.inFile(file).length === 0) {
            return;
        }
        let isMoved = (id: string) => {
            let bookmark = this.list.getBookmark(id);
            return bookmark === undefined || fileKey(bookmark) !== key || snapshot.movedByUser.has(id);
        };
        let document = this.findDocument(file);
        let current = document === undefined ? lines : splitLines(document.getText());
        // if git was too slow, it is tried again at the next check
        let mustCheckAgain = signal.aborted && unsure.size > 0 || this.forgotten.has(key);

        this.tracker.correct(() => {
            for (let { id, state } of bookmarks) {
                let place = found.get(id);
                // the file was deleted in the meantime
                let isGone = state === 'placed' && this.list.getBookmark(id)?.state === 'dormant';
                if (place !== undefined && !isMoved(id) && !isGone) {
                    this.move(id, place, unsure.get(id) as Bookmark, lines, snapshot.edits);
                }
            }
            for (let { id, line, lineText, state, uncertain } of this.list.inFile(file)) {
                if (state === 'dormant') {
                    continue;
                }
                let presentLineText = line < current.length ? normalizeLineText(current[line]) : undefined;
                if (uncertain) {
                    this.list.setPosition(id, { presentLineText });
                } else if (lineText === undefined) {
                    // it is unknown if saving it is turned off, but cut and paste needs it
                    this.list.setPosition(id, { lineText: presentLineText });
                }
            }

            let updated: TrackedFile = this.list.getTrackedFile(file) ?? { ...file, versions: [], placements: [] };
            if (gitFile?.isSaved) {
                let seen = certain.map(({ id, line }, i) => ({
                    bookmark: id, line, confirmed: this.confirmed.has(id), inHead: inHead[i]
                }));
                let gone = [...absent].map(id => ({ bookmark: id, line: null, confirmed: false }));
                let recorded = [...seen, ...gone].filter(({ bookmark }) => !isMoved(bookmark));
                updated = recordPlacements(updated, gitFile.version, recorded);
            }
            if (gitFile === undefined || gitFile.isSaved) {
                certain.filter(({ id }) => !snapshot.movedByUser.has(id)).forEach(({ id }) => this.confirmed.delete(id));
            }
            let contentId = mustCheckAgain ? undefined : getContentId(current.join('\n'));
            if (updated !== this.list.getTrackedFile(file) || updated.contentId !== contentId) {
                this.list.setTrackedFile({ ...updated, contentId });
            }
        });
        if (document !== undefined) {
            this.followed.add(key);
        }
    }

    // Lines typed or deleted since the snapshot are taken into account.
    private move(id: string, place: FoundLine, before: Bookmark, lines: ReadonlyArray<string>, edits: Snapshot['edits']) {
        if (place === 'absent') {
            this.list.setPosition(id, { state: 'dormant', uncertain: false, line: before.line, lineText: before.lineText });
            return;
        }
        let line = place.line;
        for (let { edit, lines: after } of edits) {
            let result = edit.follow(line, lines[line].trim() === '');
            if (result.kind !== 'kept') {
                return; // the tracker has decided what to do
            }
            line = result.line;
            lines = after;
        }
        if (line < lines.length) {
            this.list.setPosition(id, {
                line,
                state: 'placed',
                uncertain: place.uncertain,
                lineText: place.uncertain ? before.lineText : normalizeLineText(lines[line]),
            });
        }
    }

    private onListChanged({ cause, positions, forgotten }: ListChange) {
        [...forgotten].filter(key => this.snapshots.has(key)).forEach(key => this.forgotten.add(key));
        if (cause === 'tracking' || positions.size === 0) {
            return;
        }
        this.snapshots.forEach(({ movedByUser }) => positions.forEach(id => movedByUser.add(id)));
        let files = new Map<string, FileRef>();
        for (let id of positions) {
            let bookmark = this.list.getBookmark(id);
            if (bookmark === undefined || bookmark.state === 'dormant' && cause === 'user') {
                this.confirmed.delete(id);
                continue;
            }
            files.set(fileKey(bookmark), { folder: bookmark.folder, path: bookmark.path });
            if (cause === 'user') {
                this.confirmed.add(id);
            }
        }
        if (cause === 'import') {
            this.list.change('tracking', () => files.forEach(file => this.list.forgetContent(file)));
            files.forEach((file, key) => this.imported.set(key, file));
            this.schedule('import', settleTime, () => {
                let imported = [...this.imported.values()];
                this.imported.clear();
                void this.checkFiles(imported);
            });
            return;
        }
        for (let [key, file] of files) {
            // a check that is running began without them, so there is another one afterwards
            this.schedule('record ' + key, settleTime, () => { void this.check(file, true); });
        }
    }

    // One timer for each purpose and file, which starts again with each call.
    private schedule(key: string, delay: number, action: () => void) {
        clearTimeout(this.timers.get(key));
        this.timers.set(key, setTimeout(() => {
            this.timers.delete(key);
            action();
        }, delay));
    }

    // -- files --

    private findDocument(file: FileRef): vscode.TextDocument | undefined {
        let documents = vscode.workspace.textDocuments.filter(document => !document.isClosed);
        let uri = this.folders.getUri(file)?.toString();
        return documents.find(document => document.uri.toString() === uri)
            ?? documents.find(document => this.isAt(document.uri, file));
    }

    private isOpenWithChanges(file: FileRef): boolean {
        return vscode.window.tabGroups.all.some(({ tabs }) => tabs.some(({ input, isDirty }) =>
            isDirty && input instanceof vscode.TabInputText && this.isAt(input.uri, file)
        ));
    }

    private isAt(uri: vscode.Uri, file: FileRef): boolean {
        let found = this.folders.locate(uri);
        return found !== undefined && isSameFile(found, file);
    }

    // Undefined if the file can't be read, or must not be.
    private async readFile(file: FileRef): Promise<{ text: string, bytes: Uint8Array } | undefined> {
        let uri = this.folders.getUri(file);
        if (uri === undefined || await this.folders.checkFile(file) !== 'ok') {
            return undefined;
        }
        try {
            if ((await vscode.workspace.fs.stat(uri)).size > maxFileSize) {
                return undefined;
            }
            let bytes = await vscode.workspace.fs.readFile(uri);
            let text = decode(bytes, uri);
            // only VS Code knows which encoding to use
            return { bytes, text: text ?? (await vscode.workspace.openTextDocument(uri)).getText() };
        } catch {
            return undefined;
        }
    }

    // -- git --

    private async openInGit(file: FileRef, text: string, signal: AbortSignal): Promise<GitFile | undefined> {
        // git doesn't take a single CR for a line break, but VS Code does
        if (/\r(?!\n)/.test(text)) {
            return undefined;
        }
        let repository = await this.openRepository(file, signal);
        if (repository === undefined) {
            return undefined;
        }
        let content = await this.readFile(file);
        if (content === undefined) {
            return undefined;
        }
        // VS Code may not have noticed yet that the file changed
        let isSaved = isSameText(content.text, text);
        let bytes = isSaved ? content.bytes : Buffer.from(text, 'utf8');
        return GitFile.open(repository.git, repository.repository, file.path, bytes, isSaved, signal);
    }

    private async findRenamedFile(file: FileRef): Promise<FileRef | undefined> {
        let tracked = this.list.getTrackedFile(file);
        if (tracked === undefined || tracked.versions.length === 0) {
            return undefined;
        }
        let signal = AbortSignal.timeout(gitTimeout);
        let search = async () => {
            let found = await this.openRepository(file, signal);
            return found && findRenamed(found.git, found.repository, tracked as TrackedFile, signal);
        };
        let renamed = await withSignal(search(), signal);
        let target = renamed === undefined ? undefined : { folder: file.folder, path: renamed };
        return target !== undefined && this.folders.getUri(target) !== undefined ? target : undefined;
    }

    // The directory of a missing file may be gone too, so the closest one that is there is used.
    private async openRepository(
        file: FileRef, signal: AbortSignal
    ): Promise<{ git: Git, repository: Repository } | undefined> {
        let folder = this.list.getFolder(file.folder);
        let uri = folder === undefined ? undefined : vscode.Uri.parse(folder.uri);
        let git = uri?.scheme === 'file' ? await this.git.getGit() : undefined;
        // git must not run in a repository outside either
        if (uri === undefined || git === undefined || await this.folders.leadsOutside(file)) {
            return undefined;
        }
        let relative = file.path;
        do {
            relative = relative.includes('/') ? relative.substring(0, relative.lastIndexOf('/')) : '';
            let directory = path.join(uri.fsPath, relative);
            let isThere = await vscode.workspace.fs.stat(vscode.Uri.file(directory)).then(() => true, () => false);
            if (isThere) {
                let repository = await openRepository(git, directory, relative, signal);
                return repository && { git, repository };
            }
        } while (relative !== '' && !signal.aborted);
        return undefined;
    }
}

function isCertain({ state, uncertain }: Bookmark): boolean {
    return state === 'placed' && !uncertain;
}

function toTextLines(lines: ReadonlyArray<string>): TextLines {
    return { lineCount: lines.length, lineAt: line => lines[line] };
}

function isSameText(a: string, b: string): boolean {
    return a === b || a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
}

// Undefined if the file isn't in UTF-8, or VS Code is set to read it as something else.
function decode(bytes: Uint8Array, uri: vscode.Uri): string | undefined {
    let encoding = vscode.workspace.getConfiguration('files', uri).get<string>('encoding') ?? 'utf8';
    if (!encoding.startsWith('utf8')) {
        return undefined;
    }
    try {
        let text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return text.includes('\0') ? undefined : text;
    } catch {
        return undefined;
    }
}

// Gives up waiting when the time is over, also for things that can't be stopped.
function withSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            resolve(undefined);
            return;
        }
        signal.addEventListener('abort', () => resolve(undefined), { once: true });
        promise.then(resolve, reject);
    });
}
