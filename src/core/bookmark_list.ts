import { randomBytes } from 'crypto';
import { IgnoresCase, isSameLocation, OpenFolder, outermostFolders, relativePath } from './locations';
import {
    Bookmark, cleanText, FileRef, fileKey, FileVersion, Folder, Group, GroupIcon, isSafeRelativePath,
    isSameFile, maxBookmarks, maxGroupNameLength, maxGroups, maxLabelLength, maxUnicodeMarkerLength, normalizeColor, rebasePath, shorten,
    TrackedFile
} from './model';

export interface ListData {
    readonly folders: ReadonlyArray<Folder>;
    readonly groups: ReadonlyArray<Group>;
    readonly bookmarks: ReadonlyArray<Bookmark>;
    readonly trackedFiles?: ReadonlyArray<TrackedFile>;
}

// What caused a change. 'import': the user brought bookmarks from elsewhere, whose lines weren't compared
// with the files yet. Tracking is saved with a delay, everything else at once.
export type ChangeCause = 'user' | 'import' | 'tracking';

export interface ListChange {
    readonly cause: ChangeCause;
    readonly bookmarks: ReadonlySet<string>; // ids of added, changed and deleted bookmarks
    readonly positions: ReadonlySet<string>; // ids of those that were moved or deleted
    readonly groups: boolean;
    readonly activeGroup: boolean;
    readonly folders: boolean;
    readonly tracking: boolean;
    readonly forgotten: ReadonlySet<string>; // keys of files to be checked again, even if they look unchanged
}

export type NewBookmark = Pick<Bookmark, 'group' | 'folder' | 'path' | 'line' | 'column' | 'label' | 'lineText'>
    & Partial<Pick<Bookmark, 'presentLineText' | 'uncertain'>>;
export type PositionChange = Partial<Pick<
    Bookmark, 'folder' | 'path' | 'line' | 'column' | 'lineText' | 'presentLineText' | 'state' | 'uncertain'
>>;

export interface GroupCounts {
    readonly placed: number;
    readonly dormant: number;
    readonly inMissingFolders: number;
}

export interface MergeResult {
    readonly added: number;
    readonly alreadyPresent: number;
}

export type GroupNameProblem = 'empty' | 'too long' | 'taken' | 'invalid';

export function newId(): string {
    return randomBytes(9).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
}

class PendingChange {
    public bookmarks = new Set<string>();
    public positions = new Set<string>();
    public groups = false;
    public activeGroup = false;
    public folders = false;
    public tracking = false;
    public forgotten = new Set<string>();

    constructor(public cause: ChangeCause) { }

    public isEmpty(): boolean {
        return this.bookmarks.size === 0
            && !this.groups && !this.activeGroup && !this.folders && !this.tracking && this.forgotten.size === 0;
    }
}

// All bookmarks and groups of a workspace. The only place that changes them.
// Bookmarks of missing folders are kept, but left out of every query that doesn't say otherwise.
export class BookmarkList {
    private folderMap = new Map<string, Folder>();
    private openFolders = new Array<string>();
    private groupMap = new Map<string, Group>();
    private bookmarkMap = new Map<string, Bookmark>();
    private trackedFileMap = new Map<string, TrackedFile>();
    private activeGroupId: string;

    private sorted: ReadonlyArray<Bookmark> | undefined;
    private byFile: Map<string, ReadonlyArray<Bookmark>> | undefined;
    private byLowerCase: Map<string, FileRef> | undefined; // files with bookmarks

    private listeners = new Set<(change: ListChange) => void>();
    private pending: PendingChange | undefined;

    constructor(data: ListData, firstGroup: { name: string } & GroupIcon) {
        data.folders.forEach(folder => this.folderMap.set(folder.id, folder));
        this.openFolders = data.folders.map(folder => folder.id);
        data.groups.forEach(group => this.groupMap.set(group.id, group));
        data.bookmarks.forEach(bookmark => this.bookmarkMap.set(bookmark.id, bookmark));
        (data.trackedFiles ?? [])
            .filter(file => this.folderMap.has(file.folder))
            .forEach(file => this.trackedFileMap.set(fileKey(file), file));

        if (this.groupMap.size === 0) {
            let group = { id: newId(), name: firstGroup.name, ...cleanIcon(firstGroup) };
            this.groupMap.set(group.id, group);
        }
        this.activeGroupId = this.groups[0].id;
        this.pruneTracking();
    }

