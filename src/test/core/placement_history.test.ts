import * as assert from 'assert';
import { describeInCommitted, findUncommittedLine, followLine, parseDiff } from '../../core/file_diff';
import { splitLines } from '../../core/line_edits';
import { Bookmark, fileKey, maxPlacements, TrackedFile } from '../../core/model';
import { getContentId, isRecorded, placeByText, recordPlacements } from '../../core/placement_history';
import { add, file, makeList } from './helpers';

const blob = (n: number) => n.toString(16).padStart(40, '0');
const certain = (line: number) => ({ line, uncertain: false });
const guess = (line: number) => ({ line, uncertain: true });

suite('File diff', () => {
    let diff = parseDiff([
        'diff --git a/f b/f', `index ${blob(1)}..${blob(2)} 100644`, '--- a/f', '+++ b/f',
        '@@ -0,0 +1 @@', '+new',
        '@@ -2 +3 @@', '-b', '+B',
        '@@ -4,3 +5,2 @@ c', '-d', '--- e', '-f', '+  f', '+z',
        '@@ -8,2 +8,0 @@', '-h', '-i',
        '@@ -12 +11,2 @@', '-l', '\\ No newline at end of file', '+l', '+index 1..2', '\\ No newline at end of file', '',
    ].join('\n'));
    let hunks = diff?.hunks ?? [];

    test('is read from the output of git', () => {
        assert.strictEqual(diff?.newBlob, blob(2));
        assert.deepStrictEqual(hunks.map(({ oldStart, oldLines, newStart, newLines }) =>
            [oldStart, oldLines.length, newStart, newLines.length]
        ), [[0, 0, 0, 1], [1, 1, 2, 1], [3, 3, 4, 2], [7, 2, 8, 0], [11, 1, 10, 2]]);
        assert.deepStrictEqual(hunks[2].oldLines, ['d', '-- e', 'f']);
        assert.strictEqual(parseDiff('@@ -1,2 +1 @@\n-a\n'), undefined);
        assert.deepStrictEqual(parseDiff(''), { newBlob: undefined, hunks: [] });
    });

    test('tells where lines went', () => {
        assert.deepStrictEqual(followLine(hunks, 0), certain(1));
        assert.deepStrictEqual(followLine(hunks, 1), certain(2)); // edited
        assert.deepStrictEqual(followLine(hunks, 2), certain(3));
        assert.deepStrictEqual(followLine(hunks, 3), guess(4));
        assert.deepStrictEqual(followLine(hunks, 3, 'z'), certain(5)); // by its later text
        assert.deepStrictEqual(followLine(hunks, 5), certain(4)); // indented
        assert.deepStrictEqual(followLine(hunks, 6), certain(6));
        assert.strictEqual(followLine(hunks, 7), 'absent');
        assert.deepStrictEqual(followLine(hunks, 9), certain(8));
        assert.deepStrictEqual(followLine(hunks, 20), certain(20));
    });

    test('describes uncommitted lines by the committed ones above', () => {
        assert.deepStrictEqual(describeInCommitted(hunks, 0), { afterLine: -1, offset: 1 });
        assert.deepStrictEqual(describeInCommitted(hunks, 2), { line: 1 });
        assert.deepStrictEqual(describeInCommitted(hunks, 5), { afterLine: 2, offset: 2 });
        assert.deepStrictEqual(describeInCommitted(hunks, 11), { afterLine: 10, offset: 2 });
    });

    test('finds uncommitted lines again', () => {
        let hunks = parseDiff('@@ -1,0 +2 @@\n+x\n@@ -5,0 +7,3 @@\n+p\n+q\n+p\n')?.hunks ?? [];
        let above = { afterLine: 4, offset: 1 };
        assert.deepStrictEqual(findUncommittedLine(hunks, above, 'p'), certain(6)); // the same text further down doesn't matter
        assert.deepStrictEqual(findUncommittedLine(hunks, above, 'q'), certain(7));
        assert.deepStrictEqual(findUncommittedLine(hunks, { afterLine: 4, offset: 2 }, 'p'), guess(6));
        assert.deepStrictEqual(findUncommittedLine(hunks, above, 'gone'), guess(6));
        assert.deepStrictEqual(findUncommittedLine(hunks, { afterLine: 9, offset: 1 }, 'x'), certain(1));
        assert.strictEqual(findUncommittedLine(hunks, { afterLine: 9, offset: 1 }, 'gone'), 'absent');
        assert.strictEqual(findUncommittedLine([], above, 'p'), 'absent');
    });

    test('keeps uncommitted lines among the added ones that are left there', () => {
        let find = (diff: string, offset: number, lineText?: string) =>
            findUncommittedLine(parseDiff(diff)?.hunks ?? [], { afterLine: 2, offset }, lineText);
        // the committed line above was changed too
        assert.deepStrictEqual(find('@@ -3 +3,2 @@\n-c\n+C\n+X2\n', 1, 'X1'), guess(3));
        assert.deepStrictEqual(find('@@ -3 +3,2 @@\n-c\n+C\n+X1\n', 1), guess(3));
        assert.deepStrictEqual(find('@@ -3 +3,2 @@\n-c\n+C\n+X1\n', 1, 'X1'), certain(3));
        assert.deepStrictEqual(find('@@ -3,2 +3 @@\n-c\n-d\n+x\n', 1, 'X1'), guess(2));
        // fewer are left
        assert.deepStrictEqual(find('@@ -3,0 +4 @@\n+x\n', 2, 'X1'), guess(3));
        // only the committed line is left, or not even that
        assert.strictEqual(find('@@ -3 +3 @@\n-c\n+C\n', 1, 'X1'), 'absent');
        assert.strictEqual(find('@@ -3 +2,0 @@\n-c\n', 1, 'X1'), 'absent');
        // the line above was moved, which says nothing about this one
        assert.strictEqual(find('@@ -3 +2,0 @@\n-c\n@@ -8,0 +8,2 @@\n+c\n+x\n', 1, 'X1'), 'absent');
    });

    test('follows a line that was moved elsewhere', () => {
        let follow = (diff: string, line: number) => followLine(parseDiff(diff)?.hunks ?? [], line);
        assert.deepStrictEqual(follow('@@ -2 +1,0 @@\n-b\n@@ -5,0 +5,2 @@\n+x\n+  b\n', 1), guess(5));
        assert.deepStrictEqual(follow('@@ -1,0 +2,2 @@\n+x\n+b\n@@ -5 +6,0 @@\n-b\n', 4), guess(2));
        assert.deepStrictEqual(follow('@@ -2,2 +2 @@\n-b\n-c\n+x\n@@ -5,0 +5 @@\n+b\n', 1), guess(4));
        // it could be any of several, or a blank one
        assert.strictEqual(follow('@@ -2 +1,0 @@\n-b\n@@ -5,0 +5,2 @@\n+b\n+b\n', 1), 'absent');
        assert.strictEqual(follow('@@ -2 +1,0 @@\n-\n@@ -5,0 +5 @@\n+\n', 1), 'absent');
    });
});

