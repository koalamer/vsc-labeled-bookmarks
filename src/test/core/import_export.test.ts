import * as assert from 'assert';
import { BookmarkList, ListData } from '../../core/bookmark_list';
import { maxImportFolders, maxImportSize, parseBookmarks, parseImport, serializeExport } from '../../core/data_format';
import {
    FolderMapping, isClearMapping, mapPath, mappingsToFolder, mappingToSubfolder, rateMappings, sampleFiles, sortMappings
} from '../../core/folder_mapping';
import {
    ExistingGroups, exportFileName, ImportChoices, makeDormant, planImport, previewImport, runImport, selectBookmarks
} from '../../core/import_export';
import { fileKey, FileRef, maxBookmarks, maxGroups, maxLabelLength, normalizeLineText } from '../../core/model';
import { add, firstGroup, icon, makeList, state } from './helpers';

const options = { includeLineText: true, savedAt: new Date('2026-12-30T16:00:00Z') };
const blob = 'a'.repeat(40);

function exportOf(list: BookmarkList): ListData {
    let parsed = parseImport(serializeExport(list.getData(), options));
    assert.ok(parsed.result === 'ok', JSON.stringify(parsed));
    return parsed.data;
}

function whole(folder: string): FolderMapping {
    return { from: '', to: { folder, path: '' } };
}

function choices(exported: ListData, values: Partial<ImportChoices> = {}): ImportChoices {
    return {
        groups: new Set(exported.groups.map(({ id }) => id)),
        mappings: new Map([['f1', whole('f1')], ['f2', whole('f2')]]),
        existingGroups: 'merge',
        ...values,
    };
}

function run(list: BookmarkList, exported: ListData, values: Partial<ImportChoices> = {}) {
    let plan = planImport(exported, choices(exported, values), list);
    let before = JSON.stringify(list.getData());
    let preview = previewImport(list, plan, () => false);
    assert.strictEqual(JSON.stringify(list.getData()), before, 'the preview changes nothing');
    let result = runImport(list, plan, () => false);
    assert.deepStrictEqual(result, preview);
    return result;
}

const nothing = { added: 0, dormant: 0, alreadyPresent: 0, leftOut: 0, deleted: 0, newGroups: 0 };

