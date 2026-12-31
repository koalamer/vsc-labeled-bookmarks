// The data everything else works on. All objects are read-only: a change replaces the object,
// so a reference kept somewhere else is a snapshot. Lines and columns count from 0.

export type VectorShape = 'bookmark' | 'circle' | 'heart' | 'label' | 'star';
export type Shape = VectorShape | 'unicode';

export const vectorShapes: ReadonlyArray<VectorShape> = ['bookmark', 'circle', 'heart', 'label', 'star'];

export const maxGroupNameLength = 40;
export const maxLabelLength = 1000;
export const maxLineTextLength = 200;
export const maxUnicodeMarkerLength = 16;
export const maxPlacements = 20;

// Of a workspace, and of a file that is imported. They only keep new ones from being added: what is there already
// is always loaded, moved and brought back.
export const maxBookmarks = 5000;
export const maxGroups = 500;

export interface Folder {
    readonly id: string;
    readonly name: string;
    readonly uri: string;
}

export interface GroupIcon {
    readonly shape: Shape;
    readonly color: string; // rrggbbaa
    readonly unicodeMarker: string; // empty for vector shapes
}

export interface Group extends GroupIcon {
    readonly id: string;
    readonly name: string;
}

export interface FileRef {
    readonly folder: string;
    readonly path: string; // relative to the folder, separated by slashes
}

export interface Bookmark extends FileRef {
    readonly id: string;
    readonly group: string;
    readonly line: number; // the last known one if dormant
    readonly column: number;
    readonly label?: string;
    // Trimmed and shortened. Undefined if not known, because storing it is turned off.
    // An uncertain or dormant bookmark keeps the text it had when its position was last certain.
    readonly lineText?: string;
    // Only counts for uncertain bookmarks, see getPresentLineText. Kept in memory and never saved.
    readonly presentLineText?: string;
    readonly state: 'placed' | 'dormant';
    readonly uncertain: boolean;
}

export interface FileVersion {
    readonly id: number;
    readonly blob: string;
    readonly commit?: string; // missing for the latest saved uncommitted version
    readonly path: string;
}

export interface Placement {
    readonly bookmark: string;
    readonly version: number;
    readonly line: number | null; // null: absent, or on an uncommitted line if afterLine is set
    readonly afterLine?: number;
    readonly offset?: number;
    readonly confirmed: boolean;
}

export interface TrackedFile extends FileRef {
    readonly contentId?: string;
    readonly versions: ReadonlyArray<FileVersion>;
    readonly placements: ReadonlyArray<Placement>;
}

export function fileKey(file: FileRef): string {
    return file.folder + '\n' + file.path;
}

// The name itself, or one such as "name (2)" if it is taken.
export function freeGroupName(base: string, isTaken: (name: string) => boolean): string {
    let name = base;
    for (let i = 2; isTaken(name); i++) {
        let ending = ` (${i})`;
        name = shorten(base, maxGroupNameLength - ending.length) + ending;
    }
    return name;
}

// Cuts a text without leaving half a character at the end. Emoji and other rare characters have two halves.
export function shorten(text: string, maxLength: number): string {
    return text.substring(0, maxLength).replace(/[\ud800-\udbff]$/, '');
}

// Single halves of characters, which some files have, become the usual replacement character.
export function normalizeLineText(text: string): string {
    return shorten(text.trim(), maxLineTextLength).trimEnd().replace(/\p{Surrogate}/gu, '\ufffd');
}

// The text of the line a bookmark is on now, as last seen. Undefined if not known.
// A dormant bookmark is on no line, and has the text of the one it lost.
export function getPresentLineText(bookmark: Bookmark): string | undefined {
    return bookmark.uncertain ? bookmark.presentLineText : bookmark.lineText;
}

export function normalizeColor(color: string): string {
    let digits = color.replace(/^#/, '');
    if (!/^[0-9a-f]+$/i.test(digits)) {
        return '888888ff';
    }
    return digits.substring(0, 8).toLowerCase().padEnd(8, 'f');
}

// For colors the user typed. Short ones such as "#f00" and "#f00a" are allowed, as in CSS.
export function parseColor(text: string): string {
    let digits = text.replace(/^#/, '');
    if (digits.length === 3 || digits.length === 4) {
        digits = [...digits].map(digit => digit + digit).join('');
    }
    return normalizeColor(digits.length === 6 || digits.length === 8 ? digits : '');
}

// Whether a path stays inside its folder and means the same on every system.
export function isSafeRelativePath(path: string): boolean {
    return path.length > 0
        && path.length <= 4096
        && !/[\\\0\p{Surrogate}]/u.test(path) // VS Code fails for a path with half a character
        && !/^[a-z]:/i.test(path)
        && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

// Moves a path along when a folder gets a new path. Both are relative, and empty for the top.
// Undefined if the path is not inside the folder.
export function rebasePath(path: string, from: string, to: string, ignoreCase: boolean = false): string | undefined {
    let start = from === '' ? [] : from.split('/');
    let parts = path.split('/');
    if (!start.every((part, i) => i < parts.length && isSameName(part, parts[i], ignoreCase))) {
        return undefined;
    }
    let rest = parts.slice(start.length).join('/');
    return to === '' || rest === '' ? to + rest : to + '/' + rest;
}

// For the names of files and folders.
export function isSameName(a: string, b: string, ignoreCase: boolean): boolean {
    return a === b || ignoreCase && a.toLowerCase() === b.toLowerCase();
}

export function isSameFile(a: FileRef, b: FileRef): boolean {
    return a.folder === b.folder && a.path === b.path;
}

// For showing a text. Characters that can make it look like something else become the usual replacement character:
// line breaks, control characters, and those that change the direction of the text after them. Names of files can
// contain them, so they are not refused. Tabs are harmless.
export function visibleText(text: string): string {
    return text.replace(/[\0-\x08\x0a-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, '\ufffd');
}

// Names and labels are single lines without control characters and halves of characters.
export function cleanText(text: string): string {
    return text.replace(/[\0-\x1f\x7f\u2028\u2029\p{Surrogate}]/gu, ' ');
}
