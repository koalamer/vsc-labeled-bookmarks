import { ListData } from './bookmark_list';
import {
    Bookmark, cleanText, fileKey, FileVersion, Folder, Group, isSafeRelativePath, maxGroupNameLength, maxLabelLength,
    maxPlacements, maxUnicodeMarkerLength, normalizeLineText, Placement, TrackedFile, vectorShapes
} from './model';

export const formatVersion = 1;
export const bookmarkFormat = 'labeled-bookmarks';
export const trackingFormat = 'labeled-bookmarks-tracking';

export type ParseResult<T> =
    // skipped: the number of invalid entries that were left out
    { readonly result: 'ok', readonly data: T, readonly skipped: number }
    // written by a newer version of the extension: must not be overwritten
    | { readonly result: 'newer' }
    | { readonly result: 'invalid', readonly reason: string };

export interface SerializeOptions {
    readonly includeLineText: boolean;
    readonly savedAt: Date;
}

// What a file with bookmarks from someone else may contain at most.
export const maxImportSize = 10 * 1024 * 1024; // bytes
export const maxImportBookmarks = 10000;
export const tooLarge = 'it is larger than 10 MB';
const maxImportFolderName = 100;
const maxImportVersions = 1000; // of one file

export function serializeBookmarks(data: ListData, options: SerializeOptions): string {
    return JSON.stringify(describeBookmarks(data, options));
}

// Bookmarks together with their placement history, in one file. Which content of a file
// the bookmarks belong to is left out, so that they are compared with the file again.
export function serializeCombined(data: ListData, options: SerializeOptions): string {
    return JSON.stringify(describeCombined(data, options));
}

// As serializeCombined, but without the locations of the folders.
export function serializeExport(data: ListData, options: SerializeOptions): string {
    return JSON.stringify({
        ...describeCombined(data, options),
        folders: data.folders.map(({ id, name }) => ({ id, name })),
    });
}

function describeCombined(data: ListData, options: SerializeOptions) {
    return {
        ...describeBookmarks(data, options),
        files: describeFiles((data.trackedFiles ?? []).filter(file => file.placements.length > 0), false),
    };
}

function describeBookmarks(data: ListData, options: SerializeOptions) {
    return {
        format: bookmarkFormat,
        version: formatVersion,
        savedAt: options.savedAt.toISOString(),
        folders: data.folders.map(({ id, name, uri }) => ({ id, name, uri })),
        groups: data.groups.map(
            ({ id, name, color, shape, unicodeMarker }) => ({ id, name, color, shape, unicodeMarker })
        ),
        bookmarks: data.bookmarks.map(bookmark => ({
            id: bookmark.id,
            group: bookmark.group,
            folder: bookmark.folder,
            path: bookmark.path,
            line: bookmark.line,
            column: bookmark.column,
            label: bookmark.label,
            lineText: options.includeLineText ? bookmark.lineText : undefined,
            state: bookmark.state,
            uncertain: bookmark.uncertain ? true : undefined,
        })),
    };
}

export function serializeTracking(files: ReadonlyArray<TrackedFile>): string {
    return JSON.stringify({
        format: trackingFormat,
        version: formatVersion,
        files: describeFiles(files, true),
    });
}

function describeFiles(files: ReadonlyArray<TrackedFile>, withContentId: boolean) {
    return files.map(file => ({
        folder: file.folder,
        path: file.path,
        contentId: withContentId ? file.contentId : undefined,
        versions: file.versions.map(({ id, blob, commit, path }) => ({ id, blob, commit, path })),
        placements: file.placements.map(({ bookmark, version, line, afterLine, offset, confirmed }) =>
            ({ bookmark, version, line, afterLine, offset, confirmed })
        ),
    }));
}

// Saved files can be changed by other programs, so everything in them is checked.
export function parseBookmarks(text: string): ParseResult<ListData> {
    return parse(text, bookmarkFormat, ['folders', 'groups', 'bookmarks'], readBookmarkLists);
}

// Without placement histories, all bookmarks are still there.
export function parseCombined(text: string): ParseResult<ListData> {
    return parse(text, bookmarkFormat, ['folders', 'groups', 'bookmarks'], (lists, skip, content) => {
        let files = Array.isArray(content.files) ? content.files : [];
        return {
            ...readBookmarkLists(lists, skip),
            trackedFiles: readList(files, value => readTrackedFile(value, () => { }), file => [fileKey(file)], () => { }),
        };
    });
}

