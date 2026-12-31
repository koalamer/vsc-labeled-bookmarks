import * as assert from 'assert';
import { parseBookmarks, serializeBookmarks } from '../../core/data_format';
import { convertOldData } from '../../core/old_data';
import { firstGroup } from './helpers';

const folders = [{ id: 'f1', name: 'one', uri: 'file:///one' }];

function convert(bookmarks: unknown, groups: unknown, activeGroup?: unknown) {
    let locate = (fsPath: string) => fsPath.startsWith('/one/') ? { folder: 'f1', path: fsPath.substring(5) } : undefined;
    let converted = convertOldData({ bookmarks, groups, activeGroup }, folders, locate, firstGroup);

    // whatever it is made from, it has to be loaded again without losing anything
    let saved = serializeBookmarks(converted.data, { includeLineText: true, savedAt: new Date() });
    let parsed = parseBookmarks(saved);
    assert.ok(parsed.result === 'ok');
    assert.strictEqual(parsed.skipped, 0);
    assert.deepStrictEqual(parsed.data, converted.data);
    return converted;
}

function oldBookmark(values: object = {}) {
    return {
        fsPath: '/one/a.ts', lineNumber: 4, characterNumber: 2, label: 'x', lineText: 'text',
        isLineNumberChanged: false, groupName: 'work', ...values
    };
}

suite('data of version 1.x', () => {
    test('bookmarks, groups and the active group', () => {
        let { data, activeGroup, leftOut } = convert(
            [oldBookmark(), oldBookmark({ fsPath: '/two/a.ts' }), oldBookmark({ label: undefined, groupName: 'bugs' })],
            [
                { name: 'work', color: 'ff0000ff', shape: 'star', iconText: 'w' },
                { name: 'bugs', color: '00ff00ff', shape: 'unicode', iconText: '🐞' },
            ],
            'bugs'
        );
        assert.deepStrictEqual(data.groups.map(({ id, ...group }) => group), [
            { name: 'work', color: 'ff0000ff', shape: 'star', unicodeMarker: '' },
            { name: 'bugs', color: '00ff00ff', shape: 'unicode', unicodeMarker: '🐞' },
        ]);
        let [{ id, ...first }, second] = data.bookmarks;
        assert.deepStrictEqual(first, {
            group: data.groups[0].id, folder: 'f1', path: 'a.ts', line: 4, column: 2, label: 'x', lineText: 'text',
            state: 'placed', uncertain: false,
        });
        assert.strictEqual(second.group, data.groups[1].id);
        assert.strictEqual(activeGroup, data.groups[1].id);
        assert.strictEqual(leftOut, 1);
    });

    test('unknown groups are created, odd names are kept apart', () => {
        let { data } = convert(
            [oldBookmark({ groupName: 'lost' })],
            [{ name: 'a\nb' }, { name: 'a b', shape: 'x', color: 'red' }, { name: 'n'.repeat(50) }, { name: '' }]
        );
        assert.deepStrictEqual(
            data.groups.map(group => group.name), ['a b', 'a b (2)', 'n'.repeat(40), 'default', 'lost']
        );
    });

    test('invalid values', () => {
        for (let value of [undefined, null, 'x', {}, 5]) {
            assert.strictEqual(convert(value, value, value).data.bookmarks.length, 0);
        }
        let { data, leftOut } = convert(
            [null, 'x', oldBookmark({ lineNumber: -1 }), oldBookmark({ fsPath: 1 }), oldBookmark({ characterNumber: 'x', label: 5 })],
            []
        );
        assert.strictEqual(leftOut, 4);
        assert.strictEqual(data.bookmarks[0].column, 0);
    });
});
