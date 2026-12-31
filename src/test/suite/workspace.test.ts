import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { OpenedWorkspace, openWorkspace, restoreOwnCopies, takeCarryOver } from '../../open_workspace';
import { CarryOver } from '../../storage/carry_over';
import { ignoreCase } from '../../workspace_folders';
import { removeFolder } from './remove';

const icon = { shape: 'bookmark', color: '00ddddff', unicodeMarker: '' } as const;

// Runs in the workspace that runTest.ts makes, with storage of its own.
suite('Opening a workspace', function () {
	this.timeout(20000);

	let directory: string;
	let values: Map<string, unknown>;
	let opened: Array<OpenedWorkspace>;
	let saved: Array<boolean>;
	let outer: vscode.WorkspaceFolder;
	let file: vscode.Uri;

	setup(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-storage-'));
		values = new Map();
		opened = [];
		saved = [];
		outer = (vscode.workspace.workspaceFolders ?? []).find(({ name }) => name === 'outer é') ?? assert.fail();
		file = vscode.Uri.joinPath(outer.uri, 'inner', 'a #1%.txt');
	});

	teardown(async () => {
		for (let { storage, folders } of opened) {
			folders.dispose();
			await storage.close();
		}
		await removeFolder(directory);
	});

	async function open(): Promise<OpenedWorkspace> {
		let result = await openWorkspace({
			storageUri: vscode.Uri.file(path.join(directory, 'own')),
			globalStorageUri: vscode.Uri.file(path.join(directory, 'global')),
			workspaceState: {
				get: key => values.get(key),
				update: async (key, value) => { values.set(key, value); },
			},
		}, {
			defaultGroup: { name: 'default', ...icon }, storeLineText: true,
			onError: error => { throw error; }, onSaved: isSaved => { saved.push(isSaved); }
		});
		if (result.result !== 'ok') {
			throw result.result === 'failed' ? result.error : new Error(result.result);
		}
		opened.push(result);
		return result;
	}

	test('the outermost folder owns a file, and its location is found again', async () => {
		let { list, folders } = await open();
		assert.deepStrictEqual(list.folders.map(({ name }) => name), ['other', 'outer é']);
		let document = await vscode.workspace.openTextDocument(file);
		let ref = folders.locate(document.uri) ?? assert.fail();
		assert.strictEqual(ref.path, 'inner/a #1%.txt');
		assert.strictEqual(folders.getUri(ref)?.toString(), document.uri.toString());
		assert.strictEqual(folders.locate(vscode.Uri.file(os.tmpdir())), undefined);
		assert.strictEqual(folders.locate(outer.uri), undefined);
		assert.strictEqual(folders.getUri({ ...ref, path: '../x' }), undefined);
		assert.ok(!fs.existsSync(path.join(directory, 'own')), 'nothing to save yet');
	});

	test('bookmarks are there after opening the workspace again', async () => {
		let first = await open();
		let ref = first.folders.locate(file) ?? assert.fail();
		let group = first.list.addGroup('second', icon);
		first.list.setActiveGroup(group.id);
		first.list.addBookmark({ ...ref, group: group.id, line: 1, column: 0, label: undefined, lineText: 'two' });
		await first.storage.close();

		let second = await open();
		assert.deepStrictEqual(second.list.getData(), first.list.getData());
		assert.strictEqual(second.list.activeGroup.name, 'second');
		assert.strictEqual(second.migration, undefined);
	});

	test('migration from 1.x, once', async () => {
		let bookmark = (fsPath: string) => ({
			fsPath, lineNumber: 1, characterNumber: 0, label: 'x', lineText: 'two', groupName: 'old'
		});
		let old = [bookmark(file.fsPath), bookmark(file.fsPath + '.gone'), bookmark(path.join(os.tmpdir(), 'x.txt'))];
		values.set('vscLabeledBookmarks.bookmarks', old);
		values.set('vscLabeledBookmarks.groups', [{ name: 'default' }, { name: 'old', color: 'ff0000ff', shape: 'star' }]);
		values.set('vscLabeledBookmarks.activeGroup', 'old');
		values.set('vscLabeledBookmarks.hideAll', true);

		let first = await open();
		assert.deepStrictEqual(first.migration, { migrated: 2, leftOut: 1 });
		assert.deepStrictEqual(
			first.list.bookmarks.map(({ path, state }) => [path, state]),
			[['inner/a #1%.txt', 'placed'], ['inner/a #1%.txt.gone', 'dormant']]
		);
		assert.strictEqual(first.list.activeGroup.name, 'old');
		assert.strictEqual(first.storage.loadView().hideAll, true);
		assert.strictEqual(values.get('vscLabeledBookmarks.bookmarks'), old);
		await first.storage.close();

		let second = await open();
		assert.strictEqual(second.migration, undefined);
		assert.strictEqual(second.list.bookmarks.length, 2);
	});

	test('damaged files without a copy are not taken for the first start', async () => {
		values.set('vscLabeledBookmarks.bookmarks', [{
			fsPath: file.fsPath, lineNumber: 1, characterNumber: 0, label: 'x', lineText: 'two', groupName: 'old'
		}]);
		fs.mkdirSync(path.join(directory, 'own'));
		fs.writeFileSync(path.join(directory, 'own', 'bookmarks.json'), 'x');

		let first = await open();
		assert.strictEqual(first.damaged, 'lost');
		await first.storage.close();
		assert.deepStrictEqual(saved, [true]);

		let second = await open();
		assert.deepStrictEqual([second.damaged, second.migration], ['no', undefined]);
		assert.strictEqual(second.list.bookmarks.length, 0);
	});

	test('restoring what the folder had before its storage was lost', async () => {
		let first = await open();
		let ref = first.folders.locate(file) ?? assert.fail();
		let add = ({ list }: OpenedWorkspace, line: number) => list.addBookmark({
			...ref, folder: list.folders[1].id, group: list.activeGroup.id, line, column: 0, label: undefined, lineText: undefined
		});
		add(first, 0);
		let deleted: Array<unknown> = [];
		let copy = { fileName: 'x', data: first.list.getData() };
		first.list.deleteBookmarks([first.list.bookmarks[0].id]);
		add(first, 1);
		first.storage.ownCopiesAnswered = async copies => { deleted.push(...copies); };
		await restoreOwnCopies({ ...first, ownCopies: [copy] });
		assert.deepStrictEqual(first.list.bookmarks.map(({ line }) => line), [0, 1]);
		assert.deepStrictEqual(deleted, [copy]);
	});

	test('taking over the bookmarks of a folder that was open alone', async () => {
		let inner = { name: 'inner', uri: vscode.Uri.joinPath(outer.uri, 'inner').toString() };
		let copy = new CarryOver(path.join(directory, 'global', 'carry-over'), {
			folders: [inner], workspaceFile: undefined, isUntitled: false, ignoreCase
		});
		await copy.save(JSON.stringify({
			format: 'labeled-bookmarks', version: 1,
			folders: [{ id: 'f1', ...inner }],
			groups: [{ id: 'g1', name: 'default', ...icon }],
			bookmarks: [{ id: 'b1', group: 'g1', folder: 'f1', path: 'a #1%.txt', line: 1, column: 0, state: 'placed' }],
		}), false);

		let first = await open();
		assert.deepStrictEqual(first.carryOver.map(({ from, name }) => [from, name]), [['folder', 'inner']]);
		takeCarryOver(first, first.carryOver[0]);
		assert.deepStrictEqual(first.folders.locate(file), {
			folder: first.list.bookmarks[0].folder, path: first.list.bookmarks[0].path
		});
		await first.storage.close();

		let second = await open();
		assert.strictEqual(second.carryOver.length, 0);
		assert.strictEqual(second.list.bookmarks.length, 1);
	});
});
