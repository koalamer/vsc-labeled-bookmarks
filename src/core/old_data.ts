import { cleanIcon, cleanLabel, ListData, newId } from './bookmark_list';
import {
    Bookmark, cleanText, FileRef, Folder, Group, GroupIcon, maxGroupNameLength, normalizeLineText, vectorShapes
} from './model';

// What version 1.x saved, unchecked.
export interface OldValues {
    readonly bookmarks: unknown;
    readonly groups: unknown;
    readonly activeGroup: unknown;
}

export interface ConvertedData {
    readonly data: ListData;
    readonly activeGroup: string | undefined; // id
    readonly leftOut: number; // bookmarks outside every open folder, and invalid ones
}

type Fields = { readonly [key: string]: unknown };

// Converts the data of version 1.x, which refers to files by absolute path and to groups by name.
// Line numbers are taken over as they are, although they may be wrong: nothing is known about the files yet.
export function convertOldData(
    old: OldValues, folders: ReadonlyArray<Folder>, locate: (fsPath: string) => FileRef | undefined,
    defaultGroup: { name: string } & GroupIcon
): ConvertedData {
    let groups = new Map<string, Group>(); // by old name
    let ensureGroup = (oldName: string, icon: GroupIcon): Group => {
        let group = groups.get(oldName);
        if (group === undefined) {
            group = { id: newId(), name: freeName(oldName, [...groups.values()], defaultGroup.name), ...cleanIcon(icon) };
            groups.set(oldName, group);
        }
        return group;
    };

    for (let { name, color, shape, iconText } of readObjects(old.groups)) {
        if (typeof name === 'string') {
            ensureGroup(name, {
                shape: shape === 'unicode' ? shape : vectorShapes.find(known => known === shape) ?? 'bookmark',
                color: typeof color === 'string' ? color : defaultGroup.color,
                unicodeMarker: typeof iconText === 'string' ? iconText : '',
            });
        }
    }

    let bookmarks = new Array<Bookmark>();
    let oldBookmarks = readObjects(old.bookmarks);
    for (let { fsPath, lineNumber, characterNumber, label, lineText, groupName } of oldBookmarks) {
        let file = typeof fsPath === 'string' ? locate(fsPath) : undefined;
        if (file === undefined || !isLineNumber(lineNumber)) {
            continue;
        }
        bookmarks.push({
            id: newId(),
            group: ensureGroup(typeof groupName === 'string' ? groupName : defaultGroup.name, defaultGroup).id,
            folder: file.folder,
            path: file.path,
            line: lineNumber,
            column: isLineNumber(characterNumber) ? characterNumber : 0,
            label: typeof label === 'string' ? cleanLabel(label) : undefined,
            lineText: typeof lineText === 'string' ? normalizeLineText(lineText) : undefined,
            state: 'placed',
            uncertain: false,
        });
    }

    return {
        data: { folders, groups: [...groups.values()], bookmarks },
        activeGroup: typeof old.activeGroup === 'string' ? groups.get(old.activeGroup)?.id : undefined,
        leftOut: oldBookmarks.length - bookmarks.length,
    };
}

// Group names were not checked for control characters before.
function freeName(oldName: string, groups: ReadonlyArray<Group>, defaultName: string): string {
    let base = cleanText(oldName).trim().substring(0, maxGroupNameLength) || defaultName;
    let name = base;
    for (let i = 2; groups.some(group => group.name === name); i++) {
        let ending = ` (${i})`;
        name = base.substring(0, maxGroupNameLength - ending.length) + ending;
    }
    return name;
}

function readObjects(value: unknown): Array<Fields> {
    return Array.isArray(value) ? value.map(entry => typeof entry === 'object' && entry !== null ? entry : {}) : [];
}

function isLineNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0x7fffffff;
}