// Anyone can have made the file, so it is accepted only if everything in it is valid.
export function parseImport(text: string): ParseResult<ListData> {
    if (Buffer.byteLength(text, 'utf8') > maxImportSize) {
        return { result: 'invalid', reason: tooLarge };
    }
    let parsed = parse(text, bookmarkFormat, ['folders', 'groups', 'bookmarks'], (lists, skip, content): ListData => {
        let { files = [] } = content;
        if (!Array.isArray(files)) {
            skip();
            files = [];
        }
        // the locations mean nothing here, and are missing in exports
        let folders = lists.folders.map(folder => isObject(folder) ? { ...folder, uri: '' } : folder);
        return {
            ...readBookmarkLists({ ...lists, folders }, skip),
            trackedFiles: readList(files as Array<unknown>, value => readTrackedFile(value, skip), file => [fileKey(file)], skip),
        };
    }, ({ bookmarks }) => bookmarks.length > maxImportBookmarks
        ? `it has more than ${maxImportBookmarks} bookmarks` : undefined);
    if (parsed.result !== 'ok') {
        return parsed;
    }
    let { folders, groups, bookmarks, trackedFiles = [] } = parsed.data;
    if (parsed.skipped > 0) {
        return { result: 'invalid', reason: `it has invalid entries (${parsed.skipped})` };
    }
    return {
        ...parsed,
        data: {
            groups, bookmarks,
            folders: folders.map(folder => ({
                ...folder, name: cleanText(folder.name).trim().substring(0, maxImportFolderName) || 'folder'
            })),
            trackedFiles: trackedFiles.map(limitVersions),
        },
    };
}

// The latest versions are at the end.
function limitVersions(file: TrackedFile): TrackedFile {
    if (file.versions.length <= maxImportVersions) {
        return file;
    }
    let versions = file.versions.slice(-maxImportVersions);
    let ids = new Set(versions.map(({ id }) => id));
    return { ...file, versions, placements: file.placements.filter(({ version }) => ids.has(version)) };
}

function readBookmarkLists(
    lists: { [name in 'folders' | 'groups' | 'bookmarks']: Array<unknown> }, skip: () => void
): ListData {
    let folders = readList(lists.folders, readFolder, folder => [folder.id], skip);
    let groups = readList(lists.groups, readGroup, group => [group.id, 'name:' + group.name], skip);
    let folderIds = new Set(folders.map(folder => folder.id));
    let groupIds = new Set(groups.map(group => group.id));
    let bookmarks = readList(lists.bookmarks, readBookmark, bookmark => [bookmark.id], skip).filter(bookmark => {
        let isKnown = folderIds.has(bookmark.folder) && groupIds.has(bookmark.group);
        if (!isKnown) {
            skip();
        }
        return isKnown;
    });
    return { folders, groups, bookmarks };
}

export function parseTracking(text: string): ParseResult<ReadonlyArray<TrackedFile>> {
    return parse(text, trackingFormat, ['files'], (lists, skip) =>
        readList(lists.files, value => readTrackedFile(value, skip), file => [fileKey(file)], skip)
    );
}

export function isGitId(id: unknown): id is string {
    return typeof id === 'string' && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(id);
}

type Fields = { readonly [key: string]: unknown };

function parse<T, K extends string>(
    text: string, format: string, listNames: Array<K>,
    read: (lists: { [name in K]: Array<unknown> }, skip: () => void, content: Fields) => T,
    findProblem: (lists: { [name in K]: Array<unknown> }) => string | undefined = () => undefined
): ParseResult<T> {
    let content: unknown;
    try {
        content = JSON.parse(text);
    } catch {
        return { result: 'invalid', reason: 'it is not a JSON file' };
    }

    if (!isObject(content) || content.format !== format) {
        return { result: 'invalid', reason: 'it is not a file of this kind' };
    }
    if (!isCount(content.version) || content.version < 1) {
        return { result: 'invalid', reason: 'the format version is missing' };
    }
    if (content.version > formatVersion) {
        return { result: 'newer' };
    }

    let lists = {} as { [name in K]: Array<unknown> };
    for (let name of listNames) {
        let list = content[name];
        if (!Array.isArray(list)) {
            return { result: 'invalid', reason: `the list of ${name} is missing` };
        }
        lists[name] = list;
    }

    let problem = findProblem(lists);
    if (problem !== undefined) {
        return { result: 'invalid', reason: problem };
    }

    let skipped = 0;
    let data = read(lists, () => { skipped++; }, content);
    return { result: 'ok', data, skipped };
}

