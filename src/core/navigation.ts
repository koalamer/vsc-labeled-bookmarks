import { BookmarkList } from './bookmark_list';
import { Bookmark, FileRef } from './model';

export type NavigationScope = 'active group' | 'active group in file' | 'all groups in file';
export type Direction = 'next' | 'previous';

export interface Place extends FileRef {
    readonly line: number;
}

export type Stop =
    { readonly bookmark: Bookmark }
    | { readonly bookmark: undefined, readonly hasDormant: boolean };

// The bookmark to go to from a place, wrapping around at the end. Without a place, which means that
// no file of an open folder is active, it is the first or the last one.
// There is one stop per line, however many bookmarks it has.
export function findStop(
    list: BookmarkList, scope: NavigationScope, direction: Direction, from: Place | undefined
): Stop {
    let candidates: ReadonlyArray<Bookmark>;
    if (scope === 'active group') {
        candidates = list.bookmarks;
    } else {
        candidates = from === undefined ? [] : list.inFile(from);
    }
    if (scope !== 'all groups in file') {
        candidates = candidates.filter(bookmark => bookmark.group === list.activeGroup.id);
    }

    let stops = candidates.filter(bookmark => bookmark.state === 'placed');
    if (stops.length === 0) {
        return { bookmark: undefined, hasDormant: candidates.length > 0 };
    }

    if (direction === 'next') {
        return { bookmark: stops.find(stop => from !== undefined && compareLines(list, stop, from) > 0) ?? stops[0] };
    }

    let before = from === undefined ? [] : stops.filter(stop => compareLines(list, stop, from) < 0);
    let last = before.length > 0 ? before[before.length - 1] : stops[stops.length - 1];
    // of several bookmarks on the line, stop at the same one as in the other direction
    return { bookmark: stops.find(stop => compareLines(list, stop, last) === 0) ?? last };
}

function compareLines(list: BookmarkList, a: Place, b: Place): number {
    return list.comparePositions({ ...a, column: 0 }, { ...b, column: 0 });
}

export interface TextSelection {
    readonly startLine: number;
    readonly startColumn: number;
    readonly endLine: number;
    readonly endColumn: number;
}

// The selection expanded to the next or previous bookmark of the active group, or undefined if there is none.
// The bookmarked line is left out at first, and included by the next expansion.
export function expandSelection(
    list: BookmarkList, file: FileRef, selection: TextSelection, direction: Direction,
    lineLength: (line: number) => number
): TextSelection | undefined {
    let lines = list.inFile(file)
        .filter(bookmark => bookmark.state === 'placed' && bookmark.group === list.activeGroup.id)
        .map(bookmark => bookmark.line);

    if (direction === 'next') {
        let isLineComplete = selection.endColumn >= lineLength(selection.endLine);
        let from = isLineComplete ? selection.endLine + 1 : selection.endLine;
        let line = lines.find(candidate => candidate >= from);
        if (line === undefined) {
            return undefined;
        }
        return { ...selection, endLine: line, endColumn: line === selection.endLine ? lineLength(line) : 0 };
    }

    let from = selection.startColumn === 0 ? selection.startLine - 1 : selection.startLine;
    let line = lines.reverse().find(candidate => candidate <= from);
    if (line === undefined) {
        return undefined;
    }
    return { ...selection, startLine: line, startColumn: line === selection.startLine ? 0 : lineLength(line) };
}

// The placed bookmark of the active group that is closest to a line of a file.
export function findNearest(list: BookmarkList, place: Place): Bookmark | undefined {
    let distance = (bookmark: Bookmark) => Math.abs(bookmark.line - place.line);
    return list.inFile(place)
        .filter(bookmark => bookmark.state === 'placed' && bookmark.group === list.activeGroup.id)
        .reduce<Bookmark | undefined>(
            (nearest, bookmark) => nearest === undefined || distance(bookmark) < distance(nearest) ? bookmark : nearest,
            undefined
        );
}
