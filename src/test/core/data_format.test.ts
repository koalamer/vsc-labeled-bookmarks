import * as assert from 'assert';
import { BookmarkList } from '../../core/bookmark_list';
import {
    parseBookmarks, parseTracking, serializeBookmarks, serializeCombined, serializeExport, serializeTracking
} from '../../core/data_format';
import { TrackedFile } from '../../core/model';
import { add, file, firstGroup, makeList } from './helpers';

const savedAt = new Date('2026-12-30T16:00:00Z');
const options = { includeLineText: true, savedAt };

function saved(change: (content: any) => void = () => { }): string {
    let list = makeList();
    add(list, 1);
    add(list, 2, { label: undefined });
    let content = JSON.parse(serializeBookmarks(list.getData(), options));
    change(content);
    return JSON.stringify(content);
}

function parseChanged(change: (content: any) => void) {
    let parsed = parseBookmarks(saved(change));
    assert.ok(parsed.result === 'ok');
    return { bookmarks: parsed.data.bookmarks.length, groups: parsed.data.groups.length, skipped: parsed.skipped };
}

suite('data format', () => {
    test('nothing is lost by saving and loading, whatever the names are', () => {
        let list = makeList();
        let group = list.addGroup('árvíz 名 <&">', { shape: 'unicode', color: '#F00', unicodeMarker: '👩‍💻' });
        list.addGroup('long marker', { shape: 'unicode', color: 'nonsense', unicodeMarker: '🚀'.repeat(20) });
        list.addGroup('no marker', { shape: 'unicode', color: '00ff00', unicodeMarker: '\n' });
        add(list, 1, { group: group.id, label: 'line\nbreak\0 and\ttab ' + 'x'.repeat(2000), path: 'ű/名 1.ts' });
        list.setPosition(add(list, 2, { lineText: undefined }).id, { uncertain: true });
        list.setPosition(add(list, 3).id, { state: 'dormant' });
        list.setOpenFolders([{ id: 'f1', name: 'odd\nname', uri: 'file:///one' }]);

        let parsed = parseBookmarks(serializeBookmarks(list.getData(), options));
        assert.ok(parsed.result === 'ok');
        assert.strictEqual(parsed.skipped, 0);
        let { trackedFiles, ...expected } = list.getData();
        assert.deepStrictEqual(parsed.data, expected);
        assert.deepStrictEqual(new BookmarkList(parsed.data, firstGroup).groups, list.groups);
    });

    test('line text can be left out', () => {
        let list = makeList();
        add(list, 1);
        assert.ok(!serializeBookmarks(list.getData(), { includeLineText: false, savedAt }).includes('lineText'));
    });

    test('the present line text of uncertain bookmarks is not saved', () => {
        let list = makeList();
        list.setPosition(add(list, 1).id, { uncertain: true, presentLineText: 'secret' });
        for (let serialize of [serializeBookmarks, serializeCombined, serializeExport]) {
            assert.ok(!serialize(list.getData(), options).includes('secret'));
        }
    });

    test('tracking data', () => {
        let blob = 'a'.repeat(40);
        let files: Array<TrackedFile> = [{
            ...file, contentId: 'b'.repeat(64),
            versions: [{ id: 1, blob, commit: blob, path: file.path }, { id: 2, blob, commit: undefined, path: 'old.ts' }],
            placements: [
                { bookmark: 'b1', version: 1, line: 4, confirmed: true },
                { bookmark: 'b2', version: 1, line: null, confirmed: false },
                { bookmark: 'b1', version: 2, line: null, afterLine: -1, offset: 2, confirmed: false },
            ],
        }];
        let text = serializeTracking(files);
        assert.deepStrictEqual(parseTracking(text), { result: 'ok', data: files, skipped: 0 });

        let content = JSON.parse(text);
        content.files[0].versions[0].blob = '--output=/tmp/x';
        let parsed = parseTracking(JSON.stringify(content));
        assert.ok(parsed.result === 'ok');
        assert.strictEqual(parsed.skipped, 3);
        assert.deepStrictEqual(parsed.data[0].placements.length, 1);
    });

    test('files that are not ours, damaged or newer', () => {
        for (let text of ['', '{', 'null', '[]', '{}', saved(content => { content.format = 'x'; }),
            saved(content => { delete content.version; }), saved(content => { content.bookmarks = {}; })]) {
            assert.strictEqual(parseBookmarks(text).result, 'invalid', text);
        }
        assert.strictEqual(parseBookmarks(saved(content => { content.version = 2; })).result, 'newer');
    });

    test('invalid entries are left out and counted', () => {
        let badValues: Array<[string, unknown]> = [
            ['path', '../x'], ['path', '//server/share'], ['path', 'C:\\x'], ['path', 'a\ud800.ts'], ['line', -1], ['line', 1.5], ['line', '1'],
            ['column', null], ['group', 'unknown'], ['folder', 'unknown'], ['state', 'lost'], ['label', 5],
            ['label', 'a\nb'], ['label', 'a\ud800'], ['id', '<x>'], ['uncertain', 'yes'],
        ];
        for (let [key, value] of badValues) {
            assert.deepStrictEqual(
                parseChanged(content => { content.bookmarks[0][key] = value; }),
                { bookmarks: 1, groups: 2, skipped: 1 }, `${key}: ${value}`
            );
        }
        assert.deepStrictEqual(
            parseChanged(content => { content.bookmarks[1].id = content.bookmarks[0].id; }),
            { bookmarks: 1, groups: 2, skipped: 1 }
        );
        for (let [key, value] of [['color', '"/><script>'], ['shape', 'x'], ['name', ''], ['name', 'default']]) {
            assert.deepStrictEqual(
                parseChanged(content => { content.groups[1][key] = value; }),
                { bookmarks: 2, groups: 1, skipped: 1 }, `${key}: ${value}`
            );
        }
        // these can be put right
        for (let [key, value] of [['label', '  '], ['lineText', 'a\ud800'], ['lineText', ' x ']]) {
            assert.deepStrictEqual(
                parseChanged(content => { content.bookmarks[0][key] = value; }), { bookmarks: 2, groups: 2, skipped: 0 }, key
            );
        }
        assert.deepStrictEqual(parseChanged(content => { content.bookmarks.push(null, 'x', []); }).skipped, 3);
    });
});
