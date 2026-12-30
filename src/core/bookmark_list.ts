import { randomBytes } from 'crypto';
import {
    Bookmark, cleanText, FileRef, fileKey, Folder, Group, GroupIcon, isSafeRelativePath, maxGroupNameLength,
    maxLabelLength, maxUnicodeMarkerLength, normalizeColor, TrackedFile
} from './model';

export interface ListData {
    readonly folders: ReadonlyArray<Folder>;
    readonly groups: ReadonlyArray<Group>;
    readonly bookmarks: ReadonlyArray<Bookmark>;
    readonly trackedFiles?: ReadonlyArray<TrackedFile>;
}

// What caused a change. The user's own actions are saved at once, tracking is saved with a delay.
export type ChangeCause = 'user' | 'tracking';

export interface ListChange {
    readonly cause: ChangeCause;
    readonly bookmarks: ReadonlySet<string>; // ids of added, changed and deleted bookmarks
    readonly positions: ReadonlySet<string>; // ids of those that were moved or deleted
    readonly groups: boolean;
    readonly activeGroup: boolean;
    readonly folders: boolean;
    readonly tracking: boolean;
}

export type NewBookmark = Pick<Bookmark, 'group' | 'folder' | 'path' | 'line' | 'column' | 'label' | 'lineText'>;
export type PositionChange = Partial<Pick<Bookmark, 'folder' | 'path' | 'line' | 'column' | 'lineText' | 'state' | 'uncertain'>>;

export interface GroupCounts {
    readonly placed: number;
    readonly dormant: number;
    readonly inMissingFolders: number;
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

    constructor(public cause: ChangeCause) { }

    public isEmpty(): boolean {
        return this.bookmarks.size === 0
            && !this.groups && !this.activeGroup && !this.folders && !this.tracking;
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

    private listeners = new Set<(change: ListChange) => void>();
    private pending: PendingChange | undefined;

    constructor(data: ListData, firstGroup: { name: string } & GroupIcon) {
        data.folders.forEach(folder => this.folderMap.set(folder.id, folder));
        this.openFolders = data.folders.map(folder => folder.id);
        data.groups.forEach(group => this.groupMap.set(group.id, group));
        data.bookmarks.forEach(bookmark => this.bookmarkMap.set(bookmark.id, bookmark));
        (data.trackedFiles ?? []).forEach(file => this.trackedFileMap.set(fileKey(file), file));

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
        let added: Bookmark = { ...bookmark, id: newId(), label: cleanLabel(bookmark.label), state: 'placed', uncertain: false };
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

    // Forgets a missing folder, together with its bookmarks.
    public deleteMissingFolder(id: string) {
        this.requireFolder(id);
        if (this.openFolders.includes(id)) {
            throw new Error('The folder is open');
        }
        this.change('user', () => {
            this.deleteBookmarks(
                [...this.bookmarkMap.values()].filter(bookmark => bookmark.folder === id).map(bookmark => bookmark.id)
            );
            this.record(pending => {
                this.folderMap.delete(id);
                pending.folders = true;
            });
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
            if (changed.some(key => key !== 'label' && key !== 'group' && key !== 'lineText')) {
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

    private record(action: (pending: PendingChange) => void) {
        this.change('user', () => {
            this.sorted = undefined;
            this.byFile = undefined;
            action(this.pending as PendingChange);
        });
    }

    // A deleted bookmark takes its placement history with it.
    private pruneTracking() {
        for (let [key, file] of this.trackedFileMap) {
            let placements = file.placements.filter(placement => this.bookmarkMap.has(placement.bookmark));
            if (placements.length === file.placements.length) {
                continue;
            }
            let used = new Set(placements.map(placement => placement.version));
            this.trackedFileMap.set(key, {
                ...file, placements, versions: file.versions.filter(version => used.has(version.id))
            });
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

    private requireGroupName(name: string, except?: string) {
        let problem = this.checkGroupName(name, except);
        if (problem !== undefined) {
            throw new Error('Group name is ' + problem);
        }
    }
}

function comparePaths(a: string, b: string): number {
    return a === b ? 0 : a.localeCompare(b) || (a < b ? -1 : 1);
}

function requirePath(path: string) {
    if (!isSafeRelativePath(path)) {
        throw new Error('Path is not inside the folder');
    }
}

function cleanIcon(icon: GroupIcon): GroupIcon {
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

function cleanLabel(label: string | undefined): string | undefined {
    let clean = cleanText(label ?? '').replace(/\s+/g, ' ').trim().substring(0, maxLabelLength);
    return clean === '' ? undefined : clean;
}
