import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { BookmarkList } from '../../core/bookmark_list';
import { maxBookmarks } from '../../core/model';
import { ChangeTracker } from '../../core/change_tracker';
import { parseImport } from '../../core/data_format';
import { FileChecks } from '../../file_checks';
import { GitAccess } from '../../git_access';
import { Exporter } from '../../ui/exporter';
import { Importer } from '../../ui/importer';
import { Navigator } from '../../ui/navigator';
import { Pickers } from '../../ui/pickers';
import { Settings } from '../../ui/settings';
import { WorkspaceFolders } from '../../workspace_folders';
import { removeFolder } from './remove';

const dialogs = [
	'showQuickPick', 'showOpenDialog', 'showSaveDialog', 'showInformationMessage', 'showWarningMessage', 'showErrorMessage'
] as const;
type Dialog = typeof dialogs[number];

// Uses real files, but answers the popups and dialogs itself.
suite('Export and import', function () {
	this.timeout(30000);

	const icon = { shape: 'bookmark', color: '00ddddff', unicodeMarker: '' } as const;
	const lines = [...Array(20).keys()].map(i => 'L' + i);

	let window = vscode.window as unknown as Record<Dialog, (...args: Array<any>) => Promise<unknown>>;
	let originals: typeof window;
	let answers: Array<(...args: Array<any>) => unknown>;
	let messages: Array<string>;
	let directory: string; // in the folder "other"
	let outside: string;
	let file: string;
	let parts: Array<{ dispose: () => void }>;

	setup(() => {
		let folder = (vscode.workspace.workspaceFolders ?? []).find(({ name }) => name === 'other')?.uri ?? assert.fail();
		directory = fs.mkdtempSync(path.join(folder.fsPath, 'exchange-'));
		outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-export-'));
		file = path.join(outside, 'x.json');
		fs.mkdirSync(path.join(directory, 'src'));
		fs.writeFileSync(path.join(directory, 'src', 'a [1].txt'), lines.join('\n'));
		answers = [];
		messages = [];
		parts = [];
		originals = Object.fromEntries(dialogs.map(name => [name, window[name]])) as typeof window;
		let answer = (...args: Array<any>) => Promise.resolve((answers.shift() ?? assert.fail('no answer for: ' + JSON.stringify(args)))(...args));
		window.showQuickPick = answer;
		window.showOpenDialog = answer;
		window.showSaveDialog = answer;
		for (let name of ['showInformationMessage', 'showWarningMessage', 'showErrorMessage'] as const) {
			window[name] = (text, options, ...rest) => {
				messages.push([text, ...options?.detail ? [options.detail] : []].join('\n'));
				return options?.modal ? answer(text, options, ...rest) : Promise.resolve(undefined);
			};
		}
	});

	teardown(async () => {
		Object.assign(window, originals);
		parts.forEach(part => part.dispose());
		await removeFolder(directory);
		await removeFolder(outside);
	});

	function open() {
		let settings = new Settings();
		let list = new BookmarkList({ folders: [], groups: [], bookmarks: [] }, { name: 'default', ...icon });
		let folders = new WorkspaceFolders(list);
		let tracker = new ChangeTracker(list);
		let checks = new FileChecks(list, tracker, folders, new GitAccess(settings), () => { });
		let pickers = new Pickers(list, undefined as unknown as Navigator);
		let values = new Map<string, unknown>();
		let state = { get: (key: string) => values.get(key), update: async (key: string, value: unknown) => { values.set(key, value); } };
		parts.push(checks, tracker, folders, settings);
		return {
			list, checks, values,
			exporter: new Exporter(list, pickers, settings, state, () => { }),
			importer: new Importer(list, folders, pickers, state, () => { }),
		};
	}

	function add({ list }: ReturnType<typeof open>, line: number, name = 'src/a [1].txt') {
		let folder = list.folders.find(({ name }) => name === 'other')?.id ?? assert.fail();
		list.addBookmark({
			folder, path: path.basename(directory) + '/' + name, group: list.activeGroup.id,
			line, column: 0, label: undefined, lineText: 'L' + line
		});
	}

	function exportFile(folder: string, paths: Array<string>): string {
		return JSON.stringify({
			format: 'labeled-bookmarks', version: 1, folders: [{ id: 'x', name: folder }],
			groups: [{ id: 'g', name: 'default', ...icon }],
			bookmarks: paths.map((path, i) => ({
				id: 'b' + i, group: 'g', folder: 'x', path, line: 3, column: 0, lineText: 'L3', state: 'placed'
			})),
		});
	}

	let pick = (label: string) => (items: Array<vscode.QuickPickItem>) =>
		items.find(item => item.label === label) ?? assert.fail(`${label} is not in ${items.map(item => item.label).join(', ')}`);
	let pickTicked = (items: Array<vscode.QuickPickItem>) => items.filter(({ picked }) => picked);
	let chooseFile = () => [vscode.Uri.file(file)];
	let saveFile = () => vscode.Uri.file(file);

	function describe({ list }: ReturnType<typeof open>): string {
		return list.bookmarks.map(({ path, line, state, uncertain }) =>
			`${path.substring(path.indexOf('/') + 1)}:${line}${uncertain ? '?' : ''}${state === 'dormant' ? 'z' : ''}`).join(' ');
	}

	test('an export can be imported elsewhere, and bookmarks move to where their lines are', async () => {
		let git = (...args: Array<string>) => execFileSync(
			'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: directory }
		);
		git('init', '-q');
		git('add', '-A');
		git('commit', '-q', '-m', 'x');
		let first = open();
		add(first, 3);
		add(first, 5);
		await first.checks.checkAll();
		assert.strictEqual(first.list.trackedFiles.length, 1);

		let suggested = '';
		answers = [pickTicked, pick('With line text'), ({ defaultUri }) => {
			suggested = defaultUri.fsPath;
			return saveFile();
		}];
		await first.exporter.exportBookmarks();
		// VS Code writes drive letters in lower case
		assert.strictEqual(path.dirname(suggested), vscode.Uri.file(os.homedir()).fsPath);
		assert.deepStrictEqual(messages.splice(0), ['Exported 2 bookmarks.']);
		assert.strictEqual(first.values.get('labeledBookmarks.exportDirectory'), vscode.Uri.file(outside).toString());

		// the text of line 5 changes too, so that only git can follow it
		fs.writeFileSync(path.join(directory, 'src', 'a [1].txt'), ['new', ...lines].join('\n').replace('L3\n', '\tL3\n'));
		git('mv', 'src/a [1].txt', 'src/b.txt');
		git('add', '-A');
		git('commit', '-q', '-m', 'renamed');
		let second = open();
		// the file is gone, but git knows its new name
		let mapped = new Array<string>();
		answers = [chooseFile, (items: Array<vscode.QuickPickItem>) => {
			mapped = items.map(({ label, description }) => `${label} ${description ?? ''}`.trim());
			return pick('other')(items);
		}, pick('Merge'), () => 'Import'];
		await second.importer.importBookmarks();
		assert.deepStrictEqual(mapped, ['other 0 of 1 files found', 'outer é 0 of 1 files found', 'Choose a subfolder…', 'Skip this folder']);
		assert.deepStrictEqual(messages, [
			'Import 2 bookmarks?\nDormant, as their file or line isn\'t there now: 2.', 'Imported 2 bookmarks.'
		]);
		for (let i = 0; i < 60 && describe(second).includes('z'); i++) {
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		assert.strictEqual(describe(second), 'src/b.txt:4 src/b.txt:6');
	});

	test('the folder is found by its files, also inside an open one', async () => {
		fs.writeFileSync(file, exportFile('project', ['src/a [1].txt', 'src/gone.txt']));
		let target = open();
		let first: vscode.QuickPickItem | undefined;
		answers = [chooseFile, items => first = items[0], pick('Merge'), () => 'Import'];
		await target.importer.importBookmarks();
		assert.strictEqual(first?.label, 'other/' + path.basename(directory));
		assert.strictEqual(first.description, '1 of 2 files found');
		assert.strictEqual(describe(target), 'src/a [1].txt:3 src/gone.txt:3z');
	});

	test('no question about folders if the name and the files match, and none is mapped outside', async () => {
		let name = path.basename(directory);
		fs.symlinkSync(outside, path.join(directory, 'link'));
		fs.writeFileSync(path.join(outside, 'secret.txt'), lines.join('\n'));
		fs.writeFileSync(file, exportFile('other', [
			`${name}/src/a [1].txt`, `${name}/src/b.txt`, `${name}/src/c.txt`, `${name}/link/secret.txt`, `${name}/link/none.txt`
		]));
		['b.txt', 'c.txt'].forEach(name => fs.writeFileSync(path.join(directory, 'src', name), lines.join('\n')));
		let target = open();
		answers = [chooseFile, pick('Merge'), () => 'Import'];
		await target.importer.importBookmarks();
		assert.strictEqual(answers.length, 0);
		assert.ok(messages[0].includes('now: 2.'), 'a file behind the link looks like a missing one: ' + messages[0]);
	});

	test('cancelling or a bad file changes nothing', async () => {
		let target = open();
		add(target, 1);
		let before = JSON.stringify(target.list.getData());

		fs.writeFileSync(file, exportFile('other', ['src/a [1].txt', '../x']));
		answers = [chooseFile];
		await target.importer.importBookmarks();
		assert.deepStrictEqual(messages.splice(0), ['The file can\'t be imported: bookmark 2 has an invalid path. Nothing was changed.']);

		fs.writeFileSync(file, exportFile('other', [path.basename(directory) + '/src/a [1].txt']));
		answers = [chooseFile, pick('Replace'), () => 'Replace', () => undefined];
		await target.importer.importBookmarks();
		assert.strictEqual(messages[0].split('\n')[0], 'Replace the group "default" and delete its 1 bookmark?');
		assert.ok(messages[1].includes('Deleted from the replaced groups: 1.'));
		answers = [chooseFile, pick('Replace'), () => undefined];
		await target.importer.importBookmarks();
		assert.strictEqual(JSON.stringify(target.list.getData()), before);
	});

	test('a file that is not valid UTF-8 is refused', async () => {
		let [start, end] = exportFile('other', ['src/#']).split('#');
		fs.writeFileSync(file, Buffer.concat([Buffer.from(start), Buffer.from([0xff]), Buffer.from(end)]));
		let target = open();
		answers = [chooseFile];
		await target.importer.importBookmarks();
		assert.deepStrictEqual(messages, ['The file can\'t be imported: it has invalid characters. Nothing was changed.']);
	});

	test('a folder that is closed while a popup is open', async () => {
		fs.writeFileSync(file, exportFile('other', [path.basename(directory) + '/src/a [1].txt']));
		let closed = 'A folder was closed in the meantime. Nothing was imported.';
		let closing = (target: ReturnType<typeof open>, names: Array<string>, answer: (items: Array<any>) => unknown) =>
			(items: Array<any>) => {
				target.list.updateFolders(target.list.folders.filter(({ name }) => !names.includes(name)), () => false);
				return answer(items);
			};
		let first = open();
		answers = [chooseFile, closing(first, ['other'], pick('Merge'))];
		await first.importer.importBookmarks();
		assert.deepStrictEqual(messages.splice(0), [closed]);
		assert.strictEqual(first.list.bookmarks.length, 0);

		let second = open();
		answers = [closing(second, second.list.folders.map(({ name }) => name), chooseFile)];
		await second.importer.importBookmarks();
		assert.deepStrictEqual(messages.splice(0), [closed]);

		let third = open();
		answers = [chooseFile, pick('Merge'), closing(third, ['other'], () => 'Import')];
		await third.importer.importBookmarks();
		assert.strictEqual(messages[1], closed);
		assert.strictEqual(third.list.bookmarks.length, 0);
	});

	test('the limit counts what is there after the import', async () => {
		let name = path.basename(directory) + '/src/a [1].txt';
		fs.writeFileSync(file, exportFile('other', [name]));
		let target = open();
		target.list.change('user', () => {
			for (let i = 0; i < maxBookmarks; i++) {
				add(target, i + 10);
			}
		});
		answers = [chooseFile, pick('Merge')];
		await target.importer.importBookmarks();
		assert.match(messages.splice(0).join(), /^A workspace can have at most 5000 bookmarks/);
		assert.strictEqual(target.list.bookmarks.length, maxBookmarks);
		answers = [chooseFile, pick('Replace'), () => 'Replace', () => 'Import'];
		await target.importer.importBookmarks();
		assert.strictEqual(target.list.bookmarks.length, 1);
	});

	test('the confirmation shows the new names of renamed groups', async () => {
		fs.writeFileSync(file, exportFile('other', [path.basename(directory) + '/src/a [1].txt']));
		let target = open();
		answers = [chooseFile, pick('Rename'), () => 'Import'];
		await target.importer.importBookmarks();
		assert.strictEqual(messages[0], 'Import 1 bookmark?\nGroup "default" is imported as "default (2)".');
		assert.deepStrictEqual(target.list.groups.map(({ name }) => name), ['default', 'default (2)']);
	});

	test('only an export that was written counts as one', async () => {
		let source = open();
		add(source, 1);
		let folder = source.list.folders.find(({ name }) => name === 'other') ?? assert.fail();
		answers = [pick('With line text'), () => undefined];
		assert.strictEqual(await source.exporter.exportFolder(folder), false);
		answers = [pick('With line text'), () => vscode.Uri.file(path.join(file, 'x', 'y.json'))];
		fs.writeFileSync(file, '');
		assert.strictEqual(await source.exporter.exportFolder(folder), false);
		let added = source.list.addGroup('added', icon);
		answers = [pick('Without line text'), () => {
			// everything in the folder is deleted afterwards, so it has to be in the file
			source.list.moveToGroup(source.list.bookmarks.map(({ id }) => id), added.id);
			return saveFile();
		}];
		assert.strictEqual(await source.exporter.exportFolder(folder), true);
		let parsed = parseImport(fs.readFileSync(file, 'utf8'));
		assert.ok(parsed.result === 'ok');
		assert.deepStrictEqual(parsed.data.bookmarks.map(({ line, lineText }) => [line, lineText]), [[1, undefined]]);
	});
});
