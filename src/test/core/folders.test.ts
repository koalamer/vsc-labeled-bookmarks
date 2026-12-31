import * as assert from 'assert';
import { BookmarkList, ListChange } from '../../core/bookmark_list';
import { outermostFolders, relativePath } from '../../core/locations';
import { rebasePath, TrackedFile } from '../../core/model';
import { add, firstGroup, icon, makeList } from './helpers';

const outer = { name: 'outer', uri: 'file:///w/outer' };
const inner = { name: 'inner', uri: 'file:///w/outer/sub%20dir/inner' };
const other = { name: 'other', uri: 'file:///w/other' };

function open(list: BookmarkList, ...folders: Array<{ name: string, uri: string }>) {
    list.updateFolders(folders, () => false);
}

function folderId(list: BookmarkList, name: string): string {
    return list.folders.find(folder => folder.name === name)?.id ?? assert.fail('no folder ' + name);
}

// For example 'inner/a.ts', sorted by label.
function places(list: BookmarkList): string {
    return [...list.bookmarks]
        .sort((a, b) => (a.label ?? '').localeCompare(b.label ?? ''))
        .map(bookmark => list.getFolder(bookmark.folder)?.name + '/' + bookmark.path).join(' ');
}

function emptyList(...folders: Array<{ name: string, uri: string }>): BookmarkList {
    let list = new BookmarkList({ folders: [], groups: [{ id: 'g1', name: 'default', ...icon }], bookmarks: [] }, firstGroup);
    open(list, ...folders);
    return list;
}

