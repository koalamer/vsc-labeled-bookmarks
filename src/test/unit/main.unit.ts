import * as assert from 'assert';
import { Main } from '../../main';
import { createdDecorations, FakeEditor, makeDocument, makeUri, mock, Range } from './vscode_mock';

type BookmarkSpec = { path?: string, line: number, label?: string, group?: string };

const file = '/w/a.ts';

function makeMain(specs: Array<BookmarkSpec>, groupNames: Array<string> = ['default']): Main {
    let state = new Map<string, any>([
        ['vscLabeledBookmarks.groups', groupNames.map(
            name => ({ name, color: '00dddd', shape: 'bookmark', iconText: '' })
        )],
        ['vscLabeledBookmarks.bookmarks', specs.map(spec => ({
            fsPath: spec.path ?? file,
            lineNumber: spec.line,
            characterNumber: 0,
            label: spec.label,
            lineText: '',
            groupName: spec.group ?? 'default',
        }))],
    ]);

    let context: any = {
        extensionUri: makeUri('/ext'),
        workspaceState: {
            get: (key: string) => state.get(key),
            update: async (key: string, value: any) => { state.set(key, value); },
        },
    };

    return new Main(context, () => { });
}

function settle(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}

function locations(main: Main): Array<string> {
    return main.getBookmarks().map(b => b.fsPath + ':' + b.lineNumber);
}

function lines(main: Main): Array<number> {
    return main.getBookmarks().map(b => b.lineNumber);
}

function change(startLine: number, startCharacter: number, endLine: number, endCharacter: number, text: string): any {
    return { range: new Range(startLine, startCharacter, endLine, endCharacter), text };
}

function edit(main: Main, finalLines: Array<string>, contentChanges: Array<any>, scheme: string = 'file') {
    main.onEditorDocumentChanged({ document: makeDocument(file, finalLines, scheme), contentChanges } as any);
}

function numberedLines(count: number, without: Array<number> = []): Array<string> {
    let result = new Array<string>();
    for (let i = 0; i < count; i++) {
        if (!without.includes(i)) {
            result.push('L' + i);
        }
    }
    return result;
}

