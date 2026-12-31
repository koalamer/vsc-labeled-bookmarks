import { BookmarkList } from '../../core/bookmark_list';
import { ChangeTracker, EditKind } from '../../core/change_tracker';
import { splitLines, TextChange, TextLines } from '../../core/line_edits';
import { Bookmark, FileRef, normalizeLineText } from '../../core/model';

export const file: FileRef = { folder: 'f1', path: 'src/a.ts' };
export const otherFile: FileRef = { folder: 'f1', path: 'src/b.ts' };
export const icon = { shape: 'bookmark', color: '00ddddff', unicodeMarker: '' } as const;
export const firstGroup = { name: 'default', ...icon };

export function makeList(): BookmarkList {
    return new BookmarkList({
        folders: [{ id: 'f1', name: 'one', uri: 'file:///one' }, { id: 'f2', name: 'two', uri: 'file:///two' }],
        groups: [{ id: 'g1', name: 'default', ...icon }, { id: 'g2', name: 'other', ...icon }],
        bookmarks: [],
    }, firstGroup);
}

// Adds a bookmark, with its line as the label.
export function add(
    list: BookmarkList, line: number, values: Partial<Bookmark> = {}
): Bookmark {
    return list.addBookmark({
        ...file, group: 'g1', line, column: 0, label: String(line), lineText: 'L' + line, ...values
    });
}

export function change(
    startLine: number, startColumn: number, endLine: number, endColumn: number, text: string
): TextChange {
    return { startLine, startColumn, endLine, endColumn, text };
}

interface Replacement {
    start: number;
    end: number;
    text: string;
    oldText: string;
}

interface Step {
    replacements: Array<Replacement>; // sorted
}

function replace(text: string, replacements: Array<Replacement>): string {
    return [...replacements].reverse().reduce(
        (result, { start, end, text: added }) => result.substring(0, start) + added + result.substring(end), text
    );
}

function invert(replacements: Array<Replacement>): Array<Replacement> {
    let shift = 0;
    return replacements.map(({ start, end, text, oldText }) => {
        let newStart = start + shift;
        shift += text.length - (end - start);
        return { start: newStart, end: newStart + text.length, text: oldText, oldText: text };
    });
}

// Several steps as one replacement of everything between the first and the last change.
function combine(text: string, steps: Array<Array<Replacement>>, target: string): Replacement {
    let unchangedStart = text.length;
    let unchangedEnd = text.length;
    let current = text;
    for (let replacements of steps) {
        unchangedStart = Math.min(unchangedStart, replacements[0].start);
        unchangedEnd = Math.min(unchangedEnd, current.length - replacements[replacements.length - 1].end);
        current = replace(current, replacements);
    }
    let end = text.length - unchangedEnd;
    return {
        start: unchangedStart,
        end,
        text: target.substring(unchangedStart, target.length - unchangedEnd),
        oldText: text.substring(unchangedStart, end),
    };
}

// Behaves like an open file in VS Code: applies edits, and can undo and redo several of them at once.
export class FakeFile implements TextLines {
    private text: string;
    private lines: Array<string>;
    private undoSteps = new Array<Step>();
    private redoSteps = new Array<Step>();

    constructor(private readonly tracker: ChangeTracker, private readonly ref: FileRef, lines: Array<string>) {
        this.lines = lines;
        this.text = lines.join('\n');
    }

    public get content(): string {
        return this.text;
    }

    public get lineCount(): number {
        return this.lines.length;
    }

    public get steps(): number {
        return this.undoSteps.length;
    }

    public lineAt(line: number): string {
        if (this.lines[line] === undefined) {
            throw new Error('Line ' + line + ' does not exist');
        }
        return this.lines[line];
    }

    public offsetAt(line: number, column: number): number {
        return this.lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0) + column;
    }

    public positionAt(offset: number): { line: number, column: number } {
        let before = this.text.substring(0, offset).split('\n');
        return { line: before.length - 1, column: before[before.length - 1].length };
    }

    public edit(...changes: Array<TextChange>) {
        this.apply(changes, 'edit');
    }

    public outside(...changes: Array<TextChange>) {
        this.apply(changes, 'outside');
    }

    // Deletes whole lines, as Ctrl+X does without a selection.
    public cutLines(first: number, last: number = first): string {
        let text = this.lines.slice(first, last + 1).join('\n') + '\n';
        this.edit(change(first, 0, last + 1, 0, ''));
        return text;
    }

    public paste(line: number, text: string) {
        this.edit(change(line, 0, line, 0, text));
    }

    public undo(count: number = 1) {
        this.travel(this.undoSteps, this.redoSteps, count, 'undo');
    }

    public redo(count: number = 1) {
        this.travel(this.redoSteps, this.undoSteps, count, 'redo');
    }

    private apply(changes: Array<TextChange>, kind: EditKind) {
        let before = this.text;
        let replacements = changes.map(({ startLine, startColumn, endLine, endColumn, text }) => {
            let start = this.offsetAt(startLine, startColumn);
            let end = this.offsetAt(endLine, endColumn);
            return { start, end, text, oldText: before.substring(start, end) };
        }).sort((a, b) => a.start - b.start || a.end - b.end);
        this.undoSteps.push({ replacements });
        this.redoSteps = [];
        this.setText(replace(before, replacements));
        this.tracker.documentChanged(this.ref, [...changes].reverse(), this, kind);
    }

    private travel(from: Array<Step>, to: Array<Step>, count: number, kind: 'undo' | 'redo') {
        let steps = from.splice(Math.max(from.length - count, 0)).reverse();
        if (steps.length === 0) {
            return;
        }
        to.push(...steps);

        let reversed = steps.map(({ replacements }) => kind === 'undo' ? invert(replacements) : replacements);
        let target = reversed.reduce(replace, this.text);
        let changes = steps.length === 1 ? reversed[0] : [combine(this.text, reversed, target)];
        let textChanges = changes.map(({ start, end, text }) => {
            let first = this.positionAt(start);
            let last = this.positionAt(end);
            return change(first.line, first.column, last.line, last.column, text);
        });
        this.setText(target);
        this.tracker.documentChanged(this.ref, textChanges, this, kind);
    }

    private setText(text: string) {
        this.text = text;
        this.lines = splitLines(text);
    }
}

export function numberedLines(count: number): Array<string> {
    return [...Array(count).keys()].map(i => 'L' + i);
}

export function setup(lines: Array<string>, ...bookmarkedLines: Array<number>) {
    let list = makeList();
    let tracker = new ChangeTracker(list);
    let doc = new FakeFile(tracker, file, lines);
    let bookmarks = bookmarkedLines.map(line => add(list, line, { lineText: normalizeLineText(lines[line]) }));
    return { list, tracker, doc, bookmarks };
}

// For example '3:5' for the bookmark that was added on line 3 and is on line 5 now, '?' if uncertain, 'z' if dormant.
export function state(list: BookmarkList, ref: FileRef = file): string {
    return list.inFile(ref).map(
        bookmark => `${bookmark.label}:${bookmark.line}` + (bookmark.uncertain ? '?' : '') + (bookmark.state === 'dormant' ? 'z' : '')
    ).join(' ');
}