    // -- queries --

    public get folders(): ReadonlyArray<Folder> {
        return this.openFolders.map(id => this.folderMap.get(id) as Folder);
    }

    public get missingFolders(): ReadonlyArray<Folder> {
        return [...this.folderMap.values()].filter(folder => !this.openFolders.includes(folder.id));
    }

    public get groups(): ReadonlyArray<Group> {
        return [...this.groupMap.values()];
    }

    public get activeGroup(): Group {
        return this.groupMap.get(this.activeGroupId) as Group;
    }

    // In order: folder, path, line, column. Dormant ones are included.
    public get bookmarks(): ReadonlyArray<Bookmark> {
        if (this.sorted === undefined) {
            let open = new Set(this.openFolders);
            this.sorted = [...this.bookmarkMap.values()]
                .filter(bookmark => open.has(bookmark.folder))
                .sort((a, b) => this.comparePositions(a, b));
        }
        return this.sorted;
    }

    public get trackedFiles(): ReadonlyArray<TrackedFile> {
        return [...this.trackedFileMap.values()];
    }

    // Everything there is to save, bookmarks of missing folders included.
    public getData(): ListData {
        return {
            folders: [...this.folderMap.values()],
            groups: this.groups,
            bookmarks: [...this.bookmarkMap.values()],
            trackedFiles: this.trackedFiles,
        };
    }

    public getBookmark(id: string): Bookmark | undefined {
        return this.bookmarkMap.get(id);
    }

    public getGroup(id: string): Group | undefined {
        return this.groupMap.get(id);
    }

    public getFolder(id: string): Folder | undefined {
        return this.folderMap.get(id);
    }

    public getTrackedFile(file: FileRef): TrackedFile | undefined {
        return this.trackedFileMap.get(fileKey(file));
    }

    public findGroup(name: string): Group | undefined {
        return this.groups.find(group => group.name === name);
    }

    // Dormant bookmarks are included, in order of their last known line.
    public inFile(file: FileRef): ReadonlyArray<Bookmark> {
        if (this.byFile === undefined) {
            let byFile = new Map<string, Array<Bookmark>>();
            for (let bookmark of this.bookmarks) {
                let key = fileKey(bookmark);
                let list = byFile.get(key);
                if (list === undefined) {
                    byFile.set(key, [bookmark]);
                } else {
                    list.push(bookmark);
                }
            }
            this.byFile = byFile;
        }
        return this.byFile.get(fileKey(file)) ?? [];
    }

    // The file as its bookmarks name it, if that differs only in upper and lower case. For disks that ignore the case.
    public withKnownCase(file: FileRef): FileRef {
        if (this.inFile(file).length > 0) {
            return file;
        }
        this.byLowerCase ??= new Map(this.bookmarks.map(
            ({ folder, path }) => [fileKey({ folder, path: path.toLowerCase() }), { folder, path }] as const
        ));
        return this.byLowerCase.get(fileKey({ folder: file.folder, path: file.path.toLowerCase() })) ?? file;
    }

    public onLine(file: FileRef, line: number): ReadonlyArray<Bookmark> {
        return this.inFile(file).filter(bookmark => bookmark.state === 'placed' && bookmark.line === line);
    }

    public countInGroup(group: string): GroupCounts {
        let counts = { placed: 0, dormant: 0, inMissingFolders: 0 };
        for (let bookmark of this.bookmarkMap.values()) {
            if (bookmark.group !== group) {
                continue;
            }
            if (!this.openFolders.includes(bookmark.folder)) {
                counts.inMissingFolders++;
            } else if (bookmark.state === 'dormant') {
                counts.dormant++;
            } else {
                counts.placed++;
            }
        }
        return counts;
    }

    // Which limit would be exceeded by adding this many. Dormant bookmarks and those of missing folders count too.
    // Only for what is new: bringing back bookmarks must never fail.
    public exceededLimit(added: { bookmarks?: number, groups?: number, deleted?: number }): 'bookmarks' | 'groups' | undefined {
        let { bookmarks = 0, groups = 0, deleted = 0 } = added;
        if (bookmarks > 0 && this.bookmarkMap.size - deleted + bookmarks > maxBookmarks) {
            return 'bookmarks';
        }
        return groups > 0 && this.groupMap.size + groups > maxGroups ? 'groups' : undefined;
    }