suite('import and export', () => {
    // two bookmarks with history in f1, one in another group in f2
    function source(): BookmarkList {
        let list = makeList();
        let first = add(list, 1);
        let second = add(list, 2);
        add(list, 3, { group: 'g2', folder: 'f2' });
        list.setTrackedFile({
            folder: 'f1', path: 'src/a.ts', contentId: blob,
            versions: [{ id: 1, blob, commit: blob, path: 'src/a.ts' }, { id: 2, blob: 'b'.repeat(40), commit: blob, path: 'old.ts' }],
            placements: [
                { bookmark: first.id, version: 1, line: 1, confirmed: true },
                { bookmark: second.id, version: 2, line: 7, confirmed: false },
            ],
        });
        return list;
    }

    suite('file', () => {
        test('has the history, but no locations', () => {
            let list = source();
            let text = serializeExport(list.getData(), options);
            assert.ok(!text.includes('file:///') && !text.includes('contentId'));
            let { bookmarks, trackedFiles } = exportOf(list);
            assert.deepStrictEqual(bookmarks, list.getData().bookmarks);
            assert.deepStrictEqual(trackedFiles, [{ ...list.trackedFiles[0], contentId: undefined }]);
        });

        test('the first invalid entry is enough to reject it, and is named without its content', () => {
            let valid = JSON.parse(serializeExport(source().getData(), options));
            let changes: Array<[reason: string, change: (content: any) => void]> = [
                ['bookmark 1 has an invalid path', ({ bookmarks }) => { bookmarks[0].path = '../x'; }],
                ['bookmark 2 has an invalid path', ({ bookmarks }) => { bookmarks[1].path = '\\\\server\\x'; }],
                ['bookmark 2 has an invalid path', ({ bookmarks }) => { bookmarks[1].path = 'a\ud800'; bookmarks[2].line = -1; }],
                ['bookmark 1 has an unknown group', ({ bookmarks }) => { bookmarks[0].group = 'unknown'; }],
                ['bookmark 1 has an unknown folder', ({ bookmarks }) => { bookmarks[0].folder = 'unknown'; }],
                ['bookmark 3 repeats an earlier one', ({ bookmarks }) => { bookmarks[2].id = bookmarks[0].id; }],
                ['bookmark 3 has an invalid label', ({ bookmarks }) => { bookmarks[2].label = '  '; }],
                ['bookmark 3 has an invalid label', ({ bookmarks }) => { bookmarks[2].label = 'a\udc00b'; }],
                ['bookmark 3 has an invalid line text', ({ bookmarks }) => { bookmarks[2].lineText = 'a\ud800'; }],
                ['bookmark 3 has an invalid line text', ({ bookmarks }) => { bookmarks[2].lineText = 'x'.repeat(201); }],
                ['bookmark 4 is not a valid entry', ({ bookmarks }) => { bookmarks.push([]); }],
                ['group 1 has an invalid color', ({ groups }) => { groups[0].color = '"/><script>'; }],
                ['group 2 has an invalid name', ({ groups }) => { groups[1].name = 'a\ud800'; }],
                ['group 2 has an invalid unicode marker', ({ groups }) => {
                    Object.assign(groups[1], { shape: 'unicode', unicodeMarker: '\ud83d' });
                }],
                ['folder 3 is not a valid entry', ({ folders }) => { folders.push(null); }],
                ['folder 1 has an invalid name', ({ folders }) => { folders[0].name = 'a\ud800'; }],
                ['in tracked file 1, version 2 has an invalid blob', ({ files }) => { files[0].versions[1].blob = '--output=x'; }],
                ['in tracked file 1, version 2 has an invalid id', ({ files }) => { files[0].versions[1].id = 0x7fffffff; }],
                ['in tracked file 1, version 2 has an invalid path', ({ files }) => { files[0].versions[1].path = 'a\ud800'; }],
                ['in tracked file 1, placement 1 has an invalid line', ({ files }) => { files[0].placements[0].line = -1; }],
                ['in tracked file 1, placement 2 has an invalid line', ({ files }) => { files[0].placements[1].offset = 1; }],
                ['in tracked file 1, placement 1 has an unknown version', ({ files }) => { files[0].placements[0].version = 9; }],
                ['tracked file 1 has a placement of an unknown bookmark', ({ files }) => { files[0].placements[0].bookmark = 'x'; }],
                ['the list of files is invalid', content => { content.files = {}; }],
                ['the list of groups is missing', content => { delete content.groups; }],
            ];
            for (let [reason, change] of changes) {
                let content = structuredClone(valid);
                change(content);
                assert.deepStrictEqual(parseImport(JSON.stringify(content)), { result: 'invalid', reason }, String(change));
            }
            assert.strictEqual(parseImport(JSON.stringify({ ...valid, version: 2 })).result, 'newer');
        });

        // Characters of two halves are cut at every length limit.
        test('every export can be imported again, whatever is in it', () => {
            let cut = 'x' + '\u{1f680}'.repeat(maxLabelLength);
            let broken = 'a\ud800b\udc00';
            let list = makeList();
            list.setOpenFolders([
                { id: 'f1', name: cut, uri: 'file:///one' }, { id: 'f2', name: broken + '\n' + ' '.repeat(200) + 'x', uri: 'file:///two' },
                { id: 'f3', name: ' ', uri: 'file:///three' },
            ]);
            list.addGroup('marker', { shape: 'unicode', color: '#F00', unicodeMarker: cut });
            list.addGroup('broken marker', { shape: 'unicode', color: '#F00', unicodeMarker: broken });
            list.addGroup('no marker', { shape: 'unicode', color: '#F00', unicodeMarker: '\ud800' });
            let taken = list.addGroup('\u{1f680}'.repeat(20), icon);
            for (let [i, text] of [cut, broken, '', ' ', '\n', 'x '.repeat(maxLabelLength), undefined].entries()) {
                add(list, i, { label: text, lineText: text === undefined ? undefined : normalizeLineText(text), group: taken.id });
            }
            list.setPosition(add(list, 20, { folder: 'f3' }).id, { uncertain: true, presentLineText: 'x' });
            list.setPosition(add(list, 21).id, { state: 'dormant' });

            let { bookmarks, groups, folders } = exportOf(list);
            assert.deepStrictEqual(bookmarks.map(({ lineText, label }) => [lineText, label]),
                list.getData().bookmarks.map(({ lineText, label }) => [lineText, label]));
            assert.deepStrictEqual(groups, list.groups);
            assert.deepStrictEqual(folders.map(({ name }) => name.length), [99, 3, 6]);

            // the groups get new names, which are cut too
            let target = makeList();
            target.addGroup(taken.name, icon);
            run(target, exportOf(list), { existingGroups: 'rename' });
            assert.strictEqual(exportOf(target).groups.length, target.groups.length);
        });

        test('limits', () => {
            let valid = JSON.parse(serializeExport(source().getData(), options));
            let bookmarks = (count: number) => JSON.stringify({
                ...valid, files: [], bookmarks: Array.from({ length: count }, (_, i) => ({ ...valid.bookmarks[0], id: 'b' + i }))
            });
            assert.strictEqual(parseImport(bookmarks(maxBookmarks)).result, 'ok');
            assert.deepStrictEqual(
                parseImport(bookmarks(maxBookmarks + 1)), { result: 'invalid', reason: 'it has more than 5000 bookmarks' }
            );
            assert.strictEqual(parseImport(JSON.stringify(valid) + ' '.repeat(maxImportSize)).result, 'invalid');

            let versions = Array.from({ length: 1500 }, (_, id) => ({ ...valid.files[0].versions[0], id }));
            let placements = [0, 1499].map(version => ({ ...valid.files[0].placements[0], version }));
            let parsed = parseImport(JSON.stringify({ ...valid, files: [{ ...valid.files[0], versions, placements }] }));
            assert.ok(parsed.result === 'ok');
            assert.strictEqual(parsed.data.trackedFiles?.[0].versions.length, 1000);
            assert.deepStrictEqual(parsed.data.trackedFiles[0].placements.map(({ version }) => version), [1499]);
        });

        test('limits of groups and folders', () => {
            let make = (groups: number, folders: number) => parseImport(JSON.stringify({
                format: 'labeled-bookmarks', version: 1, bookmarks: [],
                groups: Array.from({ length: groups }, (_, i) => ({ id: 'g' + i, name: 'g' + i, ...icon })),
                folders: Array.from({ length: folders }, (_, i) => ({ id: 'f' + i, name: 'f' })),
            }));
            assert.strictEqual(make(maxGroups, maxImportFolders).result, 'ok');
            assert.deepStrictEqual(make(maxGroups + 1, 1), { result: 'invalid', reason: 'it has more than 500 groups' });
            assert.deepStrictEqual(make(1, maxImportFolders + 1), { result: 'invalid', reason: 'it has more than 1000 folders' });
        });

        test('a file with bookmarks can be read without the history', () => {
            assert.strictEqual(parseBookmarks(JSON.stringify({
                ...JSON.parse(serializeExport(source().getData(), options)), folders: source().getData().folders
            })).result, 'ok');
        });

        test('only the chosen groups and folders', () => {
            let data = source().getData();
            let selected = selectBookmarks(data, new Set(['g1', 'g2']), new Set(['f2']));
            assert.deepStrictEqual(selected.bookmarks.map(({ label }) => label), ['3']);
            assert.deepStrictEqual([selected.folders.length, selected.trackedFiles?.length], [1, 0]);
            assert.strictEqual(selectBookmarks(data, new Set(['g1']), new Set(['f1', 'f2'])).bookmarks.length, 2);
        });

        test('name', () => {
            let date = new Date(2026, 0, 5);
            let folder = (name: string) => ({ id: 'f1', name, uri: '' });
            assert.strictEqual(exportFileName([folder('my-project')], 'x', date), 'my-project-bookmarks-2026-01-05.json');
            assert.strictEqual(exportFileName([folder('../a:b')], 'x', date), 'a-b-bookmarks-2026-01-05.json');
            assert.strictEqual(exportFileName([folder('a'), folder('b')], 'both (Workspace)', date), 'both-bookmarks-2026-01-05.json');
            assert.strictEqual(exportFileName([], undefined, date), 'bookmarks-2026-01-05.json');
            assert.strictEqual(
                exportFileName([folder('x' + '\u{1f680}'.repeat(60))], 'x', date), `x${'\u{1f680}'.repeat(49)}-bookmarks-2026-01-05.json`
            );
        });
    });

    suite('groups that exist already', () => {
        function target(): BookmarkList {
            let list = makeList();
            add(list, 1);
            add(list, 9);
            list.setGroupIcon('g1', { color: 'ff0000ff' });
            return list;
        }

        function importWith(existingGroups: ExistingGroups) {
            let list = target();
            let changes = 0;
            list.onDidChange(({ cause }) => {
                changes++;
                assert.strictEqual(cause, 'import');
            });
            let result = run(list, exportOf(source()), { existingGroups });
            assert.ok(changes <= 1);
            assert.strictEqual(list.activeGroup.id, 'g1');
            return { result, list, color: list.getGroup('g1')?.color, names: list.groups.map(({ name }) => name) };
        }

        test('merge', () => {
            let { result, list, color } = importWith('merge');
            assert.deepStrictEqual(result, { ...nothing, added: 2, alreadyPresent: 1 });
            assert.strictEqual(state(list), '1:1 2:2 9:9');
            assert.strictEqual(color, 'ff0000ff');
        });

        test('skip', () => {
            assert.deepStrictEqual(importWith('skip').result, { ...nothing, leftOut: 3 });
        });

        test('replace', () => {
            let { result, list, color } = importWith('replace');
            assert.deepStrictEqual(result, { ...nothing, added: 3, deleted: 2 });
            assert.strictEqual(state(list), '1:1 2:2');
            assert.strictEqual(color, icon.color);
        });

        test('replace: the imported bookmarks don\'t get the history of the deleted ones', () => {
            let list = source();
            let exported = exportOf(list);
            let before = list.trackedFiles[0];
            let moved = 'c'.repeat(40);
            list.setTrackedFile({
                ...before, versions: [...before.versions, { id: 3, blob: moved, commit: moved, path: before.path }],
                placements: [{ ...before.placements[0], version: 3, line: 12 }, before.placements[1]],
            });
            let forgotten = new Set<string>();
            list.onDidChange(change => change.forgotten.forEach(key => forgotten.add(key)));
            run(list, exported, { existingGroups: 'replace' });
            let [{ versions, placements, contentId }] = list.trackedFiles;
            assert.deepStrictEqual(placements.map(({ version, line }) => [versions.find(({ id }) => id === version)?.blob, line]), [
                [blob, 1], ['b'.repeat(40), 7]
            ]);
            assert.strictEqual(contentId, undefined);
            assert.ok(forgotten.has(fileKey(before)));
        });

        test('rename', () => {
            let { result, names } = importWith('rename');
            assert.deepStrictEqual(result, { ...nothing, added: 3, newGroups: 2 });
            assert.deepStrictEqual(names, ['default', 'other', 'default (2)', 'other (2)']);
            let exported = exportOf(source());
            let { renamedGroups } = planImport(exported, choices(exported, { existingGroups: 'rename' }), target());
            assert.deepStrictEqual(renamedGroups, [
                { from: 'default', to: 'default (2)' }, { from: 'other', to: 'other (2)' }
            ]);
        });
    });

    suite('folders', () => {
        test('an empty workspace gets everything, with the history', () => {
            let list = new BookmarkList({ folders: makeList().getData().folders, groups: [], bookmarks: [] }, firstGroup);
            assert.deepStrictEqual(run(list, exportOf(source())), { ...nothing, added: 3, newGroups: 1 });
            assert.strictEqual(list.trackedFiles[0].placements.length, 2);
            assert.strictEqual(list.trackedFiles[0].contentId, undefined);
        });

        test('into a subfolder', () => {
            let list = makeList();
            run(list, exportOf(source()), { mappings: new Map([['f1', { from: '', to: { folder: 'f2', path: 'sub/one' } }]]) });
            assert.strictEqual(state(list, { folder: 'f2', path: 'sub/one/src/a.ts' }), '1:1 2:2');
            assert.deepStrictEqual(list.trackedFiles[0].versions.map(({ path }) => path), ['sub/one/src/a.ts', 'sub/one/old.ts']);
        });

        test('from a subfolder: the rest is left out, also from the history', () => {
            let original = source();
            add(original, 5, { path: 'srcs/b.ts' });
            let list = makeList();
            let result = run(list, exportOf(original), { mappings: new Map([['f1', { from: 'src', to: { folder: 'f1', path: '' } }]]) });
            assert.deepStrictEqual(result, { ...nothing, added: 2, leftOut: 2 });
            assert.strictEqual(state(list, { folder: 'f1', path: 'a.ts' }), '1:1 2:2');
            assert.deepStrictEqual(list.trackedFiles[0].versions.map(({ path }) => path), ['a.ts']);
        });

        test('two folders into the same one', () => {
            let original = makeList();
            add(original, 1);
            add(original, 1);
            add(original, 1, { folder: 'f2' });
            add(original, 2, { folder: 'f2' });
            let list = makeList();
            let result = run(list, exportOf(original), { mappings: new Map([['f1', whole('f1')], ['f2', whole('f1')]]) });
            assert.deepStrictEqual(result, { ...nothing, added: 3, alreadyPresent: 1 });
        });

        test('bookmarks of files that are not there are dormant', () => {
            let list = makeList();
            let exported = exportOf(source());
            let plan = makeDormant(planImport(exported, choices(exported), list), ({ folder }) => folder === 'f1');
            assert.deepStrictEqual(previewImport(list, plan, () => false), { ...nothing, added: 3, dormant: 2 });
        });
    });

    suite('folder mapping', () => {
        let folders = [{ id: 'f1', name: 'one', uri: '' }, { id: 'f2', name: 'two', uri: '' }];
        let paths = ['src/a.ts', 'src/lib/b.ts', 'c.ts'];

        async function best(name: string, files: Array<string>, extra: Array<FolderMapping> = []) {
            let exists = async ({ folder, path }: FileRef) => files.includes(folder + ':' + path);
            let mappings = [...folders.flatMap(({ id }) => mappingsToFolder(paths, id)), ...extra];
            let [first] = sortMappings(await rateMappings(mappings, paths, exists), name, folders);
            let { from, to } = first.mapping;
            return `${from}>${to.folder}:${to.path} ${first.found}` + (isClearMapping(first, paths.length, name, folders) ? ' clear' : '');
        }

        test('the one with the most files, then the one with the same name', async () => {
            assert.strictEqual(await best('two', ['f2:src/a.ts', 'f2:c.ts']), '>f2: 2 clear');
            assert.strictEqual(await best('two', ['f2:c.ts']), '>f2: 1');
            assert.strictEqual(await best('two', ['f1:src/a.ts', 'f1:c.ts', 'f2:c.ts']), '>f1: 2');
            assert.strictEqual(await best('two', ['f1:c.ts', 'f2:c.ts']), '>f2: 1');
            assert.strictEqual(await best('two', []), '>f2: 0');
            assert.strictEqual(await best('two', ['f1:a.ts', 'f1:lib/b.ts']), 'src>f1: 2');
        });

        test('a subfolder of an open folder', async () => {
            let mapping = mappingToSubfolder('c.ts', { folder: 'f1', path: 'x/two/c.ts' }) ?? assert.fail();
            assert.strictEqual(await best('two', ['f1:x/two/c.ts', 'f1:x/two/src/a.ts', 'f2:c.ts'], [mapping]), '>f1:x/two 2');
            assert.strictEqual(mappingToSubfolder('c.ts', { folder: 'f1', path: 'abc.ts' }), undefined);
            assert.strictEqual(mappingToSubfolder('c.ts', { folder: 'f1', path: 'c.ts' }), undefined);
        });

        test('paths never leave the folder', () => {
            assert.strictEqual(mapPath({ from: 'src', to: { folder: 'f1', path: '' } }, 'src'), undefined);
            assert.strictEqual(mapPath({ from: 'src', to: { folder: 'f1', path: '' } }, 'src2/a.ts'), undefined);
        });

        test('samples are spread over all files', () => {
            let many = Array.from({ length: 1000 }, (_, i) => String(i).padStart(4, '0'));
            assert.deepStrictEqual(sampleFiles([...many, ...many], 4), ['0000', '0250', '0500', '0750']);
        });
    });
});
