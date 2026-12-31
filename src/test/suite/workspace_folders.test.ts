import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { BookmarkList } from '../../core/bookmark_list';
import { Folder } from '../../core/model';
import { OpenedWorkspace } from '../../open_workspace';
import { Exporter } from '../../ui/exporter';
import { Prompts } from '../../ui/prompts';
import { Settings } from '../../ui/settings';
import { findMissingFiles, ignoresCase, learnCase, WorkspaceFolders } from '../../workspace_folders';
import { removeFolder } from './remove';

const icon = { shape: 'bookmark', color: '00ddddff', unicodeMarker: '' } as const;
const move = 'Move to Another Folder…';

// Uses real files, but a bookmark list of its own, and folders that aren't really open in the window.
suite('Workspace folders', function () {
	this.timeout(20000);

	let window = vscode.window as unknown as { [name: string]: (...args: Array<any>) => Promise<unknown> };
	let originals: typeof window;
	let directory: string;
	let list: BookmarkList;
	let folders: WorkspaceFolders;
	let parts: Array<{ dispose: () => void }>;
	let one: Folder;
	let two: Folder;
	let messages: Array<string>;
	let answer: (text: string) => Promise<string | undefined>;
	let pick: (items: ReadonlyArray<unknown>) => Promise<unknown>;

	setup(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-folders-'));
		let makeFolder = (name: string): Folder => {
			fs.mkdirSync(path.join(directory, name));
			return { id: name, name, uri: vscode.Uri.file(path.join(directory, name)).toString() };
		};
		[one, two] = [makeFolder('one'), makeFolder('two')];
		list = new BookmarkList({ folders: [], groups: [{ id: 'g', name: 'default', ...icon }], bookmarks: [] }, { name: 'default', ...icon });
		folders = new WorkspaceFolders(list);
		list.setOpenFolders([one, two]);
		parts = [folders];

		messages = [];
		answer = async () => undefined;
		pick = async () => undefined;
		originals = {};
		for (let name of ['showInformationMessage', 'showWarningMessage', 'showQuickPick']) {
			originals[name] = window[name];
		}
		window.showInformationMessage = window.showWarningMessage = text => {
			messages.push(text);
			return answer(text);
		};
		window.showQuickPick = items => pick(items);
	});

	teardown(async () => {
		Object.assign(window, originals);
		parts.forEach(part => part.dispose());
		await removeFolder(directory);
	});

	function add(folder: Folder, path = 'a.txt', line = 1) {
		list.addBookmark({ folder: folder.id, path, group: 'g', line, column: 0, label: undefined, lineText: undefined });
	}

	function startPrompts() {
		let settings = { values: { storeLineText: true, unfitMarkers: [] }, onDidChange: () => ({ dispose: () => { } }) };
		let prompts = new Prompts({
			list, folders, damaged: 'no', skipped: 0, carryOver: [], ownCopies: [],
			storage: { startSavingLineText: async () => { } },
		} as unknown as OpenedWorkspace, settings as unknown as Settings, undefined as unknown as Exporter);
		parts.push(prompts);
		prompts.start();
	}

	let settle = () => new Promise(resolve => setTimeout(resolve, 100));

	test('the case is ignored if the disk does', async () => {
		await learnCase();
		let outer = (vscode.workspace.workspaceFolders ?? []).find(({ name }) => name === 'outer é') ?? assert.fail();
		assert.strictEqual(ignoresCase(outer.uri.toString()), fs.existsSync(path.join(outer.uri.fsPath, 'INNER')));
	});

	test('virtual folders, also ones that can\'t be reached', async () => {
		let isReachable = true;
		let unused = () => { throw new Error(); };
		parts.push(vscode.workspace.registerFileSystemProvider('lbm-test', {
			onDidChangeFile: () => ({ dispose: () => { } }), watch: () => ({ dispose: () => { } }),
			stat: uri => {
				if (!isReachable) {
					throw vscode.FileSystemError.Unavailable(uri);
				}
				if (!['/root', '/root/a.txt'].includes(uri.path)) {
					throw vscode.FileSystemError.FileNotFound(uri);
				}
				return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: 0 };
			},
			readDirectory: unused, createDirectory: unused, readFile: unused, writeFile: unused, delete: unused, rename: unused,
		}));
		list.setOpenFolders([
			{ id: 'v', name: 'v', uri: 'lbm-test:/root' }, { id: 'gone', name: 'gone', uri: 'lbm-test:/gone' }
		]);
		let check = (path: string, folder = 'v') => folders.checkFile({ folder, path });
		assert.deepStrictEqual([await check('a.txt'), await check('b.txt'), await check('a.txt', 'gone')], ['ok', 'missing', 'unknown']);
		isReachable = false;
		assert.deepStrictEqual([await check('a.txt'), await check('b.txt')], ['unknown', 'unknown']);
	});

	test('files are only missing if their folder can be reached, as at the migration', async () => {
		let gone = { id: 'gone', name: 'gone', uri: vscode.Uri.file(path.join(directory, 'gone')).toString() };
		let files = [one, gone].map(({ id }) => ({ folder: id, path: 'a.txt' }));
		let isMissing = await findMissingFiles(files, [one, gone]);
		assert.deepStrictEqual(files.map(isMissing), [true, false]);
	});

	test('moving to a folder with links reveals nothing outside', async () => {
		fs.writeFileSync(path.join(directory, 'secret.txt'), '');
		fs.symlinkSync(path.join('..', 'secret.txt'), path.join(directory, 'two', 'there'));
		fs.symlinkSync(path.join('..', 'none.txt'), path.join(directory, 'two', 'gone'));
		add(one, 'there');
		add(one, 'gone');
		list.setOpenFolders([two]);
		await folders.moveMissingFolder(one.id, { folder: two.id, path: '' });
		assert.deepStrictEqual(list.bookmarks.map(({ state }) => state), ['placed', 'placed']);
	});

	test('moving the bookmarks of a missing folder', async () => {
		fs.writeFileSync(path.join(directory, 'two', 'a.txt'), '');
		add(one);
		add(one, 'b.txt');
		add(one, 'a.txt', 2);
		add(two, 'a.txt', 2);
		list.setOpenFolders([two]);
		answer = async text => text.includes('no longer part') ? move : undefined;
		pick = async ([item]) => item;
		startPrompts();
		await settle();
		assert.deepStrictEqual(messages.slice(1), ['Moved 2 bookmarks. Already present: 1.']);
		assert.deepStrictEqual(
			list.bookmarks.map(({ path, line, state }) => [path, line, state]),
			[['a.txt', 1, 'placed'], ['a.txt', 2, 'placed'], ['b.txt', 1, 'dormant']]
		);
	});

	test('folders that are opened or closed while bookmarks are moved', async () => {
		add(one);
		list.setOpenFolders([two]);
		for (let open of [[], [one, two]]) {
			list.setOpenFolders([two]);
			let result = folders.moveMissingFolder(one.id, { folder: two.id, path: '' });
			list.setOpenFolders(open);
			assert.strictEqual(await result, undefined);
			assert.strictEqual(list.getData().bookmarks[0].folder, one.id);
		}
	});

	test('a folder that is closed or opened while the target is chosen is reported', async () => {
		add(one);
		answer = async text => text.includes('no longer part') ? move : undefined;
		list.setOpenFolders([two]);
		pick = async ([item]) => {
			list.setOpenFolders([one, two]);
			return item;
		};
		startPrompts();
		await settle();
		pick = async ([item]) => {
			list.setOpenFolders([]);
			return item;
		};
		list.setOpenFolders([two]);
		await settle();
		let message = 'A folder was opened or closed in the meantime. Nothing was moved.';
		assert.deepStrictEqual([messages.length, messages[1], messages[3]], [4, message, message]);
	});

	test('a folder that is removed again is asked about again', async () => {
		add(one);
		let isClosed = true;
		answer = () => isClosed ? Promise.resolve(undefined) : new Promise(() => { });
		startPrompts();
		for (let count of [1, 2, 3]) {
			list.setOpenFolders([two]);
			await settle();
			assert.strictEqual(messages.length, count);
			list.setOpenFolders([two, one]);
			await settle();
			isClosed = false; // VS Code only hides it
		}
	});

	test('other changes of the folders don\'t repeat a question', async () => {
		add(one);
		startPrompts();
		list.setOpenFolders([two]);
		await settle();
		list.setOpenFolders([{ ...two, name: 'new name' }]);
		await settle();
		assert.strictEqual(messages.length, 1);
	});
});