    public comparePositions(
        a: FileRef & { line: number, column: number },
        b: FileRef & { line: number, column: number }
    ): number {
        return this.openFolders.indexOf(a.folder) - this.openFolders.indexOf(b.folder)
            || comparePaths(a.path, b.path)
            || a.line - b.line
            || a.column - b.column;
    }

    public checkGroupName(name: string, except?: string): GroupNameProblem | undefined {
        if (name.trim() === '') {
            return 'empty';
        }
        if (name.length > maxGroupNameLength) {
            return 'too long';
        }
        if (cleanText(name) !== name) {
            return 'invalid';
        }
        let existing = this.findGroup(name);
        return existing !== undefined && existing.id !== except ? 'taken' : undefined;
    }

    // -- changes --

    public onDidChange(listener: (change: ListChange) => void): { dispose: () => void } {
        this.listeners.add(listener);
        return { dispose: () => { this.listeners.delete(listener); } };
    }

    // Makes everything done in the action one change, reported with one event at the end.
    // If actions are nested, the outermost one counts.
    public change<T>(cause: ChangeCause, action: () => T): T {
        if (this.pending !== undefined) {
            return action();
        }

        let pending = new PendingChange(cause);
        this.pending = pending;
        try {
            return action();
        } finally {
            if (pending.positions.size > 0) {
                this.pruneTracking();
            }
            this.pending = undefined;
            if (!pending.isEmpty()) {
                this.listeners.forEach(listener => listener(pending));
            }
        }
    }

    public addGroup(name: string, icon: GroupIcon): Group {
        this.requireGroupName(name);
        let group: Group = { id: newId(), name, ...cleanIcon(icon) };
        this.record(pending => {
            this.groupMap.set(group.id, group);
            pending.groups = true;
        });
        return group;
    }

    public renameGroup(id: string, name: string) {
        this.requireGroupName(name, id);
        this.updateGroup(id, { name });
    }

    public setGroupIcon(id: string, icon: Partial<GroupIcon>) {
        this.updateGroup(id, cleanIcon({ ...this.requireGroup(id), ...icon }));
    }

    public setActiveGroup(id: string) {
        this.requireGroup(id);
        if (this.activeGroupId === id) {
            return;
        }
        this.record(pending => {
            this.activeGroupId = id;
            pending.activeGroup = true;
        });
    }

    // Deletes the group's bookmarks too, dormant ones and those of missing folders included.
    // There is always at least one group, so deleting the last one adds an empty one.
    public deleteGroup(id: string, replacement: { name: string } & GroupIcon) {
        this.requireGroup(id);
        this.change('user', () => {
            this.deleteBookmarks(
                [...this.bookmarkMap.values()].filter(bookmark => bookmark.group === id).map(bookmark => bookmark.id)
            );
            this.record(pending => {
                this.groupMap.delete(id);
                pending.groups = true;
            });
            if (this.groupMap.size === 0) {
                this.addGroup(replacement.name, replacement);
            }
            if (this.activeGroupId === id) {
                this.setActiveGroup(this.groups[0].id);
            }
        });
    }

    public addBookmark(bookmark: NewBookmark): Bookmark {
        let added: Bookmark = {
            ...bookmark, id: newId(), label: cleanLabel(bookmark.label), state: 'placed', uncertain: bookmark.uncertain ?? false
        };
        this.restoreBookmark(added);
        return added;
    }

    // Adds a complete bookmark, or puts back an earlier version of an existing one.
    public restoreBookmark(bookmark: Bookmark) {
        this.requireGroup(bookmark.group);
        this.requireFolder(bookmark.folder);
        requirePath(bookmark.path);
        this.record(pending => {
            this.bookmarkMap.set(bookmark.id, bookmark);
            pending.bookmarks.add(bookmark.id);
            pending.positions.add(bookmark.id);
        });
    }

