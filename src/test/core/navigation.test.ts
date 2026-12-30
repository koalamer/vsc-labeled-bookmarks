import * as assert from 'assert';
import { expandSelection, findStop, NavigationScope } from '../../core/navigation';
import { add, file, makeList, otherFile } from './helpers';

function setupList() {
    let list = makeList();
    add(list, 2);
    add(list, 2, { label: 'same line', column: 4 });
    add(list, 5, { group: 'g2' });
    add(list, 8);
    list.setPosition(add(list, 10).id, { state: 'dormant' });
    add(list, 1, { ...otherFile, label: 'b1' });
    return list;
}

suite('navigation', () => {
    test('next and previous in every scope, wrapping around', () => {
        let list = setupList();
        let walk = (scope: NavigationScope, direction: 'next' | 'previous') => {
            let place = { ...file, line: 2 };
            let labels = [];
            for (let i = 0; i < 4; i++) {
                let { bookmark } = findStop(list, scope, direction, place);
                assert.ok(bookmark);
                labels.push(bookmark.label);
                place = bookmark;
            }
            return labels.join(' ');
        };
        assert.strictEqual(walk('active group', 'next'), '8 b1 2 8');
        assert.strictEqual(walk('active group', 'previous'), 'b1 8 2 b1');
        assert.strictEqual(walk('active group in file', 'next'), '8 2 8 2');
        assert.strictEqual(walk('active group in file', 'previous'), '8 2 8 2');
        assert.strictEqual(walk('all groups in file', 'next'), '5 8 2 5');
        assert.strictEqual(walk('all groups in file', 'previous'), '8 5 2 8');
    });

    test('from a file without bookmarks, and without a file', () => {
        let list = setupList();
        let from = { folder: 'f1', path: 'src/aa.ts', line: 3 };
        assert.strictEqual(findStop(list, 'active group', 'next', from).bookmark?.label, 'b1');
        assert.strictEqual(findStop(list, 'active group', 'previous', from).bookmark?.label, '8');
        assert.strictEqual(findStop(list, 'active group', 'next', undefined).bookmark?.label, '2');
        assert.strictEqual(findStop(list, 'active group', 'previous', undefined).bookmark?.label, 'b1');
    });

    test('nothing to go to', () => {
        let list = makeList();
        assert.deepStrictEqual(
            findStop(list, 'active group', 'next', undefined), { bookmark: undefined, hasDormant: false }
        );
        list.setPosition(add(list, 1).id, { state: 'dormant' });
        assert.deepStrictEqual(
            findStop(list, 'active group in file', 'next', { ...file, line: 0 }), { bookmark: undefined, hasDormant: true }
        );
    });

    test('expanding the selection', () => {
        let list = setupList();
        let length = () => 6;
        let selection = { startLine: 3, startColumn: 2, endLine: 3, endColumn: 2 };
        let down = expandSelection(list, file, selection, 'next', length);
        assert.deepStrictEqual(down, { ...selection, endLine: 8, endColumn: 0 });
        let further = expandSelection(list, file, down, 'next', length);
        assert.deepStrictEqual(further, { ...selection, endLine: 8, endColumn: 6 });
        assert.strictEqual(expandSelection(list, file, further, 'next', length), undefined);

        let up = expandSelection(list, file, selection, 'previous', length);
        assert.deepStrictEqual(up, { ...selection, startLine: 2, startColumn: 6 });
        let complete = expandSelection(list, file, up, 'previous', length);
        assert.deepStrictEqual(complete, { ...selection, startLine: 2, startColumn: 0 });
        assert.strictEqual(expandSelection(list, file, complete, 'previous', length), undefined);
    });
});
