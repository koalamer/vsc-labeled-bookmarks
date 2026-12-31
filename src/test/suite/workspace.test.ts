import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { OpenedWorkspace, openWorkspace, restoreOwnCopies, takeCarryOver } from '../../open_workspace';
import { CarryOver } from '../../storage/carry_over';
import { Exporter } from '../../ui/exporter';
import { Prompts } from '../../ui/prompts';
import { Settings } from '../../ui/settings';
import { systemIgnoresCase } from '../../workspace_folders';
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

	async function open(storeLineText = true): Promise<OpenedWorkspace> {
		let result = await openWorkspace({
			storageUri: vscode.Uri.file(path.join(directory, 'own')),
			globalStorageUri: vscode.Uri.file(path.join(directory, 'global')),
			workspaceState: {
				get: key => values.get(key),
				update: async (key, value) => { values.set(key, value); },
			},
		}, {
			defaultGroup: { name: 'default', ...icon }, storeLineText,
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
			folders: [inner], workspaceFile: undefined, isUntitled: false, ignoreCase: systemIgnoresCase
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

	suite('line text setting', () => {
		const remove = 'Delete Saved Text';
		const allowHere = 'Allow in This Workspace';
		const allowEverywhere = 'Allow Everywhere';

		let window = vscode.window as unknown as { [name: string]: (...args: Array<any>) => Promise<unknown> };
		let originals: { [name: string]: (...args: Array<any>) => Promise<unknown> };
		let questions: Array<{ detail: string, buttons: Array<string>, answer: (button?: string) => void }>;
		let messages: Array<string>;
		let parts: Array<{ dispose: () => void }>;

		setup(() => {
			questions = [];
			messages = [];
			parts = [];
			originals = {};
			for (let name of ['showInformationMessage', 'showWarningMessage', 'showErrorMessage']) {
				originals[name] = window[name];
				window[name] = (text, options, ...buttons) => {
					if (options?.modal) {
						return new Promise(answer => { questions.push({ detail: options.detail, buttons, answer }); });
					}
					messages.push(text);
					return Promise.resolve(undefined);
				};
			}
		});

		teardown(() => {
			Object.assign(window, originals);
			parts.forEach(part => part.dispose());
		});

		// Without changing the real settings.
		function start(workspace: OpenedWorkspace, storeLineText: boolean, workspaceSettings?: Settings['workspaceSettings']) {
			let emitter = new vscode.EventEmitter<{ storeLineText: boolean, unfitMarkers: Array<string> }>();
			let allowed: Array<string> = [];
			let settings = {
				values: { storeLineText, unfitMarkers: new Array<string>() },
				onDidChange: emitter.event,
				workspaceSettings,
				allowLineText: async (where: string) => { allowed.push(where); set(true); },
			};
			let set = (storeLineText: boolean) => {
				let before = settings.values;
				settings.values = { ...before, storeLineText };
				emitter.fire(before);
			};
			let prompts = new Prompts(workspace, settings as unknown as Settings, undefined as unknown as Exporter);
			parts.push(prompts, emitter);
			prompts.start();
			let setUnfitMarkers = (...unfitMarkers: Array<string>) => {
				let before = settings.values;
				settings.values = { ...before, unfitMarkers };
				emitter.fire(before);
			};
			return { set, allowed, settings, setUnfitMarkers };
		}

		function add({ list, folders }: OpenedWorkspace, line = 0) {
			let ref = folders.locate(file) ?? assert.fail();
			list.addBookmark({ ...ref, group: list.activeGroup.id, line, column: 0, label: undefined, lineText: 'secret' });
		}

		// What the storage does comes one after the other, so afterwards everything is done that was started.
		async function settle(workspace: OpenedWorkspace) {
			for (let i = 0; i < 10; i++) {
				await workspace.storage.flush();
				await new Promise(resolve => setTimeout(resolve, 5));
			}
		}

		let countSaved = () => {
			let text = fs.readFileSync(path.join(directory, 'own', 'bookmarks.json'), 'utf8');
			return [text.split('"path"').length - 1, text.split('secret').length - 1];
		};

		test('nothing is asked if no text is saved', async () => {
			let first = await open(false);
			let { set } = start(first, false);
			await settle(first);
			add(first);
			set(true);
			set(false);
			await settle(first);
			assert.strictEqual(questions.length, 1, 'only once there is some');
			questions[0].answer(remove);
			await settle(first);
			assert.deepStrictEqual(countSaved(), [1, 0]);
			set(true);
			await settle(first);
			assert.deepStrictEqual([countSaved(), questions.length, messages], [[1, 1], 1, []]);
		});

		test('nothing is deleted before the answer, and it is asked again at the next start', async () => {
			let first = await open();
			add(first);
			await first.storage.close();

			for (let count of [2, 3]) {
				let next = await open(false);
				start(next, false);
				add(next, count);
				await settle(next);
				assert.strictEqual(questions.length, 1);
				assert.deepStrictEqual(countSaved(), [count, count]);
				questions.pop()?.answer(undefined);
				await settle(next);
				assert.strictEqual(questions.length, 0);
				await next.storage.close();
				assert.deepStrictEqual(countSaved(), [count, count]);
			}

			let last = await open(false);
			start(last, false);
			await settle(last);
			questions.pop()?.answer(remove);
			await settle(last);
			assert.deepStrictEqual(countSaved(), [3, 0]);
			await last.storage.close();
			let after = await open(false);
			start(after, false);
			await settle(after);
			assert.strictEqual(questions.length, 0);
		});

		test('a change while the bookmarks were loading counts', async () => {
			let first = await open(false);
			start(first, true);
			add(first);
			await settle(first);
			assert.deepStrictEqual(countSaved(), [1, 1]);
			await first.storage.close();

			let second = await open(true);
			start(second, false);
			await settle(second);
			assert.strictEqual(questions.length, 1);
		});

		test('allowing it keeps the text', async () => {
			let first = await open();
			add(first);
			let { set, allowed } = start(first, true, 'project');
			for (let [button, where] of [[allowHere, 'workspace'], [allowEverywhere, 'everywhere']]) {
				set(false);
				await settle(first);
				questions.pop()?.answer(button);
				await settle(first);
				assert.strictEqual(allowed.pop(), where);
				assert.deepStrictEqual([countSaved(), questions.length], [[1, 1], 0]);
			}
		});

		test('an open question is harmless once the setting was turned on in another window', async () => {
			let first = await open();
			add(first);
			let { set, allowed } = start(first, true, 'project');
			set(false);
			await settle(first);
			set(true);
			questions.pop()?.answer(remove);
			await settle(first);
			assert.deepStrictEqual([countSaved(), questions.length, allowed, messages.length], [[1, 1], 0, [], 1]);
		});

		test('the dialog says what will be changed', async () => {
			let first = await open();
			add(first);
			let { set, settings } = start(first, true);
			let ask = async (workspaceSettings: Settings['workspaceSettings']) => {
				settings.workspaceSettings = workspaceSettings;
				set(false);
				await settle(first);
				let { detail, buttons, answer } = questions.pop() ?? assert.fail();
				answer(undefined);
				set(true);
				await settle(first);
				return { detail, buttons };
			};
			let project = await ask('project');
			assert.deepStrictEqual(project.buttons, [remove, allowHere, allowEverywhere]);
			assert.ok(project.detail.includes('.vscode/settings.json') && !project.detail.includes('amaged'));
			assert.ok((await ask('workspace file')).detail.includes('workspace file'));
			assert.ok(!(await ask('untitled')).detail.includes('Allowing'));
			let none = await ask(undefined);
			assert.deepStrictEqual(none.buttons, [remove, allowEverywhere]);
			assert.ok(!none.detail.includes('settings.json'));

			fs.writeFileSync(path.join(directory, 'own', 'bookmarks.damaged.2026-12-31T10-00-00-000Z.json'), 'x');
			assert.ok((await ask('project')).detail.includes('damaged file'));
		});

		test('a setting that cannot be changed is reported', async () => {
			let first = await open();
			add(first);
			let { set, settings } = start(first, true, 'project');
			settings.allowLineText = async () => { throw new Error(); };
			set(false);
			await settle(first);
			questions.pop()?.answer(allowHere);
			await settle(first);
			assert.deepStrictEqual([messages.length, countSaved()], [1, [1, 1]]);
		});

		test('icon characters that are not a single one are reported when they change', async () => {
			let { set, setUnfitMarkers } = start(await open(), true);
			assert.deepStrictEqual(messages, []);
			setUnfitMarkers('look', '[x](command:y)');
			assert.strictEqual(messages.length, 1);
			assert.match(messages[0], /unicodeMarkers.*"look", "\[x\]\u200b\(command:y\)"/);
			set(false);
			setUnfitMarkers('look', '[x](command:y)');
			assert.strictEqual(messages.length, 1);
			setUnfitMarkers('look');
			assert.strictEqual(messages.length, 2);
			setUnfitMarkers();
			assert.strictEqual(messages.length, 2);
		});

		test('icon characters in the settings are shortened to one', async () => {
			let settings = new Settings();
			parts.push(settings);
			let update = (value: unknown) => vscode.workspace.getConfiguration()
				.update('labeledBookmarks.unicodeMarkers', value, vscode.ConfigurationTarget.Global);
			try {
				await update([['text', 'ab'], ['coder', '👩‍💻'], ['empty', ' '], ['family', '👨🏽‍👩🏽‍👧🏽‍👦🏽'], ['spaces', ' x ']]);
				let { unicodeMarkers, unfitMarkers } = settings.values;
				assert.deepStrictEqual(
					unicodeMarkers.map(({ name, value }) => [name, value]), [['text', 'a'], ['coder', '👩‍💻'], ['spaces', 'x']]
				);
				assert.deepStrictEqual(unfitMarkers, ['text', 'empty', 'family']);
			} finally {
				await update(undefined);
			}
			assert.deepStrictEqual([settings.values.unicodeMarkers.length, settings.values.unfitMarkers], [4, []]);
		});

		// The extension itself is running too, but has no bookmarks here or gets no answer.
		test('the settings that are changed', async () => {
			let settings = new Settings();
			parts.push(settings);
			let key = 'labeledBookmarks.storeLineText';
			let { Global: user, Workspace: workspace } = vscode.ConfigurationTarget;
			let update = (value: boolean | undefined, target: vscode.ConfigurationTarget) =>
				vscode.workspace.getConfiguration().update(key, value, target);
			let values = () => {
				let { globalValue, workspaceValue } = vscode.workspace.getConfiguration().inspect(key) ?? {};
				return [globalValue, workspaceValue, settings.values.storeLineText];
			};
			try {
				assert.strictEqual(settings.workspaceSettings, 'workspace file');
				await update(false, user);
				await settings.allowLineText('workspace');
				assert.deepStrictEqual(values(), [false, true, true]);
				await update(false, workspace);
				assert.deepStrictEqual(values(), [false, false, false]);
				await settings.allowLineText('everywhere');
				assert.deepStrictEqual(values(), [true, undefined, true]);
			} finally {
				await update(undefined, workspace);
				await update(undefined, user);
			}
		});
	});
});