    public deleteBookmarks(ids: Iterable<string>) {
        this.record(pending => {
            for (let id of ids) {
                if (this.bookmarkMap.delete(id)) {
                    pending.bookmarks.add(id);
                    pending.positions.add(id);
                }
            }
        });
    }

    public setLabel(id: string, label: string | undefined) {
        this.updateBookmark(id, { label: cleanLabel(label) });
    }

    public moveToGroup(ids: Iterable<string>, group: string) {
        this.requireGroup(group);
        this.change('user', () => {
            for (let id of ids) {
                this.updateBookmark(id, { group });
            }
        });
    }

    // Changes where a bookmark is, or how sure we are about it.
    public setPosition(id: string, position: PositionChange) {
        if (position.folder !== undefined) {
            this.requireFolder(position.folder);
        }
        if (position.path !== undefined) {
            requirePath(position.path);
        }
        this.updateBookmark(id, position);
    }

    // Sets which folders are open, in the order of the Explorer. Known folders that are not among them are missing.
    public setOpenFolders(folders: ReadonlyArray<Folder>) {
        let ids = folders.map(folder => folder.id);
        let isSame = ids.length === this.openFolders.length
            && folders.every((folder, i) => {
                let known = this.folderMap.get(folder.id);
                return folder.id === this.openFolders[i] && known?.name === folder.name && known?.uri === folder.uri;
            });
        if (isSame) {
            return;
        }
        this.record(pending => {
            folders.forEach(folder => this.folderMap.set(folder.id, folder));
            this.openFolders = ids;
            pending.folders = true;
        });
    }

    // Takes over the folders VS Code has open. Folders are recognised by their location. When an outer folder
    // was opened or closed, the bookmarks inside the inner one move to the folder that owns them now.
    // Missing folders without bookmarks are forgotten.
    public updateFolders(open: ReadonlyArray<OpenFolder>, ignoresCase: IgnoresCase) {
        this.change('tracking', () => {
            let known = [...this.folderMap.values()];
            let folders = outermostFolders(open, ignoresCase).map(({ name, uri }) => ({
                id: known.find(folder => isSameLocation(folder.uri, uri, ignoresCase(uri)))?.id ?? newId(), name, uri
            }));
            this.setOpenFolders(folders);

            for (let missing of this.missingFolders) {
                for (let folder of folders) {
                    let ignoreCase = ignoresCase(folder.uri);
                    let pathInFolder = relativePath(folder.uri, missing.uri, ignoreCase);
                    let pathInMissing = relativePath(missing.uri, folder.uri, ignoreCase);
                    if (pathInFolder !== undefined) {
                        this.movePath({ folder: missing.id, path: '' }, { folder: folder.id, path: pathInFolder }, ignoreCase);
                    } else if (pathInMissing !== undefined) {
                        this.movePath({ folder: missing.id, path: pathInMissing }, { folder: folder.id, path: '' }, ignoreCase);
                    }
                }
                this.forgetEmptyFolder(missing.id);
            }
        });
    }

    // Moves the bookmarks of a missing folder to an open folder, or to a subfolder of one if the path isn't empty.
    // As in an import, a bookmark is left out if its group already has one there with the same label.
    // Returns how many were left out. Whether the files exist in the new place is for the caller to check.
    public moveMissingFolder(id: string, to: FileRef): number {
        this.requireMissingFolder(id);
        if (!this.openFolders.includes(to.folder)) {
            throw new Error('The folder is not open');
        }
        if (to.path !== '') {
            requirePath(to.path);
        }
        return this.change('user', () => {
            let present = this.bookmarkKeys(bookmark => bookmark.folder !== id);
            let repeated = [...this.bookmarkMap.values()].filter(bookmark => {
                let path = bookmark.folder === id ? rebasePath(bookmark.path, '', to.path) : undefined;
                return path !== undefined && present.has(bookmarkKey({ ...bookmark, folder: to.folder, path }));
            });
            this.deleteBookmarks(repeated.map(bookmark => bookmark.id));
            this.movePath({ folder: id, path: '' }, to);
            this.forgetEmptyFolder(id);
            return repeated.length;
        });
    }

