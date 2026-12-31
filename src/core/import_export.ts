import { bookmarkKey, BookmarkList, ListData } from './bookmark_list';
import { FolderMapping, mapPath } from './folder_mapping';
import { IgnoresCase } from './locations';
import { Bookmark, fileKey, FileRef, Folder, freeGroupName, Group, shorten, TrackedFile } from './model';

export type ExistingGroups = 'merge' | 'skip' | 'replace' | 'rename';

export interface ImportChoices {
    readonly groups: ReadonlySet<string>; // ids in the export
    readonly mappings: ReadonlyMap<string, FolderMapping>; // by folder id in the export, without the skipped ones
    readonly existingGroups: ExistingGroups;
}

// An import in terms of the workspace. Nothing is changed yet.
export interface ImportPlan {
    readonly data: ListData;
    readonly replacedGroups: ReadonlyArray<Group>; // with the icons of the export
    readonly renamedGroups: ReadonlyArray<{ readonly from: string, readonly to: string }>;
    readonly alreadyPresent: number; // repeated within the export
    readonly leftOut: number;
}

export interface ImportResult {
    readonly added: number; // dormant ones included
    readonly dormant: number;
    readonly alreadyPresent: number;
    readonly leftOut: number;
    readonly deleted: number; // from replaced groups
    readonly newGroups: number;
}

// The chosen part of the bookmarks, with what is known about them.
export function selectBookmarks(
    data: ListData, groups: ReadonlySet<string>, folders: ReadonlySet<string>
): ListData {
    let bookmarks = data.bookmarks.filter(({ group, folder }) => groups.has(group) && folders.has(folder));
    let ids = new Set(bookmarks.map(({ id }) => id));
    return {
        folders: data.folders.filter(({ id }) => folders.has(id)),
        groups: data.groups.filter(({ id }) => groups.has(id)),
        bookmarks,
        trackedFiles: (data.trackedFiles ?? []).flatMap(file => {
            let placements = file.placements.filter(({ bookmark }) => ids.has(bookmark));
            let versions = new Set(placements.map(({ version }) => version));
            return placements.length === 0
                ? [] : [{ ...file, placements, versions: file.versions.filter(({ id }) => versions.has(id)) }];
        }),
    };
}

export function planImport(
    exported: ListData, { groups, mappings, existingGroups }: ImportChoices, list: BookmarkList
): ImportPlan {
    let chosen = exported.groups.filter(({ id }) => groups.has(id));
    let isTaken = (name: string) => list.findGroup(name) !== undefined;
    let existing = chosen.filter(({ name }) => isTaken(name));
    let imported = existingGroups === 'skip' ? chosen.filter(({ name }) => !isTaken(name)) : chosen;
    let renamedGroups = new Array<{ from: string, to: string }>();
    if (existingGroups === 'rename') {
        let names = new Set(chosen.map(({ name }) => name));
        imported = chosen.map(group => {
            if (!isTaken(group.name)) {
                return group;
            }
            let name = freeGroupName(group.name, name => isTaken(name) || names.has(name));
            names.add(name);
            renamedGroups.push({ from: group.name, to: name });
            return { ...group, name };
        });
    }

    let importedIds = new Set(imported.map(({ id }) => id));
    let bookmarks = new Array<Bookmark>();
    let leftOut = 0;
    let alreadyPresent = 0;
    // two folders of the export can be mapped to the same one
    let sources = new Map<string, string>();
    for (let bookmark of exported.bookmarks) {
        if (!groups.has(bookmark.group)) {
            continue;
        }
        let mapping = mappings.get(bookmark.folder);
        let file = mapping && mapPath(mapping, bookmark.path);
        if (file === undefined || !importedIds.has(bookmark.group)) {
            leftOut++;
            continue;
        }
        let mapped = { ...bookmark, ...file };
        let key = bookmarkKey(mapped);
        let source = sources.get(key);
        if (source !== undefined && source !== bookmark.folder) {
            alreadyPresent++;
            continue;
        }
        sources.set(key, bookmark.folder);
        bookmarks.push(mapped);
    }

    let targets = new Set([...mappings.values()].map(({ to }) => to.folder));
    return {
        data: {
            folders: list.folders.filter(({ id }) => targets.has(id)),
            groups: imported,
            bookmarks,
            trackedFiles: (exported.trackedFiles ?? []).flatMap(file => mapTrackedFile(file, mappings.get(file.folder))),
        },
        replacedGroups: existingGroups === 'replace' ? existing : [],
        renamedGroups,
        alreadyPresent,
        leftOut,
    };
}