suite('Placement history', () => {
    let empty: TrackedFile = { ...file, versions: [], placements: [] };
    let seen = (n: number, head: number | undefined) => ({
        blob: blob(n), path: file.path, head: head === undefined ? undefined : { commit: blob(100 + head), blob: blob(head) }
    });
    let at = (line: number | null, confirmed = false) => ({ bookmark: 'b', line, confirmed });
    let describe = ({ versions, placements }: TrackedFile) => placements.map(({ version, line, afterLine, offset, confirmed }) => {
        let { blob, commit } = versions.find(({ id }) => id === version) ?? assert.fail();
        return parseInt(blob, 16) + (commit === undefined ? '*' : '') + ':' + (line ?? (afterLine === undefined ? 'none' : `${afterLine}+${offset}`))
            + (confirmed ? '!' : '');
    }).join(' ');

    test('has one uncommitted version, which can become a committed one', () => {
        let tracked = recordPlacements(empty, seen(1, 1), [at(5, true)]);
        tracked = recordPlacements(tracked, seen(2, 1), [{ ...at(6), inHead: { line: 5 } }]);
        assert.strictEqual(describe(tracked), '2*:6 1:5!');
        assert.ok(!isRecorded(tracked, ['b']));
        tracked = recordPlacements(tracked, seen(3, 1), [at(7)]);
        assert.strictEqual(describe(tracked), '3*:7 1:5!');
        // stashed and brought back
        assert.strictEqual(describe(recordPlacements(tracked, seen(1, 1), [at(5)])), '1:5! 3*:7');
        // committed, and changed again before it was noticed
        tracked = recordPlacements(tracked, seen(4, 3), [at(8)]);
        assert.strictEqual(describe(tracked), '4*:8 3:7 1:5!');
        tracked = recordPlacements(tracked, seen(4, 4), [at(8)]);
        assert.ok(isRecorded(tracked, ['b']));
        assert.ok(!isRecorded(tracked, ['b', 'c']));
    });

    test('keeps the uncommitted version until there is another one', () => {
        let tracked = recordPlacements(empty, seen(2, 1), [{ ...at(6), inHead: { line: 5 } }]);
        // no bookmark had a certain position
        assert.strictEqual(describe(recordPlacements(tracked, seen(3, 1), [])), '2*:6 1:5');
        assert.strictEqual(describe(recordPlacements(tracked, seen(3, 1), [at(7)])), '3*:7 1:5');
    });

    test('knows uncommitted lines by the committed ones above', () => {
        let line = { ...at(6, true), inHead: { afterLine: 4, offset: 2 } };
        let tracked = recordPlacements(empty, seen(2, 1), [line]);
        assert.strictEqual(describe(tracked), '2*:6! 1:4+2!');
        tracked = recordPlacements(tracked, seen(3, 1), [{ ...at(7), inHead: { afterLine: 4, offset: 3 } }]);
        assert.strictEqual(describe(tracked), '3*:7 1:4+3');
    });

    test('is limited, and keeps confirmed placements the longest', () => {
        let tracked = recordPlacements(empty, seen(1, 1), [at(1, true)]);
        for (let n = 2; n <= maxPlacements + 5; n++) {
            tracked = recordPlacements(tracked, seen(n, n), [at(n), { bookmark: 'c', line: n, confirmed: true }]);
        }
        let own = tracked.placements.filter(({ bookmark }) => bookmark === 'b');
        assert.strictEqual(own.length, maxPlacements);
        assert.deepStrictEqual([own[0].line, own[own.length - 2].line, own[own.length - 1].line], [25, 7, 1]);
        assert.strictEqual(tracked.placements.length, 2 * maxPlacements);
    });

    test('is kept only for the file a bookmark is in', () => {
        let list = makeList();
        let { id } = add(list, 5);
        let { id: other } = add(list, 6);
        list.setTrackedFile(recordPlacements(empty, seen(1, 1), [
            { bookmark: id, line: 5, confirmed: true }, { bookmark: other, line: 6, confirmed: true }
        ]));
        list.setPosition(id, { path: 'src/b.ts' });
        assert.deepStrictEqual(list.getTrackedFile(file)?.placements.map(({ bookmark }) => bookmark), [other]);
        list.forgetPlacements([other]);
        assert.deepStrictEqual(list.getTrackedFile(file)?.versions, []);
        list.deleteBookmarks([other]);
        assert.strictEqual(list.getTrackedFile(file), undefined);
    });

    test('says when a file has to be checked again, also if it was never checked', () => {
        let list = makeList();
        let forgotten = new Array<string>();
        list.onDidChange(change => forgotten.push(...change.forgotten));
        list.forgetContent(file);
        assert.deepStrictEqual(forgotten, [fileKey(file)]);
    });

    test('content ids ignore line endings', () => {
        assert.strictEqual(getContentId('a\r\nb\n'), getContentId('a\nb\r\n'));
        assert.notStrictEqual(getContentId('a\nb'), getContentId('a\nb\n'));
        assert.strictEqual(getContentId('a\n'), '78981922613b2afb6025042ff6bd878ac1994e85'); // as in git
    });

    test('without git, the line text is searched for', () => {
        let lines = splitLines('x\n  a\nb\n\nb\nc');
        let text = { lineCount: lines.length, lineAt: (line: number) => lines[line] };
        let place = (line: number, lineText: string | undefined, isUnchecked: boolean, values: Partial<Bookmark> = {}) =>
            placeByText({ ...add(makeList(), line), lineText, ...values }, text, isUnchecked);
        assert.deepStrictEqual(place(3, 'a', false), certain(1));
        assert.deepStrictEqual(place(5, 'b', false), guess(4));
        assert.deepStrictEqual(place(2, 'b', false), guess(2));
        assert.deepStrictEqual(place(2, 'b', true), certain(2)); // nothing says that the file changed
        assert.deepStrictEqual(place(2, 'gone', false), guess(2));
        assert.strictEqual(place(9, 'gone', false), 'absent');
        assert.deepStrictEqual(place(3, '', false), guess(3));
        assert.deepStrictEqual(place(3, undefined, true), certain(3));
        assert.deepStrictEqual(place(3, undefined, false), guess(3));
        let dormant = { state: 'dormant' } as const;
        assert.strictEqual(place(2, 'gone', true, dormant), 'absent');
        assert.strictEqual(place(3, undefined, true, dormant), 'absent');
        assert.deepStrictEqual(place(2, 'b', true, dormant), certain(2));
    });
});