    // Adds the contents of another list, which has to be checked already. Groups are matched by name and folders
    // by location. Folders that are not known yet count as missing until the next updateFolders.
    public merge(data: ListData, ignoresCase: IgnoresCase): MergeResult {
        return this.change('user', () => {
            let folders = new Map<string, string>();
            let groups = new Map<string, string>();
            let bookmarks = new Map<string, string>();
            let present = this.bookmarkKeys(() => true);
            let alreadyPresent = 0;

            for (let folder of data.folders) {
                let known = [...this.folderMap.values()].find(({ uri }) => isSameLocation(uri, folder.uri, ignoresCase(uri)));
                let id = known?.id ?? freeId(folder.id, this.folderMap);
                folders.set(folder.id, id);
                if (known === undefined) {
                    this.record(pending => {
                        this.folderMap.set(id, { ...folder, id });
                        pending.folders = true;
                    });
                }
            }
            for (let group of data.groups) {
                let known = this.findGroup(group.name);
                let id = known?.id ?? freeId(group.id, this.groupMap);
                groups.set(group.id, id);
                if (known === undefined) {
                    this.record(pending => {
                        this.groupMap.set(id, { ...group, id });
                        pending.groups = true;
                    });
                }
            }
            for (let bookmark of data.bookmarks) {
                let added: Bookmark = {
                    ...bookmark,
                    id: freeId(bookmark.id, this.bookmarkMap),
                    folder: folders.get(bookmark.folder) ?? '',
                    group: groups.get(bookmark.group) ?? '',
                };
                if (present.has(bookmarkKey(added))) {
                    alreadyPresent++;
                    continue;
                }
                bookmarks.set(bookmark.id, added.id);
                this.restoreBookmark(added);
            }
            for (let file of data.trackedFiles ?? []) {
                let folder = folders.get(file.folder);
                let placements = file.placements.flatMap(placement => {
                    let id = bookmarks.get(placement.bookmark);
                    return id === undefined ? [] : [{ ...placement, bookmark: id }];
                });
                if (folder !== undefined && placements.length > 0) {
                    this.addTrackedFile({ ...file, folder, placements });
                }
            }
            return { added: bookmarks.size, alreadyPresent };
        });
    }

    // Forgets a missing folder, together with its bookmarks.
    public deleteMissingFolder(id: string) {
        this.requireMissingFolder(id);
        this.change('user', () => {
            this.deleteBookmarks(
                [...this.bookmarkMap.values()].filter(bookmark => bookmark.folder === id).map(bookmark => bookmark.id)
            );
            this.forgetEmptyFolder(id);
        });
    }

    public setTrackedFile(file: TrackedFile) {
        this.record(pending => {
            this.trackedFileMap.set(fileKey(file), file);
            pending.tracking = true;
        });
    }

    public deleteTrackedFile(file: FileRef) {
        this.record(pending => {
            if (this.trackedFileMap.delete(fileKey(file))) {
                pending.tracking = true;
            }
        });
    }

    // For when a file was renamed. Its earlier versions keep their paths, unless they are of another folder.
    public moveTrackedFile(from: FileRef, to: FileRef) {
        let file = this.getTrackedFile(from);
        if (file === undefined || isSameFile(from, to)) {
            return;
        }
        this.deleteTrackedFile(from);
        this.addTrackedFile({
            ...file, folder: to.folder, path: to.path,
            versions: from.folder === to.folder
                ? file.versions
                : file.versions.map(version => ({ ...version, path: to.path })),
        });
    }

    // Makes sure that a file is compared with its bookmarks again, even if it looks unchanged.
    public forgetContent(file: FileRef) {
        this.record(pending => { pending.forgotten.add(fileKey(file)); });
        let tracked = this.getTrackedFile(file);
        if (tracked?.contentId !== undefined) {
            this.setTrackedFile({ ...tracked, contentId: undefined });
        }
    }

    // For bookmarks that the user moved to another line or replaced, which have nothing to do with the earlier ones.
    public forgetPlacements(ids: Iterable<string>) {
        let forgotten = new Set(ids);
        for (let file of this.trackedFiles) {
            let placements = file.placements.filter(({ bookmark }) => !forgotten.has(bookmark));
            if (placements.length < file.placements.length) {
                this.setTrackedFile(withPlacements(file, placements));
            }
        }
    }

