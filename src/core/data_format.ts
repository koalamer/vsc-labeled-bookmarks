import { ListData } from './bookmark_list';
import {
    Bookmark, cleanText, fileKey, FileVersion, Folder, Group, isSafeRelativePath, isSameFile, maxBookmarks,
    maxGroupNameLength, maxGroups, maxLabelLength, maxPlacements, maxUnicodeMarkerLength, normalizeLineText, Placement, shorten, TrackedFile, vectorShapes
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

// What a file with bookmarks from someone else may contain at most, besides maxBookmarks and maxGroups.
export const maxImportSize = 10 * 1024 * 1024; // bytes
export const maxImportFolders = 1000;
export const tooLarge = 'it is larger than 10 MB';
const maxImportFolderName = 100;
const maxImportVersions = 1000; // of one file
const maxImportVersionId = 1e9; // leaves room for the ids of later versions

export function serializeBookmarks(data: ListData, options: SerializeOptions): string {
    return JSON.stringify(describeBookmarks(data, options));
}

// Bookmarks together with their placement history, in one file. Which content of a file
// the bookmarks belong to is left out, so that they are compared with the file again.
export function serializeCombined(data: ListData, options: SerializeOptions): string {
    return JSON.stringify(describeCombined(data, options));
}

// As serializeCombined, but without the locations of the folders. Their names can be anything in a workspace file.
export function serializeExport(data: ListData, options: SerializeOptions): string {
    return JSON.stringify({
        ...describeCombined(data, options),
        folders: data.folders.map(({ id, name }) => ({ id, name: cleanFolderName(name) })),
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
    return parse(
        text, bookmarkFormat, ['folders', 'groups', 'bookmarks'], (lists, report) => readBookmarkLists(lists, report)
    );
}

// Without placement histories, all bookmarks are still there.
export function parseCombined(text: string): ParseResult<ListData> {
    return parse(text, bookmarkFormat, ['folders', 'groups', 'bookmarks'], (lists, report, content) => {
        let files = Array.isArray(content.files) ? content.files : [];
        return {
            ...readBookmarkLists(lists, report),
            trackedFiles: readList('tracked file', files, readTrackedFile, file => [fileKey(file)], () => { }),
        };
    });
}

// Accepts only what an export can contain. Otherwise the reason names the first problem, but nothing of the content,
// so nothing needs to be checked later.
export function parseImport(text: string): ParseResult<ListData> {
    if (Buffer.byteLength(text, 'utf8') > maxImportSize) {
        return { result: 'invalid', reason: tooLarge };
    }
    let reason: string | undefined;
    let parsed = parse(text, bookmarkFormat, ['folders', 'groups', 'bookmarks'], (lists, _, content): ListData => {
        let report = (problem: string) => { reason ??= problem; };
        for (let [name, limit] of [
            ['bookmarks', maxBookmarks], ['groups', maxGroups], ['folders', maxImportFolders]
        ] as const) {
            if (lists[name].length > limit) {
                report(`it has more than ${limit} ${name}`);
            }
        }
        let { folders, groups, bookmarks } = readBookmarkLists(lists, report, importChecks);

        let { files = [] } = content;
        if (!Array.isArray(files)) {
            report('the list of files is invalid');
            files = [];
        }
        let byId = new Map(bookmarks.map(bookmark => [bookmark.id, bookmark]));
        let trackedFiles = readList(
            'tracked file', files as Array<unknown>, (value, report) => readTrackedFile(value, report, importChecks),
            file => [fileKey(file)], report, file => file.placements.every(({ bookmark }) => {
                let known = byId.get(bookmark);
                return known !== undefined && isSameFile(known, file);
            }) ? undefined : 'has a placement of an unknown bookmark'
        );
        return {
            groups, bookmarks,
            // the locations and the present content mean nothing here, and are missing in exports
            folders: folders.map(folder => ({ ...folder, uri: '' })),
            trackedFiles: trackedFiles.map(file => limitVersions({ ...file, contentId: undefined })),
        };
    });
    return reason === undefined ? parsed : { result: 'invalid', reason };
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

function cleanFolderName(name: string): string {
    return shorten(cleanText(name).trim(), maxImportFolderName).trimEnd() || 'folder';
}

function readBookmarkLists(
    lists: { [name in 'folders' | 'groups' | 'bookmarks']: Array<unknown> }, report: Report, checks = savedChecks
): ListData {
    let folders = readList('folder', lists.folders, value => readFields(value, checks.folder), ({ id }) => [id], report);
    let groups = readList(
        'group', lists.groups, value => readGroup(value, checks), ({ id, name }) => [id, 'name:' + name], report
    );
    let folderIds = new Set(folders.map(folder => folder.id));
    let groupIds = new Set(groups.map(group => group.id));
    let bookmarks = readList(
        'bookmark', lists.bookmarks, value => readBookmark(value, checks), ({ id }) => [id], report,
        ({ folder, group }) => {
            if (!folderIds.has(folder)) {
                return 'has an unknown folder';
            }
            return groupIds.has(group) ? undefined : 'has an unknown group';
        }
    );
    return { folders, groups, bookmarks };
}

export function parseTracking(text: string): ParseResult<ReadonlyArray<TrackedFile>> {
    return parse(text, trackingFormat, ['files'], (lists, report) =>
        readList('tracked file', lists.files, readTrackedFile, file => [fileKey(file)], report)
    );
}

// Whether saved bookmarks contain the text of a line. Also works for a damaged file, and is faster than parsing it.
export function hasLineText(text: string): boolean {
    return /"lineText"\s*:\s*"[^"]/.test(text);
}

// Saved bookmarks without their line texts, and otherwise unchanged. Undefined if they can't be read.
export function removeLineText(text: string): string | undefined {
    try {
        return JSON.stringify(JSON.parse(text, (key, value) => key === 'lineText' ? undefined : value));
    } catch {
        return undefined;
    }
}

export function isGitId(id: unknown): id is string {
    return typeof id === 'string' && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(id);
}

type Fields = { readonly [key: string]: unknown };

// Called with every problem, such as "bookmark 14 has an invalid path". Never contains anything from the file.
type Report = (problem: string) => void;

// One for each field, whether its value is valid.
type Checks<T> = { readonly [name in keyof T]-?: (value: unknown) => boolean };

interface EntryChecks {
    readonly folder: Checks<Folder>;
    readonly group: Checks<Group>;
    readonly bookmark: Checks<Omit<Bookmark, 'presentLineText'>>;
    readonly trackedFile: Checks<TrackedFile>;
    readonly version: Checks<FileVersion>;
    readonly placement: Checks<Placement>;
}

const savedChecks: EntryChecks = {
    folder: { id: isId, name: isString, uri: isString },
    group: {
        id: isId,
        name: value => isText(value, maxGroupNameLength) && !isBlank(value),
        color: value => isString(value) && /^[0-9a-f]{8}$/.test(value),
        shape: value => value === 'unicode' || vectorShapes.some(shape => shape === value),
        unicodeMarker: () => true, // depends on the shape
    },
    bookmark: {
        id: isId, group: isId, folder: isId, path: isPath, line: isCount, column: isCount,
        label: value => value === undefined || isText(value, maxLabelLength),
        lineText: value => value === undefined || isString(value),
        state: value => value === 'placed' || value === 'dormant',
        uncertain: value => value === undefined || typeof value === 'boolean',
    },
    trackedFile: {
        folder: isId, path: isPath, contentId: value => value === undefined || isGitId(value),
        versions: Array.isArray, placements: Array.isArray,
    },
    version: {
        id: isCount, blob: isGitId, commit: value => value === undefined || isGitId(value), path: isPath,
    },
    placement: {
        bookmark: isId, version: isCount,
        line: value => value === null || isCount(value),
        afterLine: value => value === undefined || value === -1 || isCount(value), // -1: there is no committed line above
        offset: value => value === undefined || isCount(value) && value > 0,
        confirmed: value => typeof value === 'boolean',
    },
};

// Exports have only cleaned texts.
const importChecks: EntryChecks = {
    ...savedChecks,
    folder: { ...savedChecks.folder, name: value => isString(value) && cleanFolderName(value) === value, uri: () => true },
    bookmark: {
        ...savedChecks.bookmark,
        label: value => value === undefined || isText(value, maxLabelLength) && !isBlank(value),
        lineText: value => value === undefined || isString(value) && normalizeLineText(value) === value,
    },
    trackedFile: { ...savedChecks.trackedFile, contentId: () => true },
    version: { ...savedChecks.version, id: value => isCount(value) && value <= maxImportVersionId },
};

function parse<T, K extends string>(
    text: string, format: string, listNames: Array<K>,
    read: (lists: { [name in K]: Array<unknown> }, report: Report, content: Fields) => T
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

    let skipped = 0;
    let data = read(lists, () => { skipped++; }, content);
    return { result: 'ok', data, skipped };
}

// Leaves out invalid entries, and those that repeat a key of an earlier one. Both functions that look at an entry
// can return what is wrong with it.
function readList<T extends object>(
    name: string, list: Array<unknown>, read: (value: Fields, report: Report) => T | string,
    keys: (entry: T) => Array<string>, report: Report, check: (entry: T) => string | undefined = () => undefined
): Array<T> {
    let seen = new Set<string>();
    let result = new Array<T>();
    for (let [i, value] of list.entries()) {
        let entry = isObject(value)
            ? read(value, problem => report(`in ${name} ${i + 1}, ${problem}`)) : 'is not a valid entry';
        if (typeof entry === 'string') {
            report(`${name} ${i + 1} ${entry}`);
            continue;
        }
        let problem = keys(entry).some(key => seen.has(key)) ? 'repeats an earlier one' : check(entry);
        if (problem !== undefined) {
            report(`${name} ${i + 1} ${problem}`);
            continue;
        }
        keys(entry).forEach(key => seen.add(key));
        result.push(entry);
    }
    return result;
}

// Everything that has no check is left out.
function readFields<T>(fields: Fields, checks: Checks<T>): T | string {
    let names = Object.keys(checks) as Array<keyof T & string>;
    let invalid = names.find(name => !checks[name](fields[name]));
    return invalid === undefined
        ? Object.fromEntries(names.map(name => [name, fields[name]])) as T
        : `has an invalid ${invalid.replace(/[A-Z]/g, letter => ' ' + letter.toLowerCase())}`;
}

function readGroup(fields: Fields, checks: EntryChecks): Group | string {
    let group = readFields(fields, checks.group);
    if (typeof group === 'string') {
        return group;
    }
    if (group.shape !== 'unicode') {
        return { ...group, unicodeMarker: '' };
    }
    return isText(group.unicodeMarker, maxUnicodeMarkerLength) && !isBlank(group.unicodeMarker)
        ? group : 'has an invalid unicode marker';
}

function readBookmark(fields: Fields, checks: EntryChecks): Bookmark | string {
    let bookmark = readFields(fields, checks.bookmark);
    if (typeof bookmark === 'string') {
        return bookmark;
    }
    let { label, lineText, state, uncertain } = bookmark;
    return {
        ...bookmark,
        label: label === undefined || isBlank(label) ? undefined : label,
        lineText: lineText === undefined ? undefined : normalizeLineText(lineText),
        uncertain: state === 'placed' && uncertain === true,
    };
}

function readTrackedFile(fields: Fields, report: Report, checks = savedChecks): TrackedFile | string {
    let file = readFields(fields, checks.trackedFile);
    if (typeof file === 'string') {
        return file;
    }

    let versions = readList(
        'version', [...file.versions], value => readFields(value, checks.version), ({ id }) => [String(id)], report
    );
    let versionIds = new Set(versions.map(version => version.id));
    let counts = new Map<string, number>();
    let placements = readList(
        'placement', [...file.placements], value => readPlacement(value, checks),
        ({ bookmark, version }) => [bookmark + ' ' + version], report,
        ({ bookmark, version }) => {
            let count = (counts.get(bookmark) ?? 0) + 1;
            if (count > maxPlacements) {
                return 'is one too many for its bookmark';
            }
            if (!versionIds.has(version)) {
                return 'has an unknown version';
            }
            counts.set(bookmark, count);
            return undefined;
        }
    );
    return { ...file, versions, placements };
}

function readPlacement(fields: Fields, checks: EntryChecks): Placement | string {
    let placement = readFields(fields, checks.placement);
    if (typeof placement === 'string') {
        return placement;
    }
    let { bookmark, version, line, afterLine, offset, confirmed } = placement;
    if (afterLine === undefined && offset === undefined) {
        return { bookmark, version, line, confirmed };
    }
    // only a line that is absent can have both
    return line === null && afterLine !== undefined && offset !== undefined ? placement : 'has an invalid line';
}

function isObject(value: unknown): value is Fields {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
    return typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
}

function isString(value: unknown): value is string {
    return typeof value === 'string';
}

function isBlank(text: string): boolean {
    return text.trim() === '';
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
