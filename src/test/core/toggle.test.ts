import * as assert from 'assert';
import { distinctNames } from '../../core/locations';
import { findNearest } from '../../core/navigation';
import { findAgain, linesForLabel, parseLabelInput, planToggle, suggestLabel } from '../../core/toggle';
import { add, file, makeList } from './helpers';

suite('Toggling', () => {
    function plan(lines: Array<number>, setup: (list: ReturnType<typeof makeList>) => void) {
        let list = makeList();
        setup(list);
        let result = planToggle(list, file, lines, 'g1');
        return result.action === 'add'
            ? [result.action, ...result.lines]
            : [result.action, ...result.bookmarks.map(bookmark => bookmark.line)];
    }

    test('adds to the free lines only, each line once', () => {
        assert.deepStrictEqual(plan([5, 3, 5, 1], list => { add(list, 3); }), ['add', 1, 5]);
    });

    test('removes if every line has a bookmark', () => {
        assert.deepStrictEqual(plan([3, 1, 1], list => { add(list, 3); add(list, 1); }), ['remove', 1, 3]);
    });

    test('asks if a line has several', () => {
        let setup = (list: ReturnType<typeof makeList>) => { add(list, 3); add(list, 3); add(list, 1); };
        assert.deepStrictEqual(plan([1, 3], setup), ['choose', 1, 3, 3]);
        assert.deepStrictEqual(plan([1, 2, 3], setup), ['add', 2]);
    });

    test('other groups and dormant bookmarks don\'t count', () => {
        assert.deepStrictEqual(plan([1, 2], list => {
            add(list, 1, { group: 'g2' });
            list.setPosition(add(list, 2).id, { state: 'dormant' });
        }), ['add', 1, 2]);
    });
});

suite('Adding with a label', () => {
    test('adds to the free lines, or beside the bookmarks if there are none', () => {
        let list = makeList();
        add(list, 1, { label: 'x' });
        add(list, 2, { label: undefined });
        let lines = (label: string, ...on: Array<number>) => linesForLabel(list, file, on, 'g1', label);
        assert.deepStrictEqual(lines('new', 3, 2, 1), [3]);
        assert.deepStrictEqual(lines('new', 2, 1, 1), [1, 2]);
        assert.deepStrictEqual(lines(' x ', 2, 1), [2]);
        assert.deepStrictEqual(lines('x', 1), []);
    });
});

suite('Finding a line again', () => {
    test('by its text, if there is only one with it', () => {
        let find = (line: number, text: string, ...lines: Array<string>) => {
            let found = findAgain({ line, text }, { lineCount: lines.length, lineAt: i => lines[i] });
            return found.line + (found.uncertain ? '?' : '');
        };
        assert.strictEqual(find(1, 'x', 'x', '  x', 'x'), '1');
        assert.strictEqual(find(1, 'x', 'a', 'b', ' x'), '2');
        assert.strictEqual(find(1, 'x', 'x', 'b', 'x'), '1?');
        assert.strictEqual(find(1, 'x', 'a', 'b'), '1?');
        assert.strictEqual(find(4, 'x', 'a', 'b'), '1?');
        assert.strictEqual(find(4, 'x', ''), '0?');
    });
});

suite('Label input', () => {
    test('label and group', () => {
        assert.deepStrictEqual(parseLabelInput(' a b '), { label: 'a b', group: '' });
        assert.deepStrictEqual(parseLabelInput('a @@ g '), { label: 'a', group: 'g' });
        assert.deepStrictEqual(parseLabelInput('@@g'), { label: '', group: 'g' });
        assert.deepStrictEqual(parseLabelInput('me@home'), { label: 'me@home', group: '' });
    });

    test('a suggested label gives the selected text', () => {
        let suggested = suggestLabel('  @@x \t @@@  y\nsecond line');
        assert.deepStrictEqual(parseLabelInput(suggested), { label: '@@x @@@ y', group: '' });
    });

    test('a group can be added to a suggested label that ends in "@"', () => {
        assert.deepStrictEqual(parseLabelInput(suggestLabel('x@') + '@@g'), { label: 'x@', group: 'g' });
        assert.deepStrictEqual(parseLabelInput(suggestLabel('x@@') + '@@g'), { label: 'x@@', group: 'g' });
    });
});

suite('Names and nearest bookmark', () => {
    test('folders with the same name', () => {
        let names = (...uris: Array<string>) => distinctNames(
            uris.map(uri => ({ name: decodeURIComponent(uri.substring(uri.lastIndexOf('/') + 1)), uri }))
        );
        assert.deepStrictEqual(names('file:///w/client/src', 'file:///w/server/src', 'file:///w/docs'),
            ['src (client)', 'src (server)', 'docs']);
        assert.deepStrictEqual(names('file:///a/x%20y/src', 'file:///b/x%20y/src'), ['src (a/x y)', 'src (b/x y)']);
        assert.deepStrictEqual(names('file:///src', 'file:///a/src'), ['src', 'src (a)']);
    });

    test('the nearest bookmark of the active group', () => {
        let list = makeList();
        add(list, 2);
        add(list, 9);
        add(list, 5, { group: 'g2' });
        assert.strictEqual(findNearest(list, { ...file, line: 5 })?.line, 2);
        assert.strictEqual(findNearest(list, { ...file, line: 6 })?.line, 9);
        assert.strictEqual(findNearest(list, { folder: 'f1', path: 'x', line: 6 }), undefined);
    });
});