// Leaves out invalid entries, and those that repeat a key of an earlier one.
function readList<T>(
    list: Array<unknown>, read: (value: Fields) => T | undefined, keys: (entry: T) => Array<string>, skip: () => void
): Array<T> {
    let seen = new Set<string>();
    let result = new Array<T>();
    for (let value of list) {
        let entry = isObject(value) ? read(value) : undefined;
        if (entry === undefined || keys(entry).some(key => seen.has(key))) {
            skip();
            continue;
        }
        keys(entry).forEach(key => seen.add(key));
        result.push(entry);
    }
    return result;
}

function readFolder({ id, name, uri }: Fields): Folder | undefined {
    return isId(id) && typeof name === 'string' && typeof uri === 'string' ? { id, name, uri } : undefined;
}

function readGroup({ id, name, color, shape, unicodeMarker }: Fields): Group | undefined {
    if (!isId(id) || !isText(name, maxGroupNameLength) || name.trim() === ''
        || typeof color !== 'string' || !/^[0-9a-f]{8}$/.test(color)) {
        return undefined;
    }
    if (shape === 'unicode') {
        return isText(unicodeMarker, maxUnicodeMarkerLength) && unicodeMarker !== ''
            ? { id, name, color, shape, unicodeMarker }
            : undefined;
    }
    let vectorShape = vectorShapes.find(known => known === shape);
    return vectorShape === undefined ? undefined : { id, name, color, shape: vectorShape, unicodeMarker: '' };
}

function readBookmark(fields: Fields): Bookmark | undefined {
    let { id, group, folder, path, line, column, label, lineText, state, uncertain } = fields;
    if (!isId(id) || !isId(group) || !isId(folder) || !isPath(path) || !isCount(line) || !isCount(column)
        || !(label === undefined || isText(label, maxLabelLength))
        || !(lineText === undefined || typeof lineText === 'string')
        || !(state === 'placed' || state === 'dormant')
        || !(uncertain === undefined || typeof uncertain === 'boolean')) {
        return undefined;
    }
    return {
        id, group, folder, path, line, column, state,
        label: label === '' ? undefined : label,
        lineText: lineText === undefined ? undefined : normalizeLineText(lineText),
        uncertain: state === 'placed' && uncertain === true,
    };
}

function readTrackedFile({ folder, path, contentId, versions, placements }: Fields, skip: () => void): TrackedFile | undefined {
    if (!isId(folder) || !isPath(path) || !(contentId === undefined || isGitId(contentId))
        || !Array.isArray(versions) || !Array.isArray(placements)) {
        return undefined;
    }

    let validVersions = readList(versions, readVersion, version => [String(version.id)], skip);
    let versionIds = new Set(validVersions.map(version => version.id));
    let counts = new Map<string, number>();
    let validPlacements = readList(
        placements, readPlacement, placement => [placement.bookmark + ' ' + placement.version], skip
    ).filter(placement => {
        let count = (counts.get(placement.bookmark) ?? 0) + 1;
        if (count > maxPlacements || !versionIds.has(placement.version)) {
            skip();
            return false;
        }
        counts.set(placement.bookmark, count);
        return true;
    });
    return { folder, path, contentId, versions: validVersions, placements: validPlacements };
}

function readVersion({ id, blob, commit, path }: Fields): FileVersion | undefined {
    return isCount(id) && isGitId(blob) && (commit === undefined || isGitId(commit)) && isPath(path)
        ? { id, blob, commit, path }
        : undefined;
}

function readPlacement({ bookmark, version, line, afterLine, offset, confirmed }: Fields): Placement | undefined {
    if (!isId(bookmark) || !isCount(version) || typeof confirmed !== 'boolean') {
        return undefined;
    }
    if (isCount(line)) {
        return afterLine === undefined && offset === undefined
            ? { bookmark, version, line, confirmed }
            : undefined;
    }
    if (line !== null) {
        return undefined;
    }
    if (afterLine === undefined && offset === undefined) {
        return { bookmark, version, line, confirmed };
    }
    // -1: there is no committed line above
    return (isCount(afterLine) || afterLine === -1) && isCount(offset) && offset > 0
        ? { bookmark, version, line, afterLine, offset, confirmed }
        : undefined;
}

function isObject(value: unknown): value is Fields {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
    return typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
}

function isText(value: unknown, maxLength: number): value is string {
    return typeof value === 'string' && value.length <= maxLength && cleanText(value) === value;
}

function isPath(value: unknown): value is string {
    return typeof value === 'string' && isSafeRelativePath(value);
}

function isCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0x7fffffff;
}