suite('folders', () => {
    test('paths relative to a folder', () => {
        let cases: Array<[string, string, string | undefined]> = [
            ['file:///a', 'file:///a/b/c%20d%25.ts', 'b/c d%.ts'],
            ['file:///a', 'file:///a', ''],
            ['file:///a/', 'file:///a', ''],
            ['file:///a', 'file:///ab/c', undefined],
            ['file:///a', 'file:///A/b', undefined],
            ['file:///', 'file:///a/b', 'a/b'],
            ['file:///a', 'git:/a/b', undefined],
            ['file:///a', 'file://server/a/b', undefined],
            ['vfs://x/a?v=1', 'vfs://x/a/b?v=1', 'b'],
            ['vfs://x/a?v=1', 'vfs://x/a/b?v=2', undefined],
            ['file:///a', 'file:///a/%', undefined],
        ];
        for (let [folder, uri, expected] of cases) {
            assert.strictEqual(relativePath(folder, uri, false), expected, `${folder} ${uri}`);
        }
        assert.strictEqual(relativePath('file:///c%3A/Work', 'file:///c%3A/work/Src/A.ts', true), 'Src/A.ts');
        assert.strictEqual(relativePath('vfs://x/Work', 'vfs://x/work/a', true), undefined);
        // letters outside ASCII are escaped: "É" is %C3%89 and "é" is %C3%A9
        assert.strictEqual(relativePath('file:///%C3%89t%C3%A9', 'file:///%C3%A9T%C3%89/A%20%C3%89', true), 'A É');
        assert.strictEqual(relativePath('file:///%C3%89', 'file:///%C3%A9/a', false), undefined);
        assert.strictEqual(relativePath('file:///%C3%89', 'file:///%C3%89a/a', true), undefined);
    });

    test('moving a path along with a folder', () => {
        assert.strictEqual(rebasePath('a/b', '', 'x/y'), 'x/y/a/b');
        assert.strictEqual(rebasePath('a/b', 'a', ''), 'b');
        assert.strictEqual(rebasePath('a/b', 'a/b', 'c'), 'c');
        assert.strictEqual(rebasePath('ab/c', 'a', ''), undefined);
        assert.strictEqual(rebasePath('A/É/C', 'a/é', 'X'), undefined);
        assert.strictEqual(rebasePath('A/É/C', 'a/é', 'X', true), 'X/C');
        assert.strictEqual(rebasePath('A/É', 'a/é/c', 'X', true), undefined);
    });

    test('folders inside others and repeated ones are left out', () => {
        assert.deepStrictEqual(outermostFolders([inner, other, outer, outer], () => false), [other, outer]);
    });

    test('a folder keeps its id when it is renamed in VS Code, reordered, or removed and added again', () => {
        let list = emptyList(outer, other);
        add(list, 1, { folder: folderId(list, 'other') });
        let id = folderId(list, 'other');
        open(list, { ...other, name: 'new name' }, outer);
        assert.strictEqual(list.folders[0].id, id);
        open(list, outer);
        assert.strictEqual(list.bookmarks.length, 0);
        assert.deepStrictEqual(list.missingFolders.map(folder => folder.id), [id]);
        open(list, outer, other);
        assert.strictEqual(places(list), 'other/src/a.ts');
    });

    test('a missing folder without bookmarks is forgotten', () => {
        let list = emptyList(outer, other);
        open(list, outer);
        assert.strictEqual(list.missingFolders.length, 0);
        assert.strictEqual(list.getData().folders.length, 1);
    });

    test('opening the outer folder and closing it again', () => {
        let list = emptyList(inner);
        let bookmark = add(list, 1, { folder: folderId(list, 'inner'), path: 'a.ts' });
        let tracked: TrackedFile = {
            folder: bookmark.folder, path: 'a.ts',
            versions: [{ id: 1, blob: 'a'.repeat(40), path: 'old.ts' }],
            placements: [{ bookmark: bookmark.id, version: 1, line: 1, confirmed: true }],
        };
        list.setTrackedFile(tracked);

        let changes = new Array<ListChange>();
        list.onDidChange(change => changes.push(change));
        open(list, inner, outer);
        assert.strictEqual(places(list), 'outer/sub dir/inner/a.ts');
        assert.strictEqual(list.missingFolders.length, 0);
        assert.strictEqual(changes.length, 1);
        assert.strictEqual(list.trackedFiles[0].path, 'sub dir/inner/a.ts');
        assert.strictEqual(list.trackedFiles[0].versions[0].path, 'sub dir/inner/old.ts');

        add(list, 2, { folder: folderId(list, 'outer'), path: 'b.ts' });
        open(list, inner);
        assert.strictEqual(places(list), 'inner/a.ts');
        assert.deepStrictEqual(list.trackedFiles, [{ ...tracked, folder: folderId(list, 'inner') }]);
        assert.deepStrictEqual(list.missingFolders.map(({ name }) => name), ['outer']);

        open(list, outer);
        assert.strictEqual(places(list), 'outer/sub dir/inner/a.ts outer/b.ts');
    });

    test('upper and lower case, on a disk that tells them apart and on one that doesn\'t', () => {
        let work = { name: 'work', uri: 'file:///w/Work' };
        let [sub, otherWork] = [{ name: 'sub', uri: 'file:///w/work/SUB' }, { name: 'other work', uri: 'file:///w/work' }];
        for (let ignoreCase of [true, false]) {
            let update = (...folders: Array<{ name: string, uri: string }>) => list.updateFolders(folders, () => ignoreCase);
            let list = emptyList(work);
            let tracked: TrackedFile = {
                folder: folderId(list, 'work'), path: 'Sub/a.ts',
                versions: [{ id: 1, blob: 'a'.repeat(40), path: 'sub/old.ts' }], placements: [],
            };
            let { id } = add(list, 1, { folder: tracked.folder, path: tracked.path });
            list.setTrackedFile({ ...tracked, placements: [{ bookmark: id, version: 1, line: 1, confirmed: true }] });

            update(sub);
            assert.strictEqual(places(list), ignoreCase ? 'sub/a.ts' : '');
            assert.strictEqual(list.missingFolders.length, ignoreCase ? 0 : 1);
            if (ignoreCase) {
                assert.deepStrictEqual(list.trackedFiles.map(({ path, versions }) => [path, versions[0].path]), [['a.ts', 'old.ts']]);
            }
            update(work);
            assert.strictEqual(places(list), ignoreCase ? 'work/SUB/a.ts' : 'work/Sub/a.ts');
            update(otherWork);
            assert.strictEqual(places(list), ignoreCase ? 'other work/SUB/a.ts' : '');
        }
    });

    test('each folder is compared as its own disk does it', () => {
        let folders = ['file:///one/Work', 'file:///one/work', 'file:///two/Work', 'file:///two/work/sub']
            .map(uri => ({ name: uri, uri }));
        let ignoresCase = (uri: string) => uri.startsWith('file:///two');
        assert.deepStrictEqual(outermostFolders(folders, ignoresCase), folders.slice(0, 3));

        let list = new BookmarkList({ folders: [], groups: [], bookmarks: [] }, firstGroup);
        list.updateFolders([folders[0], folders[2]], ignoresCase);
        let data = {
            folders: [{ ...folders[1], id: 'x' }, { name: 'y', id: 'y', uri: 'file:///two/work' }],
            groups: [{ id: 'g', name: 'default', ...icon }], bookmarks: [],
        };
        list.merge(data, ignoresCase);
        assert.deepStrictEqual(list.missingFolders.map(({ id }) => id), ['x']);
    });

    test('moving the bookmarks of a missing folder', () => {
        let list = emptyList(outer, other);
        let [from, to] = [folderId(list, 'other'), folderId(list, 'outer')];
        let version = { id: 1, blob: 'a'.repeat(40), path: 'a.ts' };
        let track = (folder: string, path: string, bookmark: string, blob: string) => list.setTrackedFile({
            folder, path, versions: [{ ...version, path, blob, commit: blob }],
            placements: [{ bookmark, version: 1, line: 1, confirmed: true }],
        });
        let moved = add(list, 1, { folder: from, path: 'a.ts' });
        add(list, 2, { folder: from, path: 'a.ts' });
        track(from, 'a.ts', moved.id, 'a'.repeat(40));
        let present = add(list, 2, { folder: to, path: 'sub/a.ts' });
        track(to, 'sub/a.ts', present.id, 'b'.repeat(40));

        assert.throws(() => list.moveMissingFolder(from, { folder: to, path: '' }), 'it is open');
        open(list, outer);
        assert.throws(() => list.moveMissingFolder(from, { folder: to, path: '../x' }));
        assert.strictEqual(list.moveMissingFolder(from, { folder: to, path: 'sub' }), 1);
        assert.strictEqual(places(list), 'outer/sub/a.ts outer/sub/a.ts');
        assert.strictEqual(list.missingFolders.length, 0);

        let [tracked, ...rest] = list.trackedFiles;
        assert.strictEqual(rest.length, 0);
        assert.deepStrictEqual(tracked.versions.map(({ id, blob }) => id + blob[0]), ['1b', '2a']);
        assert.deepStrictEqual(
            tracked.placements.map(({ bookmark, version }) => [bookmark, version]), [[present.id, 1], [moved.id, 2]]
        );
    });

    test('merging another list', () => {
        let source = makeList();
        source.addGroup('third', icon);
        add(source, 1);
        add(source, 2, { group: 'g2' });
        add(source, 3, { folder: 'f2' });

        let list = emptyList({ name: 'one', uri: 'file:///one' });
        let own = add(list, 1, { folder: folderId(list, 'one') });
        assert.deepStrictEqual(list.merge(source.getData(), () => false), { added: 2, alreadyPresent: 1 });
        assert.strictEqual(places(list), 'one/src/a.ts one/src/a.ts');
        assert.ok(list.getBookmark(own.id) !== undefined);
        assert.deepStrictEqual(list.groups.map(({ name }) => name), ['default', 'other', 'third']);
        assert.deepStrictEqual(list.missingFolders.map(({ name }) => name), ['two']);
        assert.deepStrictEqual(list.merge(source.getData(), () => false), { added: 0, alreadyPresent: 3 });
    });

    test('merging never replaces a bookmark with the same id', () => {
        let list = makeList();
        let bookmark = add(list, 1);
        let changed = { ...list.getData(), bookmarks: [{ ...bookmark, line: 7 }] };
        assert.strictEqual(list.merge(changed, () => false).added, 1);
        assert.deepStrictEqual(list.bookmarks.map(({ line }) => line), [1, 7]);
    });
});
