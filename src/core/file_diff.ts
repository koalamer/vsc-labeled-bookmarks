import { normalizeLineText } from './model';

// The differences between two versions of a file, as git reports them. Lines count from 0.

// Lines that were replaced by others. Without old lines, the new ones were added before oldStart.
export interface Hunk {
    readonly oldStart: number;
    readonly oldLines: ReadonlyArray<string>;
    readonly newStart: number;
    readonly newLines: ReadonlyArray<string>;
}

export interface FileDiff {
    readonly newBlob: string | undefined; // the id of the new version, if git named it
    readonly hunks: ReadonlyArray<Hunk>;
}

// Where a line is in another version. Uncertain if it is only a guess.
export type FoundLine = { readonly line: number, readonly uncertain: boolean } | 'absent';

// A line that is not in the committed version: the number of lines after a committed one,
// which is -1 if there is none above.
export interface UncommittedLine {
    readonly afterLine: number;
    readonly offset: number;
}

// Reads what git diff prints for one file without context lines. Undefined if it is something else.
export function parseDiff(text: string): FileDiff | undefined {
    let lines = text.split('\n');
    let hunks = new Array<Hunk>();
    let newBlob: string | undefined;

    let i = 0;
    let take = (sign: string, count: number): Array<string> | undefined => {
        let taken = new Array<string>();
        while (taken.length < count) {
            let line = lines[i++];
            if (line === undefined || line[0] !== sign) {
                return undefined;
            }
            taken.push(line.substring(1));
        }
        if (lines[i]?.startsWith('\\')) {
            i++; // no line break at the end of the file
        }
        return taken;
    };
    while (i < lines.length) {
        let line = lines[i++];
        if (hunks.length === 0) {
            newBlob = /^index [0-9a-f]+\.\.([0-9a-f]+)/.exec(line)?.[1] ?? newBlob;
        }
        let header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
        if (header === null) {
            continue;
        }
        let oldCount = Number(header[2] ?? 1);
        let newCount = Number(header[4] ?? 1);
        let oldLines = take('-', oldCount);
        let newLines = take('+', newCount);
        if (oldLines === undefined || newLines === undefined) {
            return undefined;
        }
        // git counts from 1, and names the line before if there are none
        hunks.push({
            oldStart: Number(header[1]) - (oldCount === 0 ? 0 : 1), oldLines,
            newStart: Number(header[3]) - (newCount === 0 ? 0 : 1), newLines,
        });
    }
    return { newBlob, hunks };
}

export function invertHunks(hunks: ReadonlyArray<Hunk>): Array<Hunk> {
    return hunks.map(({ oldStart, oldLines, newStart, newLines }) =>
        ({ oldStart: newStart, oldLines: newLines, newStart: oldStart, newLines: oldLines })
    );
}

// Where a line of the old version is in the new one. The line text is a second thing to look for
// among replaced lines, besides the text in the old version.
export function followLine(hunks: ReadonlyArray<Hunk>, line: number, lineText?: string): FoundLine {
    let shift = 0;
    for (let { oldStart, oldLines, newStart, newLines } of hunks) {
        if (line < oldStart) {
            break;
        }
        if (line >= oldStart + oldLines.length) {
            shift = newStart + newLines.length - oldStart - oldLines.length;
            continue;
        }
        let text = normalizeLineText(oldLines[line - oldStart]);
        if (newLines.length === 0) {
            return findMoved(hunks, text) ?? 'absent';
        }
        if (oldLines.length === 1 && newLines.length === 1) {
            return { line: newStart, uncertain: false };
        }
        let expected = Math.min(newStart + line - oldStart, newStart + newLines.length - 1);
        let added = newLines.map((text, i) => ({ line: newStart + i, text }));
        return findNearest(added, text, expected)
            ?? findNearest(added, lineText, expected)
            ?? findMoved(hunks, text)
            ?? { line: expected, uncertain: true };
    }
    return { line: line + shift, uncertain: false };
}

// Describes a line of the new version by the old one, which is the committed one here.
export function describeInCommitted(
    hunks: ReadonlyArray<Hunk>, line: number
): { readonly line: number } | UncommittedLine {
    let found = followLine(invertHunks(hunks), line);
    if (found !== 'absent' && !found.uncertain) {
        return { line: found.line };
    }
    let hunk = hunkOfNewLine(hunks, line) as Hunk;
    return { afterLine: hunk.oldStart - 1, offset: line - hunk.newStart + 1 };
}

// Where a line that was not in the old version is now. The new version can have it only among the added lines.
export function findUncommittedLine(
    hunks: ReadonlyArray<Hunk>, { afterLine, offset }: UncommittedLine, lineText: string | undefined
): FoundLine {
    let above = afterLine === -1 ? { line: -1, uncertain: false } : followLine(hunks, afterLine);
    // the lines that were added after the one above, which can have been replaced together with it
    let hunk = hunks.find(({ oldStart, oldLines, newLines }) =>
        newLines.length > 0 && oldStart <= afterLine + 1 && afterLine + 1 <= oldStart + oldLines.length
    );
    if (hunk === undefined) {
        return findNearest(addedLines(hunks), lineText, (above === 'absent' ? afterLine : above.line) + offset) ?? 'absent';
    }

    let { oldStart, newStart, newLines } = hunk;
    let last = newStart + newLines.length - 1;
    if (above === 'absent' || above.line < newStart - 1 || above.line > last) {
        // it was moved elsewhere
        above = { line: Math.min(newStart + afterLine - oldStart, last), uncertain: true };
    }
    let expected = Math.min(above.line + offset, last);
    if (oldStart === afterLine + 1 && above.line + offset === expected && lineText !== undefined
        && normalizeLineText(newLines[expected - newStart]) === lineText) {
        return { line: expected, uncertain: false };
    }
    return findNearest(addedLines(hunks), lineText, expected)
        // nothing is left if the last one of them is the line above
        ?? (expected > above.line || above.uncertain ? { line: expected, uncertain: true } : 'absent');
}

function addedLines(hunks: ReadonlyArray<Hunk>): Array<{ line: number, text: string }> {
    return hunks.flatMap(({ newStart, newLines }) => newLines.map((text, i) => ({ line: newStart + i, text })));
}

// Where the text of a removed line was added elsewhere. This can be a coincidence.
function findMoved(hunks: ReadonlyArray<Hunk>, text: string): FoundLine | undefined {
    let found = findNearest(addedLines(hunks), text, 0);
    return found === undefined || found.uncertain ? undefined : { line: found.line, uncertain: true };
}

function hunkOfNewLine(hunks: ReadonlyArray<Hunk>, line: number): Hunk | undefined {
    return hunks.find(({ newStart, newLines }) => newStart <= line && line < newStart + newLines.length);
}

// Blank lines are everywhere, so looking for one says nothing.
function findNearest(
    lines: ReadonlyArray<{ line: number, text: string }>, lineText: string | undefined, expected: number
): Exclude<FoundLine, 'absent'> | undefined {
    let matches = lineText ? lines.filter(({ text }) => normalizeLineText(text) === lineText) : [];
    if (matches.length === 0) {
        return undefined;
    }
    let { line } = matches.reduce(
        (best, match) => Math.abs(match.line - expected) < Math.abs(best.line - expected) ? match : best
    );
    return { line, uncertain: matches.length > 1 };
}