    private updateBookmark(id: string, values: Partial<Bookmark>) {
        let old = this.bookmarkMap.get(id);
        if (old === undefined) {
            throw new Error('Unknown bookmark');
        }
        let updated: Bookmark = { ...old, ...values };
        let changed = (Object.keys(values) as Array<keyof Bookmark>).filter(key => updated[key] !== old?.[key]);
        if (changed.length === 0) {
            return;
        }
        this.record(pending => {
            this.bookmarkMap.set(id, updated);
            pending.bookmarks.add(id);
            if (changed.some(key => !['label', 'group', 'lineText', 'presentLineText'].includes(key))) {
                pending.positions.add(id);
            }
        });
    }

    private updateGroup(id: string, values: Partial<Group>) {
        let old = this.requireGroup(id);
        let updated: Group = { ...old, ...values };
        if ((Object.keys(values) as Array<keyof Group>).every(key => updated[key] === old[key])) {
            return;
        }
        this.record(pending => {
            this.groupMap.set(id, updated);
            pending.groups = true;
        });
    }

    // Bookmarks whose new path would not be a valid one stay where they are.
    private movePath(from: FileRef, to: FileRef, ignoreCase: boolean = false) {
        let newPath = (path: string): string | undefined => {
            let result = rebasePath(path, from.path, to.path, ignoreCase);
            return result !== undefined && isSafeRelativePath(result) ? result : undefined;
        };
        for (let bookmark of [...this.bookmarkMap.values()]) {
            let path = bookmark.folder === from.folder ? newPath(bookmark.path) : undefined;
            if (path !== undefined) {
                this.setPosition(bookmark.id, { folder: to.folder, path });
            }
        }
        for (let file of this.trackedFiles) {
            let path = file.folder === from.folder ? newPath(file.path) : undefined;
            if (path === undefined) {
                continue;
            }
            // versions from the time when the file was outside the new folder can't be described any more
            let versions = file.versions.flatMap(version => {
                let versionPath = newPath(version.path);
                return versionPath === undefined ? [] : [{ ...version, path: versionPath }];
            });
            let ids = new Set(versions.map(version => version.id));
            this.deleteTrackedFile(file);
            this.addTrackedFile({
                ...file, folder: to.folder, path, versions,
                placements: file.placements.filter(placement => ids.has(placement.version)),
            });
        }
    }

    // Adds to what is known about the file already, if there is anything.
    private addTrackedFile(file: TrackedFile) {
        let known = this.getTrackedFile(file);
        if (known === undefined) {
            this.setTrackedFile(file);
            return;
        }
        let versions = [...known.versions];
        let ids = new Map<number, number>();
        for (let version of file.versions) {
            let same = versions.find(({ blob, commit, path }) =>
                blob === version.blob && commit === version.commit && path === version.path
            );
            if (same === undefined && version.commit === undefined && versions.some(({ commit }) => commit === undefined)) {
                continue; // only one uncommitted version is kept
            }
            let added: FileVersion = same ?? { ...version, id: Math.max(0, ...versions.map(({ id }) => id)) + 1 };
            if (same === undefined) {
                versions.push(added);
            }
            ids.set(version.id, added.id);
        }
        let placements = file.placements.flatMap(placement => {
            let version = ids.get(placement.version);
            return version === undefined ? [] : [{ ...placement, version }];
        });
        // if the bookmarks belong to different contents, some of them have to be placed again
        let contentId = known.contentId === file.contentId ? known.contentId : undefined;
        this.setTrackedFile({ ...known, contentId, versions, placements: [...known.placements, ...placements] });
        if (contentId === undefined) {
            this.forgetContent(file);
        }
    }

    private forgetEmptyFolder(id: string) {
        if ([...this.bookmarkMap.values()].some(bookmark => bookmark.folder === id)) {
            return;
        }
        this.trackedFiles.filter(file => file.folder === id).forEach(file => this.deleteTrackedFile(file));
        this.record(pending => {
            this.folderMap.delete(id);
            pending.folders = true;
        });
    }

    private bookmarkKeys(condition: (bookmark: Bookmark) => boolean): Set<string> {
        return new Set([...this.bookmarkMap.values()].filter(condition).map(bookmarkKey));
    }