suite('Main', () => {
    setup(() => {
        mock.window.visibleTextEditors = [];
        mock.window.activeTextEditor = undefined;
        mock.workspace.directories.clear();
        createdDecorations.length = 0;
    });

    suite('file events', () => {
        test('deleting a file removes all of its bookmarks and no others', async () => {
            let main = makeMain([{ line: 1 }, { line: 2 }, { line: 3 }, { line: 4 }, { path: '/w/b.ts', line: 1 }]);
            await main.onFilesDeleted({ files: [makeUri(file)] });
            assert.deepStrictEqual(locations(main), ['/w/b.ts:1']);
        });

        test('deleting a folder removes the bookmarks in it but not in similarly named ones', async () => {
            let main = makeMain([{ path: '/w/d/a', line: 1 }, { path: '/w/d/e/b', line: 2 }, { path: '/w/d2/a', line: 3 }]);
            await main.onFilesDeleted({ files: [makeUri('/w/d')] });
            assert.deepStrictEqual(locations(main), ['/w/d2/a:3']);
        });

        test('renaming a file moves its bookmarks', async () => {
            let main = makeMain([{ line: 1 }, { line: 2 }]);
            await main.onFilesRenamed({ files: [{ oldUri: makeUri(file), newUri: makeUri('/w/c.ts') }] });
            assert.deepStrictEqual(locations(main), ['/w/c.ts:1', '/w/c.ts:2']);
        });

        test('renaming a folder leaves similarly named folders alone', async () => {
            mock.workspace.directories.add('/w/bar');
            let main = makeMain([{ path: '/w/foo/a', line: 1 }, { path: '/w/foobar/a', line: 2 }]);
            await main.onFilesRenamed({ files: [{ oldUri: makeUri('/w/foo'), newUri: makeUri('/w/bar') }] });
            assert.deepStrictEqual(locations(main), ['/w/bar/a:1', '/w/foobar/a:2']);
        });

        test('navigation order follows the new name after a rename', async () => {
            let main = makeMain([{ path: '/w/a', line: 1 }, { path: '/w/b', line: 1 }]);
            assert.strictEqual(main.nextBookmark('/w/a', 1)?.fsPath, '/w/b');
            await main.onFilesRenamed({ files: [{ oldUri: makeUri('/w/a'), newUri: makeUri('/w/z') }] });
            assert.deepStrictEqual(locations(main), ['/w/b:1', '/w/z:1']);
            assert.strictEqual(main.nextBookmark('/w/b', 1)?.fsPath, '/w/z');
        });
    });

    suite('text changes', () => {
        test('inserting lines above shifts bookmarks down', () => {
            let main = makeMain([{ line: 0 }, { line: 5 }]);
            edit(main, ['L0', 'x', 'y', ...numberedLines(10).slice(1)], [change(1, 0, 1, 0, 'x\ny\n')]);
            assert.deepStrictEqual(lines(main), [0, 7]);
        });

        test('enter at the end of a bookmarked line keeps the bookmark in place', () => {
            let main = makeMain([{ line: 1 }]);
            edit(main, ['L0', 'L1', '', 'L2'], [change(1, 2, 1, 2, '\n')]);
            assert.deepStrictEqual(lines(main), [1]);
        });

        test('enter at the start of a bookmarked line moves the bookmark with the text', () => {
            let main = makeMain([{ line: 1 }]);
            edit(main, ['L0', '', 'L1', 'L2'], [change(1, 0, 1, 0, '\n')]);
            assert.deepStrictEqual(lines(main), [2]);
        });

        test('deleting lines removes their bookmarks and shifts the rest up', () => {
            let main = makeMain([{ line: 1 }, { line: 2 }, { line: 5 }]);
            edit(main, numberedLines(10, [1, 2]), [change(1, 0, 3, 0, '')]);
            assert.deepStrictEqual(lines(main), [3]);
        });

        test('typing in a bookmarked line updates the stored line text', () => {
            let main = makeMain([{ line: 1 }]);
            edit(main, ['L0', '  L1 more', 'L2'], [change(1, 4, 1, 4, ' more')]);
            assert.strictEqual(main.getBookmarks()[0].lineText, 'L1 more');
        });

        test('multi cursor deletion near the end of the file is tracked', () => {
            let main = makeMain([{ line: 9 }]);
            edit(main, numberedLines(10, [1, 2, 3, 8]), [change(8, 0, 9, 0, ''), change(1, 0, 4, 0, '')]);
            assert.deepStrictEqual(lines(main), [5]);
            assert.strictEqual(main.getBookmarks()[0].lineText, 'L9');
        });

        test('multi cursor enter looks at the right line when deciding what to shift', () => {
            // enter pressed at the end of L1 and at the end of L4, where L3 is empty
            let main = makeMain([{ line: 4 }]);
            edit(
                main,
                ['L0', 'L1', '', 'L2', '', 'L4', '', 'L5'],
                [change(4, 2, 4, 2, '\n'), change(1, 2, 1, 2, '\n')]
            );
            assert.deepStrictEqual(lines(main), [5]);
            assert.strictEqual(main.getBookmarks()[0].lineText, 'L4');
        });

        test('changes in the git version of a file do not affect the bookmarks', () => {
            let main = makeMain([{ line: 5 }]);
            edit(main, ['x', 'y', ...numberedLines(10)], [change(0, 0, 0, 0, 'x\ny\n')], 'git');
            assert.deepStrictEqual(lines(main), [5]);
        });
    });

    test('jumping to a bookmark puts its line in the center', async () => {
        let main = makeMain([{ line: 50 }]);
        let editor = new FakeEditor(makeDocument(file, numberedLines(100)));
        mock.window.activeTextEditor = editor;
        main.jumpToBookmark(main.getBookmarks()[0]);
        await settle();
        assert.strictEqual(editor.reveals.length, 1);
        assert.strictEqual(editor.reveals[0].range.start.line, 50);
        assert.strictEqual(editor.reveals[0].revealType, mock.TextEditorRevealType.InCenter);
    });

    suite('decorations', () => {
        let editor: FakeEditor;

        function liveCount(): number {
            return createdDecorations.filter(d => !d.isDisposed).length;
        }

        setup(() => {
            editor = new FakeEditor(makeDocument(file, numberedLines(20)));
            mock.window.visibleTextEditors = [editor];
        });

        test('deleting a labeled bookmark disposes its decoration', async () => {
            let main = makeMain([{ line: 1, label: 'one' }, { line: 2, label: 'two' }]);
            await settle();
            assert.deepStrictEqual(editor.getDecoratedLines(), [1, 2]);
            let before = liveCount();
            main.actionDeleteOneBookmark(main.getBookmarks()[0]);
            assert.strictEqual(liveCount(), before - 1);
            assert.deepStrictEqual(editor.getDecoratedLines(), [2]);
        });

        test('changing the group color repeatedly does not accumulate decorations', async () => {
            let main = makeMain([{ line: 1, label: 'one' }, { line: 2 }]);
            await settle();
            let before = liveCount();
            main.activeGroup.setColor('ff0000');
            await settle();
            main.activeGroup.setColor('00ff00');
            main.activeGroup.setColor('0000ff');
            await settle();
            assert.strictEqual(liveCount(), before);
            assert.deepStrictEqual(editor.getDecoratedLines(), [1, 2]);
        });

        test('switching groups and hiding keeps decorations usable', async () => {
            let main = makeMain([{ line: 1, label: 'one' }, { line: 2, group: 'other' }], ['default', 'other']);
            await settle();
            main.setActiveGroup('other');
            assert.deepStrictEqual(editor.getDecoratedLines(), [1, 2]);
            main.actionToggleHideAll();
            assert.deepStrictEqual(editor.getDecoratedLines(), []);
            main.actionToggleHideAll();
            main.setActiveGroup('default');
            assert.deepStrictEqual(editor.getDecoratedLines(), [1, 2]);
        });

        test('deleting a group disposes its decorations', async () => {
            let main = makeMain([{ line: 1, label: 'one', group: 'other' }, { line: 2 }], ['default', 'other']);
            await settle();
            let before = liveCount();
            main.actionDeleteOneGroup(main.getGroups()[1]);
            assert.strictEqual(liveCount(), before - 3);
            assert.deepStrictEqual(editor.getDecoratedLines(), [2]);
        });
    });
});
