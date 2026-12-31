import { normalizeLineText } from './model';

// Works out where lines go when a text is edited. Knows nothing about bookmarks.

export interface TextLines {
    readonly lineCount: number;
    lineAt(line: number): string;
}

// The replacement of a range by a text. The changes of one edit don't overlap,
// and their ranges all refer to the text as it was before the edit.
export interface TextChange {
    readonly startLine: number;
    readonly startColumn: number;
    readonly endLine: number;
    readonly endColumn: number;
    readonly text: string;
}

export type LineResult =
    // the line is still there, at least partly
    | { readonly kind: 'kept', readonly line: number }
    // a line without text that was probably moved here, but may have been removed
    | { readonly kind: 'guessed', readonly line: number }
    // the text of the line was deleted
    | { readonly kind: 'removed', readonly change: PlacedChange }
    // the text of the line was replaced by the lines from first to last
    | { readonly kind: 'replaced', readonly expected: number, readonly first: number, readonly last: number };

export interface PlacedChange extends TextChange {
    readonly newLines: ReadonlyArray<string>; // the inserted text
    // where the inserted text is after the edit
    readonly newStartLine: number;
    readonly newStartColumn: number;
    readonly newEndLine: number;
    readonly newEndColumn: number;
}

export class LineEdit {
    public readonly changes: ReadonlyArray<PlacedChange>;

    constructor(changes: ReadonlyArray<TextChange>, private readonly after: TextLines) {
        let sorted = [...changes].sort((a, b) =>
            a.startLine - b.startLine || a.startColumn - b.startColumn
            || a.endLine - b.endLine || a.endColumn - b.endColumn
        );

        let placed = new Array<PlacedChange>();
        for (let change of sorted) {
            let previous = placed[placed.length - 1];
            let newLines = splitLines(change.text);
            let start = moveAfter(previous, change.startLine, change.startColumn);
            let newEndLine = start.line + newLines.length - 1;
            let lastLength = newLines[newLines.length - 1].length;
            placed.push({
                ...change,
                newLines,
                newStartLine: start.line,
                newStartColumn: start.column,
                newEndLine,
                newEndColumn: newLines.length === 1 ? start.column + lastLength : lastLength,
            });
        }
        this.changes = placed;
    }

    // Whether lines were added, removed or joined anywhere.
    public get isStructural(): boolean {
        return this.changes.some(isStructural);
    }

    public touches(line: number): boolean {
        return this.changes.some(change => change.startLine <= line && line <= change.endLine);
    }

    // Where a line of the old text is now. A line goes where the first remaining piece of its text goes.
    public follow(line: number, wasBlank: boolean): LineResult {
        let touching = this.changes.filter(change => change.startLine <= line && line <= change.endLine);
        if (touching.length === 0) {
            return { kind: 'kept', line: this.shift(line) };
        }

        for (let piece of this.remainingPieces(line, touching)) {
            if (piece.text.trim() !== '') {
                return { kind: 'kept', line: piece.line };
            }
        }

        let movedTo = this.followMove(line, wasBlank);
        if (movedTo !== undefined) {
            return movedTo;
        }

        let isInline = touching.every(
            change => change.startLine === line && change.endLine === line && change.newLines.length === 1
        );
        if (isInline) {
            return { kind: 'kept', line: touching[0].newStartLine };
        }

        // The start of a line at its end, and the end of a line at its start, take nothing of its text.
        let taking = touching.filter(change =>
            !(change.endLine === line && change.endColumn === 0)
            && !(change.startLine === change.endLine && change.startColumn === change.endColumn)
        );
        let last = touching[touching.length - 1];
        let isLineEndKept = last.endLine === line;
        if (isLineEndKept && (wasBlank || taking.length === 0)) {
            let first = touching[0];
            if (first.startLine === line) {
                // a line pasted above pushes the blank one down, while an added blank line is like pressing enter
                let isPushed = isWholeLines(first) && first.text.trim() !== '';
                return { kind: 'kept', line: isPushed ? first.newEndLine : first.newStartLine };
            }
            if (first.newEndColumn === 0) {
                return { kind: 'kept', line: first.newEndLine };
            }
        }

        let replacing = taking.find(change => change.text.trim() !== '');
        if (replacing === undefined) {
            return { kind: 'removed', change: taking[0] ?? touching[0] };
        }
        return {
            kind: 'replaced',
            first: replacing.newStartLine,
            last: replacing.newEndLine,
            expected: Math.min(replacing.newStartLine + line - replacing.startLine, replacing.newEndLine),
        };
    }

