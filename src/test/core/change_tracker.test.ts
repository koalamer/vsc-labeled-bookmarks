import * as assert from 'assert';
import { ChangeTracker } from '../../core/change_tracker';
import { add, change, FakeFile, file, numberedLines, otherFile, setup, state } from './helpers';

suite('change tracker', () => {
    suite('typing', () => {
        test('lines added and removed above a bookmark move it', () => {
            let { list, doc } = setup(numberedLines(10), 2, 5);
            doc.edit(change(3, 0, 3, 0, 'new\nnew\n'));
            assert.strictEqual(state(list), '2:2 5:7');
            doc.edit(change(0, 0, 2, 0, ''));
            assert.strictEqual(state(list), '2:0 5:5');
        });

        test('enter moves the bookmark with the text', () => {
            let { list, doc } = setup(['a', '    foo bar', 'b'], 1);
            doc.edit(change(1, 4, 1, 4, '\n    '));
            assert.strictEqual(state(list), '1:2');
            doc.edit(change(2, 8, 2, 8, '\n    '));
            assert.strictEqual(state(list), '1:2');
            assert.strictEqual(list.bookmarks[0].lineText, 'foo');
        });

        test('typing in a line updates the line text, also when it becomes empty', () => {
            let { list, doc } = setup(numberedLines(3), 1);
            doc.edit(change(1, 0, 1, 2, ''));
            assert.strictEqual(state(list), '1:1');
            assert.strictEqual(list.bookmarks[0].lineText, '');
        });

        test('joining two bookmarked lines keeps both, and undo separates them', () => {
            let { list, doc } = setup(numberedLines(5), 1, 2);
            doc.edit(change(1, 2, 2, 0, ''));
            assert.strictEqual(state(list), '1:1 2:1');
            doc.undo();
            assert.strictEqual(state(list), '1:1 2:2');
            doc.redo();
            assert.strictEqual(state(list), '1:1 2:1');
        });

        test('deleting whole lines deletes their bookmarks only', () => {
            for (let edit of [change(2, 0, 4, 0, ''), change(1, 2, 3, 2, '')]) {
                let { list, doc } = setup(numberedLines(6), 1, 2, 3, 4);
                doc.edit(edit);
                assert.strictEqual(state(list), '1:1 4:2');
            }
        });

        test('blank lines: enter keeps the bookmark, deleting the line deletes it', () => {
            let { list, doc } = setup(['a', '', 'b', ''], 1, 3);
            doc.edit(change(1, 0, 1, 0, '\n'));
            assert.strictEqual(state(list), '1:1 3:4');
            doc.edit(change(1, 0, 2, 0, ''));
            assert.strictEqual(state(list), '3:3');
            doc.edit(change(2, 1, 3, 0, ''));
            assert.strictEqual(state(list), '');
        });

        test('a line pasted above a blank line moves its bookmark down', () => {
            for (let blank of ['', '    ']) {
                let { list, doc } = setup(['a', blank, 'b'], 1);
                doc.edit(change(1, 0, 1, 0, 'new\n'));
                assert.strictEqual(state(list), '1:2');
                doc.edit(change(2, 0, 2, 0, 'x\ny\n'));
                assert.strictEqual(state(list), '1:4');
                doc.edit(change(4, 0, 4, 0, 'typed\nmore'));
                assert.strictEqual(state(list), '1:4');
            }
        });

        test('blank lines with an uncertain bookmark work the same', () => {
            let { list, doc } = setup(['a', 'b', 'c'], 1);
            doc.edit(change(1, 0, 2, 0, 'x\n'));
            doc.edit(change(1, 0, 1, 1, '    '));
            assert.strictEqual(state(list), '1:1?');
            // enter, which takes the indentation away
            doc.edit(change(1, 0, 1, 4, '\n    '));
            assert.strictEqual(state(list), '1:1?');
            doc.edit(change(1, 0, 2, 0, ''));
            assert.strictEqual(state(list), '');
        });

        test('several cursors on one line and on several lines', () => {
            let { list, doc } = setup(['ab', 'cd', 'ef'], 0, 1, 2);
            doc.edit(change(0, 1, 0, 1, '\n'), change(1, 0, 1, 0, '\n'), change(1, 1, 1, 1, '\n'));
            assert.strictEqual(state(list), '0:0 1:3 2:5');
        });

        test('swapping two lines keeps both bookmarks', () => {
            // what VS Code sends for "Move Line Up" on line 2
            let { list, doc } = setup(numberedLines(4), 1, 2);
            doc.edit(change(1, 0, 2, 0, ''), change(2, 2, 2, 2, '\nL1'));
            assert.strictEqual(state(list), '2:1 1:2');
        });
    });

    // The edits are those of VS Code's "Move Line Up" and "Move Line Down", see docs/vscode-behavior.md.
    suite('moving lines around blank ones', () => {
        test('a blank line', () => {
            let { list, doc } = setup(['a', '    ', 'b', 'c'], 0, 1, 2);
            doc.edit(change(1, 0, 1, 0, 'b\n'), change(1, 4, 2, 1, ''));
            assert.strictEqual(state(list), '0:0 2:1 1:2');
            doc.undo();
            assert.strictEqual(state(list), '0:0 1:1 2:2');
            doc.edit(change(0, 0, 1, 0, ''), change(1, 4, 1, 4, '\na'));
            assert.strictEqual(state(list), '1:0 0:1 2:2');
        });

        test('a selection that ends in a blank line', () => {
            let { list, doc } = setup(['a', 'b', '', 'c', 'd'], 1, 2, 3);
            doc.edit(change(0, 0, 0, 0, 'c\n'), change(2, 0, 3, 1, ''));
            assert.strictEqual(state(list), '3:0 1:2 2:3');
        });

        test('one whose indentation changes', () => {
            let { list, doc } = setup(['a', '  ', '    c', '}'], 0, 1, 2);
            doc.edit(
                change(0, 0, 0, 0, 'c\n'), change(0, 0, 0, 0, '  '), change(1, 0, 1, 2, '    '), change(1, 2, 2, 5, '')
            );
            assert.strictEqual(doc.content, 'c\n  a\n    \n}');
            assert.strictEqual(state(list), '2:0 0:1 1:2');
        });

        test('a line past a blank one', () => {
            let { list, doc } = setup(['a', '', 'b'], 0, 1, 2);
            doc.edit(change(0, 0, 0, 0, '\n'), change(0, 1, 1, 0, ''));
            assert.strictEqual(state(list), '1:0 0:1 2:2');
            doc.undo();
            doc.edit(change(1, 0, 2, 0, ''), change(2, 1, 2, 1, '\n'));
            assert.strictEqual(state(list), '0:0 2:1 1:2');
        });

        test('several lines past a blank one, which could also be a formatter', () => {
            for (let blank of ['', '  ']) {
                let { list, doc } = setup(['a', 'b', blank, 'c'], 0, 1, 2, 3);
                doc.edit(change(0, 0, 0, 0, blank + '\n'), change(1, 1, 2, blank.length, ''));
                assert.strictEqual(doc.content, blank + '\na\nb\nc');
                assert.strictEqual(state(list), '2:0? 0:1 1:2 3:3');
                doc.undo();
                assert.strictEqual(state(list), '0:0 1:1 2:2 3:3');
                doc.redo();
                assert.strictEqual(state(list), '2:0? 0:1 1:2 3:3');

                ({ list, doc } = setup(['a', blank, 'b', 'c'], 0, 1, 2, 3));
                doc.edit(change(1, 0, 2, 0, ''), change(3, 1, 3, 1, '\n' + blank));
                assert.strictEqual(doc.content, 'a\nb\nc\n' + blank);
                assert.strictEqual(state(list), '0:0 2:1 3:2 1:3?');
            }
        });

        test('an empty line, which swaps the texts of the two lines', () => {
            let { list, doc } = setup(['a', '', 'foo'], 0, 1, 2);
            doc.edit(change(1, 0, 1, 0, 'foo'), change(2, 0, 2, 3, ''));
            assert.strictEqual(state(list), '0:0 2:1 1:2');
            doc.edit(change(1, 0, 1, 3, ''), change(2, 0, 2, 0, 'foo'));
            assert.strictEqual(state(list), '0:0 1:1 2:2');
        });

        test('other edits are no moves', () => {
            // two cursors: a line is inserted above, and the blank line is deleted
            let { list, doc } = setup(['a', '', 'b', 'c'], 1);
            doc.edit(change(0, 0, 0, 0, 'new\n'), change(1, 0, 2, 0, ''));
            assert.strictEqual(state(list), '');
            // a blank line is removed, and one with text added elsewhere
            ({ list, doc } = setup(['a', '', 'b', 'c', 'd'], 1));
            doc.edit(change(1, 0, 2, 0, ''), change(3, 1, 3, 1, '\nx'));
            assert.strictEqual(state(list), '');
            // a text is deleted, and another one is typed in the empty line below
            ({ list, doc } = setup(['a', 'foo', ''], 1, 2));
            doc.edit(change(1, 0, 1, 3, ''), change(2, 0, 2, 0, 'x'));
            assert.strictEqual(state(list), '1:1 2:2');
        });
    });

    suite('replaced blocks', () => {
        test('a line found once is certain', () => {
            let { list, doc } = setup(numberedLines(10), 4);
            doc.edit(change(2, 0, 7, 0, 'x\n  L4\ny\nz\n'));
            assert.strictEqual(state(list), '4:3');
        });

        test('of several matches, the nearest is taken and uncertain', () => {
            let { list, doc } = setup(numberedLines(10), 4);
            doc.edit(change(2, 0, 7, 0, 'L4\nx\nx\nL4\nx\n'));
            assert.strictEqual(state(list), '4:5?');
        });

        test('a line that is not found stays at the expected line, and keeps its text', () => {
            let { list, doc } = setup(numberedLines(10), 6);
            doc.edit(change(2, 0, 8, 0, 'x\ny\n'));
            assert.strictEqual(state(list), '6:4?');
            assert.strictEqual(list.bookmarks[0].lineText, 'L6');
        });

        test('an uncertain bookmark becomes certain when its line is found again', () => {
            let { list, doc } = setup(numberedLines(5), 2);
            doc.edit(change(1, 0, 4, 0, 'x\ny\nz\n'));
            assert.strictEqual(state(list), '2:2?');
            doc.edit(change(1, 0, 4, 0, 'x\ny\nL2\n'));
            assert.strictEqual(state(list), '2:3');
        });

        test('undo and redo restore certain and uncertain states', () => {
            let { list, doc } = setup(numberedLines(10), 3, 4);
            doc.edit(change(2, 0, 7, 0, 'x\ny\nL4\n'));
            assert.strictEqual(state(list), '3:3? 4:4');
            doc.undo();
            assert.strictEqual(state(list), '3:3 4:4');
            doc.redo();
            assert.strictEqual(state(list), '3:3? 4:4');
        });
    });

    suite('cut and paste', () => {
        test('cut lines take their bookmarks along, but only the first time', () => {
            let { list, doc } = setup(numberedLines(10), 2, 3, 6);
            let text = doc.cutLines(2, 4);
            assert.strictEqual(state(list), '6:3');
            doc.paste(5, text);
            assert.strictEqual(state(list), '6:3 2:5 3:6');
            doc.paste(0, text);
            assert.strictEqual(state(list), '6:6 2:8 3:9');
        });

        test('copied lines do not', () => {
            let { list, doc } = setup(numberedLines(10), 2);
            doc.paste(6, 'L2\n');
            assert.strictEqual(state(list), '2:2');
        });

        test('it works in another file, and with another indentation', () => {
            let { list, tracker, doc } = setup(['a', 'foo', 'b'], 1);
            let other = new FakeFile(tracker, otherFile, ['x', 'y']);
            doc.cutLines(1);
            other.paste(1, '\t\tfoo\n');
            assert.strictEqual(state(list), '');
            assert.strictEqual(state(list, otherFile), '1:1');
        });

        test('the line break can be cut before the line and pasted after it', () => {
            let { list, doc } = setup(numberedLines(4), 3);
            doc.edit(change(2, 2, 3, 2, ''));
            doc.paste(0, 'L3\n');
            assert.strictEqual(state(list), '3:0');
        });

        test('blank lines come back only by undo', () => {
            let { list, doc } = setup(['a', '', 'b'], 1);
            doc.cutLines(1);
            doc.paste(1, '\n');
            assert.strictEqual(state(list), '');
            doc.undo(2);
            assert.strictEqual(state(list), '1:1');
        });

        test('undo of the paste and of the cut', () => {
            let { list, doc } = setup(numberedLines(6), 2);
            let text = doc.cutLines(2);
            doc.paste(4, text);
            assert.strictEqual(state(list), '2:4');
            doc.undo();
            assert.strictEqual(state(list), '');
            doc.undo();
            assert.strictEqual(state(list), '2:2');
            doc.redo(2);
            assert.strictEqual(state(list), '2:4');
        });

        test('a bookmark that the user deleted does not come back', () => {
            let { list, doc, bookmarks } = setup(numberedLines(6), 2);
            doc.cutLines(1);
            list.deleteBookmarks([bookmarks[0].id]);
            doc.undo();
            assert.strictEqual(state(list), '');
        });

        test('nor does one whose group was deleted meanwhile', () => {
            let { list, doc } = setup(numberedLines(6), 2);
            let text = doc.cutLines(2);
            list.deleteGroup('g1', list.activeGroup);
            doc.paste(0, text);
            doc.undo(2);
            assert.strictEqual(state(list), '');
        });

        test('uncertain bookmarks come along too, and stay uncertain', () => {
            let { list, doc } = setup(numberedLines(6), 2, 4);
            doc.edit(change(2, 0, 3, 0, 'x\n'));
            assert.strictEqual(state(list), '2:2? 4:4');
            let text = doc.cutLines(2, 4);
            assert.strictEqual(state(list), '');
            doc.paste(1, text);
            assert.strictEqual(state(list), '2:1? 4:3');
            assert.strictEqual(list.bookmarks[0].lineText, 'L2');
            doc.undo(2);
            assert.strictEqual(state(list), '2:2? 4:4');
        });

        test('a block with only uncertain ones is recognised by the present line text', () => {
            let { list, doc } = setup(numberedLines(6), 2);
            doc.edit(change(2, 0, 3, 0, 'x\n'));
            doc.edit(change(2, 1, 2, 1, 'y'));
            doc.cutLines(2);
            doc.paste(0, 'L2\n');
            assert.strictEqual(state(list), '');
            doc.paste(3, '  xy\n');
            assert.strictEqual(state(list), '2:3?');
        });
    });

    suite('undo', () => {
        test('a state in which an uncertain bookmark was on another text is not taken', () => {
            let { list, doc } = setup(['a', 'b', 'c'], 1);
            doc.edit(change(1, 0, 2, 0, 'x\n'));
            doc.edit(change(0, 0, 1, 0, ''), change(2, 0, 2, 0, 'a\n'));
            doc.edit(change(0, 1, 0, 1, 'y'));
            assert.strictEqual(doc.content, 'xy\na\nc');
            assert.strictEqual(state(list), '1:0?');
            doc.undo(2);
            assert.strictEqual(state(list), '1:1?');
        });

        test('a bookmark after the end of the file does not stop it', () => {
            // the file was changed while it was closed, and wasn't checked yet
            let { list, doc } = setup(numberedLines(4), 1);
            add(list, 9);
            doc.edit(change(1, 0, 2, 0, ''));
            assert.strictEqual(state(list), '9:8');
            doc.undo();
            assert.strictEqual(state(list), '1:1 9:9');
            assert.strictEqual(list.bookmarks.find(({ line }) => line === 9)?.lineText, 'L9');
        });

        test('one undo of several edits', () => {
            let { list, doc } = setup(numberedLines(8), 2, 3, 4);
            doc.edit(change(3, 2, 4, 0, ''));
            doc.edit(change(3, 0, 3, 2, ''));
            doc.edit(change(2, 2, 3, 0, ''));
            assert.strictEqual(state(list), '2:2 3:2 4:2');
            doc.undo(3);
            assert.strictEqual(state(list), '2:2 3:3 4:4');
        });

        test('keeps a label changed since, and a bookmark moved by the user', () => {
            let { list, doc, bookmarks } = setup(numberedLines(8), 2, 3);
            doc.edit(change(2, 2, 3, 0, ''));
            list.setLabel(bookmarks[1].id, 'new');
            list.setPosition(bookmarks[0].id, { line: 5, lineText: 'L6' });
            doc.undo();
            assert.strictEqual(state(list), 'new:3 2:6');
        });
    });

    suite('outside changes', () => {
        test('removed lines make bookmarks dormant until the lines return', () => {
            let { list, doc } = setup(numberedLines(6), 2, 4);
            doc.outside(change(1, 0, 3, 0, ''));
            assert.strictEqual(state(list), '2:2z 4:2');
            doc.outside(change(1, 0, 1, 0, 'L1\nL2\n'));
            assert.strictEqual(state(list), '2:2 4:4');
        });
    });

    suite('files', () => {
        test('renaming a file or folder', () => {
            let { list, tracker } = setup(numberedLines(6), 2);
            let similar = list.addBookmark({ folder: 'f1', path: 'src2/a.ts', group: 'g1', line: 0, column: 0 });
            tracker.pathRenamed({ folder: 'f1', path: 'src' }, { folder: 'f2', path: 'lib/x' });
            assert.strictEqual(state(list, { folder: 'f2', path: 'lib/x/a.ts' }), '2:2');
            assert.strictEqual(list.getBookmark(similar.id)?.path, 'src2/a.ts');
        });

        test('undo still works after renaming the file', () => {
            let { list, tracker, doc } = setup(numberedLines(6), 2, 3);
            doc.edit(change(2, 2, 3, 0, ''));
            tracker.pathRenamed(file, otherFile);
            let lines = numberedLines(6);
            tracker.documentChanged(
                otherFile, [change(2, 2, 2, 2, '\n')], { lineCount: 6, lineAt: line => lines[line] }, 'undo'
            );
            assert.strictEqual(state(list, otherFile), '2:2 3:3');
        });

        test('deleted files and those moved out of all folders make bookmarks dormant', () => {
            for (let action of [
                (tracker: ChangeTracker) => tracker.pathDeleted({ folder: 'f1', path: 'src' }),
                (tracker: ChangeTracker) => tracker.pathRenamed(file, undefined),
            ]) {
                let { list, tracker } = setup(numberedLines(6), 2);
                action(tracker);
                assert.strictEqual(state(list), '2:2z');
            }
        });
    });

    test('each edit is one change, and one that touches no bookmark is none', () => {
        let { list, doc } = setup(numberedLines(10), 2, 3, 4);
        let causes = new Array<string>();
        list.onDidChange(({ cause, positions }) => causes.push(cause + positions.size));
        doc.edit(change(0, 0, 0, 0, 'a\n'), change(9, 0, 9, 0, 'b\n'));
        doc.edit(change(8, 0, 8, 0, 'x'));
        doc.edit(change(8, 0, 8, 0, 'x\n'));
        assert.deepStrictEqual(causes, ['tracking3']);
    });

    test('undoing an outside change restores what a later correction moved, but not what the user moved', () => {
        let { list, tracker, doc, bookmarks: [first, second] } = setup(numberedLines(10), 3, 5);
        doc.outside(change(2, 0, 6, 0, 'x\ny\nz\nL3b\nL5b\n'));
        assert.strictEqual(state(list), '3:3? 5:5?');
        tracker.correct(() => {
            list.setPosition(first.id, { line: 5, lineText: 'L3b', uncertain: false });
            list.setPosition(second.id, { line: 6, lineText: 'L5b', uncertain: false });
        });
        doc.undo();
        assert.strictEqual(state(list), '3:3 5:5');
        doc.redo();
        assert.strictEqual(state(list), '3:5 5:6');
        list.setPosition(second.id, { line: 0, lineText: 'L0' });
        doc.undo();
        assert.strictEqual(state(list), '5:0 3:3');
    });
});
