import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { BookmarkList, ListData } from '../../core/bookmark_list';
import { ChangeTracker } from '../../core/change_tracker';
import { FileRef, getPresentLineText, normalizeLineText } from '../../core/model';
import { EditEvents } from '../../edit_events';
import { FileChecks, GitSource } from '../../file_checks';
import { GitAccess } from '../../git_access';
import { Settings } from '../../ui/settings';
import { WorkspaceFolders } from '../../workspace_folders';
import { removeFolder } from './remove';

// Runs in a real window with the git that VS Code found, but with a bookmark list of its own.
suite('Files changed by other programs', function () {
	this.timeout(30000);

	let count = 0;
	let settings: Settings;
	let list: BookmarkList;
	let checks: FileChecks;
	let edits: EditEvents;
	let parts: Array<{ dispose: () => void }>;
	let directory: string;
	let lines = [...Array(40).keys()].map(i => 'L' + i);

	function connect(data: ListData, git: GitSource = new GitAccess(settings)) {
		list = new BookmarkList(data, { name: 'default', shape: 'bookmark', color: '00ddddff', unicodeMarker: '' });
		let folders = new WorkspaceFolders(list);
		let tracker = new ChangeTracker(list);
		checks = new FileChecks(list, tracker, folders, git, () => edits.flush());
		edits = new EditEvents(tracker, folders, checks, () => { });
		parts = [edits, checks, tracker, folders];
	}

	function close() {
		parts.forEach(part => part.dispose());
	}

	function git(...args: Array<string>) {
		execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: directory });
	}

	// Each change replaces a line by others, or by nothing.
	function text(...changes: Array<[line: number, text: string | undefined]>): string {
		let texts = new Map(changes);
		return lines.flatMap((line, i) => texts.has(i) ? texts.get(i) ?? [] : line).join('\n') + '\n';
	}

	function write(content: string, name = 'a.txt') {
		fs.writeFileSync(path.join(directory, name), content);
	}

	function commit(content?: string) {
		if (content !== undefined) {
			write(content);
		}
		git('add', '-A');
		git('commit', '-q', '-m', 'x');
	}

	function ref(name = 'a.txt'): FileRef {
		let folder = list.folders.find(({ name }) => name === 'other')?.id ?? assert.fail();
		return { folder, path: path.basename(directory) + '/' + name };
	}

	function add(...numbers: Array<number>) {
		let content = fs.readFileSync(path.join(directory, 'a.txt'), 'utf8').split('\n');
		for (let line of numbers) {
			list.addBookmark({
				...ref(), group: list.activeGroup.id, line, column: 0, label: content[line].trim(), lineText: normalizeLineText(content[line])
			});
		}
	}

	function state(): string {
		return list.bookmarks.map(({ label, line, uncertain, state, path }) =>
			`${label}:${line}${uncertain ? '?' : ''}${state === 'dormant' ? 'z' : ''}` + (path.endsWith('a.txt') ? '' : ' ' + path.split('/').pop())
		).join(' ');
	}

	async function until(expected: string) {
		for (let i = 0; i < 80 && state() !== expected; i++) {
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		assert.strictEqual(state(), expected);
	}

	function open(name = 'a.txt'): Thenable<vscode.TextEditor> {
		return vscode.window.showTextDocument(vscode.Uri.file(path.join(directory, name)), { preview: false });
	}

	async function untilRecorded() {
		await new Promise(resolve => setTimeout(resolve, 700));
		await checks.check(ref());
	}

	setup(() => {
		let folder = (vscode.workspace.workspaceFolders ?? []).find(({ name }) => name === 'other')?.uri ?? assert.fail();
		// a new name each time, as VS Code may still have the last one in memory
		directory = path.join(folder.fsPath, 'checks' + count++);
		fs.mkdirSync(directory);
		git('init', '-q', '-b', 'main', '.');
		settings = new Settings();
		connect({ folders: [], groups: [], bookmarks: [] });
	});

	teardown(async () => {
		close();
		settings.dispose();
		await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
		await removeFolder(directory);
	});

	test('switching branches with the file open', async () => {
		commit(text());
		git('checkout', '-q', '-b', 'other');
		commit(text([3, 'x\ny\nL3'], [10, '  L10 edited'], [20, undefined], [30, undefined]));
		git('checkout', '-q', 'main');
		await open();
		add(1, 10, 20, 25, 35);
		await untilRecorded();

		git('checkout', '-q', 'other');
		await until('L1:1 L10:12 L20:20z L25:26 L35:35');
		git('checkout', '-q', 'main');
		await until('L1:1 L10:10 L20:20 L25:25 L35:35');
	});

	test('typing before git has answered', async () => {
		commit(text());
		let editor = await open();
		add(10, 25);
		await untilRecorded();
		write(text([3, 'x\ny\nL3'], [30, undefined]));
		for (let i = 0; i < 50 && editor.document.lineAt(3).text !== 'x'; i++) {
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		await new Promise(resolve => setTimeout(resolve, 100));
		assert.ok(await editor.edit(edit => edit.insert(new vscode.Position(0, 0), 'typed\n')));
		await until('L10:13 L25:28');
		await new Promise(resolve => setTimeout(resolve, 1000));
		assert.strictEqual(state(), 'L10:13 L25:28');
		await editor.document.save();
		await untilRecorded();
		assert.ok(list.getTrackedFile(ref())?.versions.some(({ commit }) => commit === undefined));
	});

	test('the first edit of a saved file is no outside change, even if extensions are slow', async () => {
		write(text());
		let editor = await open();
		add(10, 25);
		await untilRecorded();
		// keeps this process busy for longer than an edit is held back
		let busy = vscode.workspace.onDidChangeTextDocument(({ contentChanges }) => {
			let end = Date.now() + 200;
			while (contentChanges.length > 0 && Date.now() < end) { }
		});
		try {
			assert.ok(await editor.edit(edit => edit.delete(new vscode.Range(10, 0, 11, 0))));
			await until('L25:24');
		} finally {
			busy.dispose();
		}
	});

	test('a file that isn\'t open is changed, renamed and deleted', async () => {
		commit(text());
		add(10, 25);
		await untilRecorded();
		commit(text([3, 'x\ny\nL3'], [25, undefined]));
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:12 L25:25z');
		// both renamed and edited
		git('mv', 'a.txt', 'b.txt');
		write(text([3, 'L3']), 'b.txt');
		commit();
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:10 b.txt L25:25 b.txt');
		git('rm', '-q', 'b.txt');
		commit();
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:10z b.txt L25:25z b.txt');
		git('checkout', '-q', 'HEAD~3');
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:10 L25:25'); // under its first name again
		git('checkout', '-q', 'main~1');
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:10 b.txt L25:25 b.txt');
	});

	test('without git, by the line text', async () => {
		close();
		connect({ folders: [], groups: [], bookmarks: [] }, { getGit: async () => undefined });
		write(text());
		add(10, 25, 39);
		await untilRecorded();
		write(text([3, 'x\ny\nL3'], [25, undefined], [30, 'L10'], [31, undefined], [32, undefined], [33, undefined], [34, undefined]));
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:12? L25:25? L39:36');
		// a file that comes back
		fs.renameSync(path.join(directory, 'a.txt'), path.join(directory, 'gone.txt'));
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:12z L25:25z L39:36z');
		fs.renameSync(path.join(directory, 'gone.txt'), path.join(directory, 'a.txt'));
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:12 L25:25z L39:36');
	});

	test('positions that were wrong before the first check, as after the migration', async () => {
		commit(text());
		add(10, 25);
		let data = list.getData();
		close();
		connect({ ...data, bookmarks: data.bookmarks.map(bookmark => ({ ...bookmark, line: bookmark.line + (bookmark.line === 10 ? 3 : 0) })) });
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:10 L25:25');
	});

	test('a restart after typing, with and without a change in the meantime', async () => {
		commit(text());
		let editor = await open();
		add(10);
		await untilRecorded();
		await editor.edit(edit => edit.insert(new vscode.Position(0, 0), 'one\none\n'));
		await editor.document.save();
		await editor.edit(edit => edit.insert(new vscode.Position(0, 0), 'two\n'));
		close();
		assert.strictEqual(state(), 'L10:13');
		connect(list.getData());
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:13');

		// closed without saving
		close();
		await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
		write('one\none\n' + text());
		connect(list.getData());
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:12');
	});

	test('the present line text is known after a check, also of files that are not open or unchanged', async () => {
		close();
		connect({ folders: [], groups: [], bookmarks: [] }, { getGit: async () => undefined });
		let texts = () => list.bookmarks.map(bookmark => [bookmark.lineText, getPresentLineText(bookmark)]);
		write(text());
		add(10, 25);
		await untilRecorded();
		write(text([25, 'other']));
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:10 L25:25?');
		assert.deepStrictEqual(texts(), [['L10', 'L10'], ['L25', 'other']]);

		// after a restart, with an unchanged file, and without saved text for the certain one
		close();
		let data = list.getData();
		connect({
			...data,
			bookmarks: data.bookmarks.map(bookmark => ({
				...bookmark, lineText: bookmark.uncertain ? bookmark.lineText : undefined, presentLineText: undefined
			}))
		}, { getGit: async () => undefined });
		assert.deepStrictEqual(texts(), [[undefined, undefined], ['L25', undefined]]);
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:10 L25:25?');
		assert.deepStrictEqual(texts(), [['L10', 'L10'], ['L25', 'other']]);
	});

	test('what the user places stays there', async () => {
		commit(text());
		await open();
		add(10, 20);
		await untilRecorded();
		let [first] = list.bookmarks;
		list.change('user', () => {
			list.forgetPlacements(first.id);
			list.setPosition(first.id, { line: 5, lineText: 'L5' });
		});
		await untilRecorded();
		assert.strictEqual(state(), 'L10:5 L20:20');
		commit(text([0, 'x\nL0'], [30, undefined]));
		await until('L10:6 L20:21');
		await new Promise(resolve => setTimeout(resolve, 1000));
		assert.strictEqual(state(), 'L10:6 L20:21');
	});
});