    private record(action: (pending: PendingChange) => void) {
        this.change('user', () => {
            this.sorted = undefined;
            this.byFile = undefined;
            this.byLowerCase = undefined;
            action(this.pending as PendingChange);
        });
    }

    // A deleted bookmark takes its placement history with it, and so does one that moved to another file.
    private pruneTracking() {
        let files = new Set([...this.bookmarkMap.values()].map(fileKey));
        for (let [key, file] of this.trackedFileMap) {
            let placements = file.placements.filter(({ bookmark }) => {
                let known = this.bookmarkMap.get(bookmark);
                return known !== undefined && isSameFile(known, file);
            });
            if (!files.has(key)) {
                this.trackedFileMap.delete(key);
            } else if (placements.length < file.placements.length) {
                this.trackedFileMap.set(key, withPlacements(file, placements));
            } else {
                continue;
            }
            if (this.pending !== undefined) {
                this.pending.tracking = true;
            }
        }
    }

    private requireGroup(id: string): Group {
        let group = this.groupMap.get(id);
        if (group === undefined) {
            throw new Error('Unknown group');
        }
        return group;
    }

    private requireFolder(id: string) {
        if (!this.folderMap.has(id)) {
            throw new Error('Unknown folder');
        }
    }

    private requireMissingFolder(id: string) {
        this.requireFolder(id);
        if (this.openFolders.includes(id)) {
            throw new Error('The folder is open');
        }
    }

    private requireGroupName(name: string, except?: string) {
        let problem = this.checkGroupName(name, except);
        if (problem !== undefined) {
            throw new Error('Group name is ' + problem);
        }
    }
}

// Leaves out the versions that no placement needs.
function withPlacements(file: TrackedFile, placements: TrackedFile['placements']): TrackedFile {
    let used = new Set(placements.map(({ version }) => version));
    return { ...file, placements, versions: file.versions.filter(({ id }) => used.has(id)) };
}

function comparePaths(a: string, b: string): number {
    return a === b ? 0 : a.localeCompare(b) || (a < b ? -1 : 1);
}

function requirePath(path: string) {
    if (!isSafeRelativePath(path)) {
        throw new Error('Path is not inside the folder');
    }
}

// The same for bookmarks that would be repetitions of each other. A dormant one doesn't repeat a placed one.
export function bookmarkKey({ folder, path, line, group, label, state }: Bookmark): string {
    return JSON.stringify([folder, path, line, group, label ?? '', state]);
}

function freeId(id: string, used: ReadonlyMap<string, unknown>): string {
    return used.has(id) ? newId() : id;
}

export function cleanIcon(icon: GroupIcon): GroupIcon {
    let marker = '';
    if (icon.shape === 'unicode') {
        for (let character of cleanText(icon.unicodeMarker).trim()) {
            if (marker.length + character.length > maxUnicodeMarkerLength) {
                break;
            }
            marker += character;
        }
    }
    return {
        shape: icon.shape === 'unicode' && marker === '' ? 'bookmark' : icon.shape,
        color: normalizeColor(icon.color),
        unicodeMarker: marker,
    };
}

// What keeps a text from being used as a single character for an icon. Many emoji are made of several code points.
export function checkMarker(text: string): 'empty' | 'several' | 'too long' | undefined {
    let clean = cleanText(text).trim();
    if (!/[^\s\p{Default_Ignorable_Code_Point}]/u.test(clean)) {
        return 'empty';
    }
    if ([...new Intl.Segmenter().segment(clean)].length > 1) {
        return 'several';
    }
    return clean.length > maxUnicodeMarkerLength ? 'too long' : undefined;
}

// The first visible character of a text, for an icon. Undefined if there is none, or if it is too long.
export function firstMarker(text: string): string | undefined {
    let characters = [...new Intl.Segmenter().segment(cleanText(text).trim())].map(({ segment }) => segment);
    let first = characters.find(character => checkMarker(character) !== 'empty');
    return first === undefined || checkMarker(first) !== undefined ? undefined : first;
}

export function cleanLabel(label: string | undefined): string | undefined {
    let clean = shorten(cleanText(label ?? '').replace(/\s+/g, ' ').trim(), maxLabelLength);
    return clean === '' ? undefined : clean;
}
