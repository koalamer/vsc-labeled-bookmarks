import * as assert from 'assert';
import { BookmarkList, checkMarker, cleanIcon, firstMarker, ListChange } from '../../core/bookmark_list';
import { maxBookmarks, maxGroups, visibleText } from '../../core/model';
import { add, file, firstGroup, icon, makeList, otherFile, state } from './helpers';

suite('bookmark list', () => {
    test('an empty list gets a group, which is active', () => {
        let list = new BookmarkList({ folders: [], groups: [], bookmarks: [] }, firstGroup);
        assert.deepStrictEqual(list.groups.map(group => group.name), ['default']);
        assert.strictEqual(list.activeGroup, list.groups[0]);
    });

    test('order: folder as in the Explorer, path, line, column', () => {
        let list = makeList();
        add(list, 1, { folder: 'f2', path: 'a.ts', label: 'e' });
        add(list, 9, { path: 'b.ts', label: 'd' });
        add(list, 5, { path: 'a.ts', column: 3, label: 'c' });
        add(list, 5, { path: 'a.ts', column: 1, label: 'b' });
        add(list, 2, { path: 'a.ts', label: 'a' });
        assert.strictEqual(list.bookmarks.map(bookmark => bookmark.label).join(''), 'abcde');
        list.setOpenFolders([...list.folders].reverse());
        assert.strictEqual(list.bookmarks.map(bookmark => bookmark.label).join(''), 'eabcd');
    });

    test('a file is found by its name in other case, unless there is one with the exact name', () => {
        let list = makeList();
        add(list, 1, { path: 'Src/Á.ts' });
        assert.deepStrictEqual(list.withKnownCase({ ...file, path: 'src/á.TS' }), { ...file, path: 'Src/Á.ts' });
        assert.deepStrictEqual(list.withKnownCase({ ...file, path: 'src/b.ts' }), { ...file, path: 'src/b.ts' });
        assert.deepStrictEqual(list.withKnownCase({ folder: 'f2', path: 'src/á.ts' }), { folder: 'f2', path: 'src/á.ts' });
        add(list, 1, { path: 'src/á.ts' });
        assert.deepStrictEqual(list.withKnownCase({ ...file, path: 'src/á.ts' }), { ...file, path: 'src/á.ts' });
    });

    test('one event per change, with everything it affected', () => {
        let list = makeList();
        let changes = new Array<ListChange>();
        list.onDidChange(change => changes.push(change));
        let [a, b] = list.change('tracking', () => [add(list, 1), add(list, 2)]);
        list.setLabel(a.id, 'new');
        list.setLabel(a.id, 'new');
        list.moveToGroup([a.id, b.id], 'g2');
        assert.deepStrictEqual(
            changes.map(({ cause, bookmarks, positions }) => [cause, bookmarks.size, positions.size]),
            [['tracking', 2, 2], ['user', 1, 0], ['user', 2, 0]]
        );
    });

    test('bookmarks sharing a line are all kept, dormant ones are not on a line', () => {
        let list = makeList();
        add(list, 1);
        add(list, 1);
        list.setPosition(add(list, 1).id, { state: 'dormant' });
        assert.strictEqual(list.onLine(file, 1).length, 2);
        assert.strictEqual(list.inFile(file).length, 3);
        assert.strictEqual(list.inFile(otherFile).length, 0);
    });

    test('deleting a group deletes all its bookmarks and activates the first group', () => {
        let list = makeList();
        add(list, 1);
        list.setPosition(add(list, 2).id, { state: 'dormant' });
        add(list, 3, { folder: 'f2' });
        add(list, 4, { group: 'g2' });
        list.setOpenFolders(list.folders.slice(0, 1));
        assert.deepStrictEqual(list.countInGroup('g1'), { placed: 1, dormant: 1, inMissingFolders: 1 });
        list.deleteGroup('g1', firstGroup);
        assert.strictEqual(state(list), '4:4');
        assert.strictEqual(list.getData().bookmarks.length, 1);
        assert.strictEqual(list.activeGroup.id, 'g2');
        list.deleteGroup('g2', firstGroup);
        assert.deepStrictEqual(list.groups.map(group => group.name), ['default']);
    });

    test('group names', () => {
        let list = makeList();
        assert.strictEqual(list.checkGroupName(' '), 'empty');
        assert.strictEqual(list.checkGroupName('x'.repeat(41)), 'too long');
        assert.strictEqual(list.checkGroupName('other'), 'taken');
        assert.strictEqual(list.checkGroupName('other', 'g2'), undefined);
        assert.strictEqual(list.checkGroupName('Other'), undefined);
        assert.strictEqual(list.checkGroupName('a\nb'), 'invalid');
        assert.throws(() => list.addGroup('other', icon));
    });

    test('bookmarks of a missing folder are out of sight, and return with it', () => {
        let list = makeList();
        let folders = list.folders;
        add(list, 1, { folder: 'f2' });
        list.setOpenFolders([folders[0]]);
        assert.strictEqual(list.bookmarks.length, 0);
        assert.deepStrictEqual(list.missingFolders, [folders[1]]);
        assert.strictEqual(list.getData().bookmarks.length, 1);
        list.setOpenFolders(folders);
        assert.strictEqual(list.bookmarks.length, 1);
        assert.throws(() => list.deleteMissingFolder('f2'));
        list.setOpenFolders([folders[0]]);
        list.deleteMissingFolder('f2');
        assert.strictEqual(list.getData().bookmarks.length, 0);
    });

    test('a deleted bookmark takes its placement history along', () => {
        let list = makeList();
        let [a, b] = [add(list, 1), add(list, 2)];
        let version = { blob: 'a'.repeat(40), path: file.path };
        list.setTrackedFile({
            ...file,
            versions: [{ id: 1, ...version }, { id: 2, ...version }],
            placements: [
                { bookmark: a.id, version: 1, line: 1, confirmed: true },
                { bookmark: b.id, version: 2, line: 2, confirmed: true },
            ],
        });
        list.deleteBookmarks([a.id]);
        let tracked = list.getTrackedFile(file);
        assert.deepStrictEqual(tracked?.placements.map(placement => placement.bookmark), [b.id]);
        assert.deepStrictEqual(tracked?.versions.map(({ id }) => id), [2]);
    });

    test('single characters as icons', () => {
        for (let marker of ['x', '名', 'e\u0301', '❤️', '1️⃣', '👍🏽', '🇭🇺', '👨‍👩‍👧‍👦', '🏴󠁧󠁢󠁥󠁮󠁧󠁿']) {
            assert.strictEqual(checkMarker(` ${marker}\n`), undefined, marker);
            assert.strictEqual(cleanIcon({ ...icon, shape: 'unicode', unicodeMarker: ` ${marker}\n` }).unicodeMarker, marker);
        }
        for (let text of ['', ' ', '\n', '\ud83d', '\u200b', '\ufe0f']) {
            assert.strictEqual(checkMarker(text), 'empty', JSON.stringify(text));
        }
        for (let text of ['ab', '👀🐞', '🇭🇺🇭🇺', 'a b']) {
            assert.strictEqual(checkMarker(text), 'several', text);
        }
        assert.strictEqual(checkMarker('👨🏽‍👩🏽‍👧🏽‍👦🏽'), 'too long');
    });

    test('the first visible character of a text', () => {
        for (let [text, marker] of [
            ['ab', 'a'], [' x ', 'x'], ['👩‍💻🐞', '👩‍💻'], ['🇭🇺🇭🇺', '🇭🇺'], ['\u200b\nab', 'a'],
            ['', undefined], [' \u200b', undefined], ['👨🏽‍👩🏽‍👧🏽‍👦🏽', undefined], ['👨🏽‍👩🏽‍👧🏽‍👦🏽a', undefined],
        ] as const) {
            assert.strictEqual(firstMarker(text), marker, JSON.stringify(text));
        }
    });

    test('limits only count for what is new', () => {
        let list = makeList();
        list.change('user', () => {
            for (let i = 0; i < maxBookmarks - 1; i++) {
                add(list, i);
            }
        });
        assert.strictEqual(list.exceededLimit({ bookmarks: 1 }), undefined);
        assert.strictEqual(list.exceededLimit({ bookmarks: 2 }), 'bookmarks');
        assert.strictEqual(list.exceededLimit({ bookmarks: 2, deleted: 1 }), undefined);
        list.setOpenFolders([]);
        assert.strictEqual(list.exceededLimit({ bookmarks: 2 }), 'bookmarks', 'missing folders count too');
        assert.strictEqual(list.exceededLimit({ groups: maxGroups - 2 }), undefined);
        assert.strictEqual(list.exceededLimit({ groups: maxGroups - 1 }), 'groups');

        // one that was deleted comes back
        list.setOpenFolders([{ id: 'f1', name: 'one', uri: 'file:///one' }]);
        let [first] = list.bookmarks;
        list.deleteBookmarks([first.id]);
        add(list, 9000);
        add(list, 9001);
        list.restoreBookmark(first);
        assert.strictEqual(list.bookmarks.length, maxBookmarks + 1);
        assert.strictEqual(list.exceededLimit({}), undefined);
    });

    test('characters that could make a text look different are shown', () => {
        assert.strictEqual(visibleText('a\nb\u202ec\u2066d\x85'), 'a\ufffdb\ufffdc\ufffdd\ufffd');
        for (let text of ['a\tb', '👩‍💻', 'שלום \u200f(x)', 'é']) {
            assert.strictEqual(visibleText(text), text);
        }
    });

    test('paths outside the folder are refused', () => {
        let list = makeList();
        for (let path of ['../a.ts', '/a.ts', 'a/../../b', 'C:/a', 'a\\b', '', 'a//b', './a']) {
            assert.throws(() => add(list, 1, { path }), path);
        }
    });
});