    // Where "Move Line Up" or "Move Line Down" took a line that has no text left where it was. VS Code moves
    // the line above or below to the other side of the selected ones, see docs/vscode-behavior.md.
    // Lines with text are recognised in other ways, except when they change places with an empty line.
    private followMove(line: number, wasBlank: boolean): LineResult | undefined {
        for (let i = 1; i < this.changes.length; i++) {
            let pair = [this.changes[i - 1], this.changes[i]];
            let filled = pair.find(change => isInsertion(change) && this.isWholeLine(change));
            let emptied = pair.find(change => change.startLine === change.endLine && change.startColumn === 0
                && change.endColumn > 0 && change.text === '' && this.isWholeLine(change));
            if (filled !== undefined && emptied !== undefined
                && Math.abs(filled.startLine - emptied.startLine) === 1 && filled.text.length === emptied.endColumn) {
                if (line === filled.startLine) {
                    return { kind: 'kept', line: emptied.newStartLine };
                }
                if (line === emptied.startLine) {
                    return { kind: 'kept', line: filled.newStartLine };
                }
            }
        }
        if (!wasBlank) {
            return undefined;
        }

        // The indentation of the selected lines can change too. If several lines were moved past the blank one, a formatter
        // that removes one blank line and adds another can have sent the same.
        let structural = this.changes.filter(isStructural);
        for (let i = 1; i < structural.length; i++) {
            let [first, second] = [structural[i - 1], structural[i]];
            let isDown = isWholeLines(first) && first.newLines.length === 2
                && second.text === '' && second.endLine === second.startLine + 1 && this.isAtLineEnd(second)
                && first.newLines[0].trimStart().length <= second.endColumn;
            if (isDown && line === first.startLine) {
                return { kind: 'kept', line: first.newEndLine };
            }
            if (isDown && line === second.startLine) {
                return { kind: 'kept', line: second.newStartLine };
            }
            if (isDown && line === second.endLine && first.text.trim() === '') {
                return { kind: first.startLine === second.startLine ? 'kept' : 'guessed', line: first.newStartLine };
            }

            let isUp = first.text === '' && first.startColumn === 0
                && first.endLine === first.startLine + 1 && first.endColumn === 0
                && isInsertion(second) && second.newLines.length === 2 && second.newLines[0] === '' && this.isAtLineEnd(second);
            if (isUp && line === first.startLine && second.text.trim() === '') {
                return { kind: second.startLine === first.endLine ? 'kept' : 'guessed', line: second.newEndLine };
            }
        }
        return undefined;
    }

    // Whether the inserted text is all there is on its line, or nothing is left if there is none.
    private isWholeLine(change: PlacedChange): boolean {
        return change.newLines.length === 1 && this.after.lineAt(change.newStartLine) === change.text;
    }

    private isAtLineEnd(change: PlacedChange): boolean {
        return this.after.lineAt(change.newEndLine).length === change.newEndColumn;
    }

    private shift(line: number): number {
        let previous: PlacedChange | undefined;
        for (let change of this.changes) {
            if (change.endLine >= line) {
                break;
            }
            previous = change;
        }
        return previous === undefined ? line : line + previous.newEndLine - previous.endLine;
    }

    // The parts of the line that no change replaced, with the lines they are on now.
    private remainingPieces(line: number, touching: ReadonlyArray<PlacedChange>): Array<{ line: number, text: string }> {
        let pieces = new Array<{ line: number, text: string }>();

        let column = 0;
        let newLine = this.shift(line);
        let newColumn = 0;
        for (let change of touching) {
            if (change.startLine === line) {
                let text = this.after.lineAt(newLine).substring(newColumn, newColumn + change.startColumn - column);
                pieces.push({ line: newLine, text });
            }
            if (change.endLine > line) {
                return pieces;
            }
            column = change.endColumn;
            newLine = change.newEndLine;
            newColumn = change.newEndColumn;
        }
        pieces.push({ line: newLine, text: this.after.lineAt(newLine).substring(newColumn) });

        return pieces;
    }
}

function isStructural(change: PlacedChange): boolean {
    return change.startLine !== change.endLine || change.newLines.length > 1;
}

function isInsertion(change: PlacedChange): boolean {
    return change.startLine === change.endLine && change.startColumn === change.endColumn && change.text !== '';
}

// Whether lines were inserted above a line, whose text is not touched.
function isWholeLines(change: PlacedChange): boolean {
    return isInsertion(change) && change.startColumn === 0
        && change.newLines.length > 1 && change.newLines[change.newLines.length - 1] === '';
}

export function splitLines(text: string): Array<string> {
    return text.split(/\r\n|\r|\n/);
}

// The nearest line with the given text, between two lines (both included).
// It is the only possible one if there is no other match.
export function findLine(
    lines: TextLines, lineText: string, expected: number, first: number = 0, last: number = lines.lineCount - 1
): { line: number, isOnlyMatch: boolean } | undefined {
    let nearest: number | undefined;
    let count = 0;
    for (let line = first; line <= last; line++) {
        if (normalizeLineText(lines.lineAt(line)) !== lineText) {
            continue;
        }
        count++;
        if (nearest === undefined || Math.abs(line - expected) < Math.abs(nearest - expected)) {
            nearest = line;
        }
    }
    return nearest === undefined ? undefined : { line: nearest, isOnlyMatch: count === 1 };
}

// Where a position that is not before the end of the previous change is after it.
function moveAfter(previous: PlacedChange | undefined, line: number, column: number): { line: number, column: number } {
    if (previous === undefined) {
        return { line, column };
    }
    if (line === previous.endLine) {
        return { line: previous.newEndLine, column: previous.newEndColumn + column - previous.endColumn };
    }
    return { line: line + previous.newEndLine - previous.endLine, column };
}