// For bookmarks whose file isn't there.
export function makeDormant(plan: ImportPlan, isMissing: (file: FileRef) => boolean): ImportPlan {
    let bookmarks = plan.data.bookmarks.map((bookmark): Bookmark =>
        bookmark.state === 'placed' && isMissing(bookmark) ? { ...bookmark, state: 'dormant', uncertain: false } : bookmark
    );
    return { ...plan, data: { ...plan.data, bookmarks } };
}

export function runImport(list: BookmarkList, plan: ImportPlan, ignoresCase: IgnoresCase): ImportResult {
    return list.change('import', () => {
        let deleted = 0;
        for (let { name, shape, color, unicodeMarker } of plan.replacedGroups) {
            let group = list.findGroup(name);
            if (group !== undefined) {
                let ids = bookmarksOfGroup(list, group.id).map(({ id }) => id);
                list.deleteBookmarks(ids);
                list.forgetPlacements(ids); // imported bookmarks can get the same ids
                list.setGroupIcon(group.id, { shape, color, unicodeMarker });
                deleted += ids.length;
            }
        }

        let before = new Set(list.getData().bookmarks.map(({ id }) => id));
        let groupCount = list.groups.length;
        let { added, alreadyPresent } = list.merge(plan.data, ignoresCase);
        return {
            added,
            dormant: list.getData().bookmarks.filter(({ id, state }) => state === 'dormant' && !before.has(id)).length,
            alreadyPresent: alreadyPresent + plan.alreadyPresent,
            leftOut: plan.leftOut,
            deleted,
            newGroups: list.groups.length - groupCount,
        };
    });
}

// What would happen, found out with a copy of the list.
export function previewImport(list: BookmarkList, plan: ImportPlan, ignoresCase: IgnoresCase): ImportResult {
    let copy = new BookmarkList(list.getData(), { ...list.activeGroup });
    return runImport(copy, plan, ignoresCase);
}

// Dormant ones and those of missing folders included.
export function bookmarksOfGroup(list: BookmarkList, group: string): Array<Bookmark> {
    return list.getData().bookmarks.filter(bookmark => bookmark.group === group);
}

export function filesOf(bookmarks: ReadonlyArray<Bookmark>): Array<FileRef> {
    return [...new Map(bookmarks.map(
        ({ folder, path }) => [fileKey({ folder, path }), { folder, path }] as const
    )).values()];
}

// Such as "my-project-bookmarks-2026-12-30.json". The name can have characters that files can't.
export function exportFileName(folders: ReadonlyArray<Folder>, workspaceName: string | undefined, date: Date): string {
    let cleanName = (folders.length === 1 ? folders[0].name : workspaceName ?? '')
        .replace(/ \(Workspace\)$/, '')
        .replace(/[\0-\x1f\x7f<>:"/\\|?*\s\p{Surrogate}]+/gu, '-')
        .replace(/^[-.]+|[-.]+$/g, '');
    let name = shorten(cleanName, 100);
    let twoDigits = (value: number) => String(value).padStart(2, '0');
    let day = [date.getFullYear(), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())].join('-');
    return `${name === '' ? '' : name + '-'}bookmarks-${day}.json`;
}

// Versions from a time when the file was outside the mapped part can't be described.
function mapTrackedFile(file: TrackedFile, mapping: FolderMapping | undefined): Array<TrackedFile> {
    let target = mapping && mapPath(mapping, file.path);
    if (mapping === undefined || target === undefined) {
        return [];
    }
    let versions = file.versions.flatMap(version => {
        let path = mapPath(mapping, version.path)?.path;
        return path === undefined ? [] : [{ ...version, path }];
    });
    let ids = new Set(versions.map(({ id }) => id));
    return [{ ...file, ...target, versions, placements: file.placements.filter(({ version }) => ids.has(version)) }];
}
