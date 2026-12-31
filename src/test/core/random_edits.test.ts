import * as assert from 'assert';
import { BookmarkList } from '../../core/bookmark_list';
import { TextChange } from '../../core/line_edits';
import { Bookmark, getPresentLineText, normalizeLineText } from '../../core/model';
import { change, FakeFile, setup } from './helpers';

// Makes random edits, and compares the bookmarks with a simple and slow model: every character of the text
// knows which line it was on, and a line is where its first remaining visible character is.
// To repeat a failure, run with SEED=<number from the message>. ROUNDS sets how many texts are tried.

const rounds = Number(process.env.ROUNDS ?? 1500);
const editsPerRound = 12;

class Random {
    constructor(private seed: number) { }

    public below(limit: number): number {
        // mulberry32
        this.seed = (this.seed + 0x6d2b79f5) | 0;
        let t = Math.imul(this.seed ^ (this.seed >>> 15), 1 | this.seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return (((t ^ (t >>> 14)) >>> 0) % 1000003) % limit;
    }

    public pick<T>(items: ReadonlyArray<T>): T {
        return items[this.below(items.length)];
    }
}

const someLines = ['', '', '    ', '}', '    }', '    }', 'return null;', 'a', 'ab', '  foo(bar);', '\tx = 1;'];

function randomLine(random: Random): string {
    return random.below(3) === 0 ? 'unique' + random.below(100000) : random.pick(someLines);
}

function randomText(random: Random): string {
    switch (random.below(6)) {
        case 0: return '';
        case 1: return 'x';
        case 2: return '\n';
        case 3: return '\n    ';
        case 4: return randomLine(random) + '\n';
        default: return [...Array(1 + random.below(5))].map(() => randomLine(random)).join('\n');
    }
}

function randomChanges(random: Random, doc: FakeFile): Array<TextChange> {
    let length = doc.content.length;
    let isLineEdit = random.below(3) === 0;
    let offsets = new Array<number>();
    let count = random.below(4) === 0 ? 2 + random.below(3) : 1;
    let from = random.below(length + 1);
    for (let i = 0; i < count; i++) {
        let start = Math.min(from + random.below(i === 0 ? 1 : 15), length);
        let end = Math.min(start + (random.below(2) === 0 ? 0 : random.below(40)), length);
        if (isLineEdit) {
            start = doc.offsetAt(doc.positionAt(start).line, 0);
            end = Math.max(start, doc.offsetAt(doc.positionAt(end).line, 0));
        }
        if (offsets.length > 0 && start <= offsets[offsets.length - 1]) {
            break;
        }
        offsets.push(start, end);
        from = end + 1;
    }

    let changes = new Array<TextChange>();
    for (let i = 0; i < offsets.length; i += 2) {
        let start = doc.positionAt(offsets[i]);
        let end = doc.positionAt(offsets[i + 1]);
        changes.push(change(start.line, start.column, end.line, end.column, randomText(random)));
    }
    return changes;
}

// What VS Code sends for "Move Line Up" and "Move Line Down". Swaps the lines with the one above or below.
function moveLines(doc: FakeFile, first: number, last: number, isDown: boolean): Array<TextChange> {
    let neighbour = isDown ? last + 1 : first - 1;
    let text = doc.lineAt(neighbour);
    if (first === last && doc.lineAt(first) === '') {
        return text === '' ? [] : [change(first, 0, first, 0, text), change(neighbour, 0, neighbour, text.length, '')];
    }
    let end = doc.lineAt(last).length;
    return isDown
        ? [change(first, 0, first, 0, text + '\n'), change(last, end, neighbour, text.length, '')]
        : [change(neighbour, 0, first, 0, ''), change(last, end, last, end, '\n' + text)];
}

function checkMove(random: Random, list: BookmarkList, doc: FakeFile) {
    let isDown = random.below(2) === 0;
    let [lowest, highest] = isDown ? [0, doc.lineCount - 2] : [1, doc.lineCount - 1];
    if (highest < lowest) {
        return;
    }
    let first = lowest + random.below(highest - lowest + 1);
    let last = Math.min(first + random.below(3), highest);
    let neighbour = isDown ? last + 1 : first - 1;
    let isNeighbourBlank = doc.lineAt(neighbour).trim() === '';
    let changes = moveLines(doc, first, last, isDown);
    if (changes.length === 0) {
        return;
    }
    let before = list.bookmarks;
    let description = JSON.stringify({ text: doc.content, changes });
    doc.edit(...changes);

    for (let bookmark of before) {
        let line = bookmark.line;
        if (line === neighbour) {
            line = isDown ? first : last;
        } else if (first <= line && line <= last) {
            line += isDown ? 1 : -1;
        }
        let now = list.getBookmark(bookmark.id);
        assert.strictEqual(now?.line, line, `line ${bookmark.line} after moving ${description}`);
        // several lines past a blank one could also be a formatter
        let isGuess = bookmark.line === neighbour && isNeighbourBlank && first !== last;
        assert.strictEqual(now?.uncertain, isGuess || bookmark.uncertain, `certainty of line ${bookmark.line} after ${description}`);
    }
}

// The new line of each old line, or undefined if nothing visible of it is left.
function followSlowly(doc: FakeFile, changes: Array<TextChange>): Array<number | undefined> {
    let characters = new Array<{ character: string, from: number }>();
    for (let line = 0; line < doc.lineCount; line++) {
        for (let character of doc.lineAt(line).split('')) {
            characters.push({ character, from: line });
        }
        characters.push({ character: '\n', from: line });
    }
    for (let edit of [...changes].reverse()) {
        let start = doc.offsetAt(edit.startLine, edit.startColumn);
        let end = doc.offsetAt(edit.endLine, edit.endColumn);
        characters.splice(start, end - start, ...edit.text.split('').map(character => ({ character, from: -1 })));
    }

    let result = new Array<number | undefined>(doc.lineCount).fill(undefined);
    let line = 0;
    for (let { character, from } of characters) {
        if (character === '\n') {
            line++;
        } else if (from >= 0 && character.trim() !== '' && result[from] === undefined) {
            result[from] = line;
        }
    }
    return result;
}

function positions(bookmarks: ReadonlyArray<Bookmark>): Array<string> {
    return bookmarks.map(({ label, line, uncertain, state }) => [label, line, uncertain, state].join(' ')).sort();
}

function check(seed: number) {
    let random = new Random(seed);
    let lines = [...Array(3 + random.below(20))].map(() => randomLine(random));
    let marked = lines.map((_, line) => line).filter(() => random.below(2) === 0);
    let { list, doc } = setup(lines, ...marked);
    let states = [{ text: doc.content, positions: positions(list.bookmarks) }];

    for (let i = 0; i < editsPerRound; i++) {
        if (random.below(4) === 0) {
            let steps = doc.steps;
            checkMove(random, list, doc);
            if (doc.steps > steps) {
                states.push({ text: doc.content, positions: positions(list.bookmarks) });
            }
            continue;
        }
        let changes = randomChanges(random, doc);
        let expected = followSlowly(doc, changes);
        let before = list.bookmarks;
        let description = JSON.stringify({ text: doc.content, changes });
        doc.edit(...changes);

        for (let bookmark of before) {
            let line = expected[bookmark.line];
            let now = list.getBookmark(bookmark.id);
            if (line !== undefined) {
                assert.strictEqual(now?.line, line, `line ${bookmark.line} after ${description}`);
                assert.strictEqual(now?.uncertain, bookmark.uncertain, `certainty of line ${bookmark.line} after ${description}`);
            }
        }
        for (let bookmark of list.bookmarks) {
            assert.ok(bookmark.line < doc.lineCount, 'inside the file after ' + description);
            assert.strictEqual(
                getPresentLineText(bookmark), normalizeLineText(doc.lineAt(bookmark.line)), 'line text after ' + description
            );
        }
        states.push({ text: doc.content, positions: positions(list.bookmarks) });
    }

    // one by one, as several steps can't always be told apart when lines are repeated
    for (let i = states.length - 2; i >= 0; i--) {
        doc.undo();
        assert.strictEqual(doc.content, states[i].text);
        assert.deepStrictEqual(positions(list.bookmarks), states[i].positions, `undo to state ${i}`);
    }
    for (let i = 1; i < states.length; i++) {
        doc.redo();
        assert.deepStrictEqual(positions(list.bookmarks), states[i].positions, `redo to state ${i}`);
    }
}

// Typing over a selection, or holding down backspace. VS Code undoes such a run at once.
function randomRun(random: Random, doc: FakeFile, id: number): number {
    let before = doc.steps;
    let length = doc.content.length;
    let start = random.below(length);
    if (random.below(2) === 0) {
        let count = 1 + random.below(25);
        for (let offset = start; offset > Math.max(start - count, 0); offset--) {
            let [from, to] = [doc.positionAt(offset - 1), doc.positionAt(offset)];
            doc.edit(change(from.line, from.column, to.line, to.column, ''));
        }
    } else {
        let [from, to] = [doc.positionAt(start), doc.positionAt(Math.min(start + random.below(40), length))];
        doc.edit(change(from.line, from.column, to.line, to.column, 'n'));
        for (let character of `ew${id}`) {
            let place = doc.positionAt(++start);
            doc.edit(change(place.line, place.column, place.line, place.column, character));
        }
    }
    return doc.steps - before;
}

function checkRuns(seed: number) {
    let random = new Random(seed);
    let lines = [...Array(5 + random.below(15))].map((_, line) => (line % 3 === 0 ? '    ' : '') + 'line' + line + ';');
    let { list, doc } = setup(lines, ...lines.map((_, line) => line).filter(() => random.below(2) === 0));
    let states = [positions(list.bookmarks)];
    let texts = [doc.content];
    let runs = new Array<number>();
    for (let i = 0; i < 6; i++) {
        runs.push(randomRun(random, doc, i));
        states.push(positions(list.bookmarks));
        texts.push(doc.content);
    }

    let current = runs.length;
    for (let i = 0; i < 20; i++) {
        let description = (step: string) => `${step} run ${current}: ` + JSON.stringify(texts);
        if (current > 0 && (current === runs.length || random.below(2) === 0)) {
            current--;
            doc.undo(runs[current]);
            assert.deepStrictEqual(positions(list.bookmarks), states[current], description('undo'));
        } else {
            doc.redo(runs[current]);
            current++;
            assert.deepStrictEqual(positions(list.bookmarks), states[current], description('redo'));
        }
    }
}

function repeat(run: (seed: number) => void) {
    let seeds = process.env.SEED === undefined
        ? [...Array(rounds)].map(() => Math.floor(Math.random() * 2 ** 31))
        : [Number(process.env.SEED)];
    for (let seed of seeds) {
        try {
            run(seed);
        } catch (error) {
            (error as Error).message = `SEED=${seed}: ` + (error as Error).message;
            throw error;
        }
    }
}

suite('random edits', () => {
    test('bookmarks follow their lines, undo and redo restore them', function () {
        this.timeout(120000);
        repeat(check);
    });

    test('runs of typing and backspacing are undone and redone at once', function () {
        this.timeout(120000);
        repeat(checkRuns);
    });
});
