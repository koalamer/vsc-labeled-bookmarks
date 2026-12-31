import { createHash } from 'crypto';
import { FoundLine, UncommittedLine } from './file_diff';
import { findLine, TextLines } from './line_edits';
import { Bookmark, FileVersion, maxPlacements, Placement, TrackedFile } from './model';

// The version of a file that is being looked at.
export interface SeenVersion {
    readonly blob: string;
    readonly path: string;
    // The commit that is checked out, and the version of the file in it. Undefined if it doesn't have the file.
    readonly head: { readonly commit: string, readonly blob: string } | undefined;
}

export interface SeenLine {
    readonly bookmark: string;
    readonly line: number | null; // null if the line is absent
    readonly confirmed: boolean;
    // Where it is in the version that is checked out, if the file has uncommitted changes and this is known.
    readonly inHead?: { readonly line: number } | UncommittedLine;
}

// Tells whether a file changed since it was last seen. Line endings don't count, as git can change them.
export function getContentId(text: string): string {
    let bytes = Buffer.from(text.replace(/\r\n?/g, '\n'), 'utf8');
    return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

// Adds where bookmarks are in a version of the file. Only certain positions belong here.
export function recordPlacements(
    file: TrackedFile, { blob, path, head }: SeenVersion, lines: ReadonlyArray<SeenLine>
): TrackedFile {
    let versions = [...file.versions];
    let placements = [...file.placements];

    let isCommitted = head?.blob === blob;
    let uncommitted = versions.findIndex(({ commit }) => commit === undefined);
    if (uncommitted !== -1) {
        let version = versions[uncommitted];
        if (version.blob === head?.blob) {
            versions[uncommitted] = { ...version, commit: head.commit };
        } else if (!isCommitted && version.blob !== blob && lines.length > 0) {
            // Only the latest uncommitted version is kept. It is replaced only by another one with placements,
            // and not by a committed one, as stashed changes return.
            versions.splice(uncommitted, 1);
        }
    }

    let findVersion = (wanted: string, commit: string | undefined): number => {
        let index = versions.findIndex(version => version.blob === wanted);
        if (index === -1) {
            let id = Math.max(0, ...file.versions.map(version => version.id), ...versions.map(version => version.id)) + 1;
            versions.push({ id, blob: wanted, commit, path });
            return id;
        }
        // the latest commit with this version is the closest to what comes next
        versions[index] = { ...versions[index], ...commit === undefined ? {} : { commit, path } };
        return versions[index].id;
    };
    let put = (placement: Placement) => {
        placements = placements.filter(
            ({ bookmark, version }) => bookmark !== placement.bookmark || version !== placement.version
        );
        placements.unshift(placement);
    };
    let find = (bookmark: string, version: number) =>
        placements.find(placement => placement.bookmark === bookmark && placement.version === version);

    if (head !== undefined && !isCommitted && lines.some(({ inHead }) => inHead !== undefined)) {
        let version = findVersion(head.blob, head.commit);
        for (let { bookmark, inHead, confirmed } of lines) {
            let known = find(bookmark, version);
            if (inHead === undefined || typeof known?.line === 'number' && !confirmed) {
                continue;
            }
            put({ bookmark, version, line: null, ...inHead, confirmed });
        }
    }
    if (lines.length > 0) {
        let version = findVersion(blob, isCommitted ? head?.commit : undefined);
        for (let { bookmark, line, confirmed } of lines) {
            let known = find(bookmark, version);
            put({ bookmark, version, line, confirmed: confirmed || known?.confirmed === true && known.line === line });
        }
    }

    placements = limitPlacements(placements.filter(({ version }) => versions.some(({ id }) => id === version)));
    let used = new Set(placements.map(({ version }) => version));
    return { ...file, versions: versions.filter(({ id }) => used.has(id)), placements };
}

// Whether every one of the bookmarks can be followed from a committed version,
// and there is no uncommitted one that may have been committed in the meantime.
export function isRecorded(file: TrackedFile | undefined, bookmarks: ReadonlyArray<string>): boolean {
    let committed = new Set(file?.versions.filter(({ commit }) => commit !== undefined).map(({ id }) => id));
    return file !== undefined
        && file.versions.length === committed.size
        && bookmarks.every(id => file.placements.some(
            ({ bookmark, version }) => bookmark === id && committed.has(version)
        ));
}

// The placements of a bookmark together with their versions, newest first.
export function placementsOf(
    file: TrackedFile, id: string
): Array<{ readonly placement: Placement, readonly version: FileVersion }> {
    return file.placements.filter(({ bookmark }) => bookmark === id).flatMap(placement => {
        let version = file.versions.find(version => version.id === placement.version);
        return version === undefined ? [] : [{ placement, version }];
    });
}

// Places a bookmark without the help of git, by looking for its line text.
// isUnchecked: the file was never compared with the saved lines, so there is no sign that it changed.
export function placeByText(bookmark: Bookmark, lines: TextLines, isUnchecked: boolean): FoundLine {
    let { line, lineText, state, uncertain } = bookmark;
    let isInFile = line < lines.lineCount;
    if (isUnchecked && isInFile && !uncertain && (
        lineText === undefined ? state === 'placed' : findLine(lines, lineText, line, line, line) !== undefined
    )) {
        return { line, uncertain: false };
    }
    let found = lineText ? findLine(lines, lineText, line) : undefined;
    if (found !== undefined) {
        return { line: found.line, uncertain: !found.isOnlyMatch };
    }
    return isInFile && state === 'placed' ? { line, uncertain: true } : 'absent';
}

// Calculated placements are dropped before those the user confirmed, and old ones before new ones.
function limitPlacements(placements: ReadonlyArray<Placement>): Array<Placement> {
    let dropped = new Set<Placement>();
    for (let id of new Set(placements.map(({ bookmark }) => bookmark))) {
        let own = placements.filter(({ bookmark }) => bookmark === id);
        // the first one was just added
        let candidates = own.slice(1).reverse().sort((a, b) => Number(a.confirmed) - Number(b.confirmed));
        candidates.slice(0, Math.max(0, own.length - maxPlacements)).forEach(placement => dropped.add(placement));
    }
    return placements.filter(placement => !dropped.has(placement));
}
