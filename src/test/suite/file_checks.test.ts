import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { BookmarkList, ListData } from '../../core/bookmark_list';
import { ChangeTracker } from '../../core/change_tracker';
import { IgnoresCase } from '../../core/locations';
import { FileRef, getPresentLineText, normalizeLineText } from '../../core/model';
import { Git } from '../../git/git';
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
	let tracker: ChangeTracker;
	let edits: EditEvents;
	let folders: WorkspaceFolders;
	let parts: Array<{ dispose: () => void }>;
	let directory: string;
	let lines = [...Array(40).keys()].map(i => 'L' + i);

	function connect(data: ListData, git: GitSource = new GitAccess(settings), ignoresCase?: IgnoresCase) {
		list = new BookmarkList(data, { name: 'default', shape: 'bookmark', color: '00ddddff', unicodeMarker: '' });
		folders = new WorkspaceFolders(list, ignoresCase);
		tracker = new ChangeTracker(list);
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

	function addWith(line: number, label: string, lineText: string) {
		list.addBookmark({ ...ref(), group: list.activeGroup.id, line, column: 0, label, lineText });
	}

	// Lets checks wait for git, so that something can happen in the meantime.
	function connectWithGate() {
		let access = new GitAccess(settings);
		let gate = { waiting: 0, isClosed: false };
		let pause = () => new Promise(resolve => setTimeout(resolve, 20));
		close();
		connect({ folders: [], groups: [], bookmarks: [] }, {
			getGit: async () => {
				gate.waiting++;
				while (gate.isClosed) {
					await pause();
				}
				gate.waiting--;
				return access.getGit();
			}
		});
		return {
			close: () => { gate.isClosed = true; },
			open: () => { gate.isClosed = false; },
			untilWaiting: async () => {
				for (let i = 0; i < 400 && gate.waiting === 0; i++) {
					await pause();
				}
				assert.ok(gate.waiting > 0);
			},
		};
	}

	// As when it is deleted in VS Code.
	function deleteFile() {
		edits.flush();
		tracker.pathDeleted(ref());
		fs.unlinkSync(path.join(directory, 'a.txt'));
	}

	function sleep(time: number): Promise<void> {
		return new Promise(resolve => setTimeout(resolve, time));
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

	// Only means something where the disk ignores the case, as on Windows and macOS.
	test('a file name whose case is changed', async function () {
		write(text(), 'readme.md');
		if (!fs.existsSync(path.join(directory, 'README.MD'))) {
			this.skip();
		}
		commit();
		list.addBookmark({ ...ref('readme.md'), group: list.activeGroup.id, line: 10, column: 0, label: 'L10', lineText: 'L10' });
		await checks.checkAll();
		fs.renameSync(path.join(directory, 'readme.md'), path.join(directory, 'README.md'));
		await checks.checkAll();
		await until('L10:10 README.md');
		assert.strictEqual(list.inFile(ref('README.md')).length, 1);
	});

	// On a disk that tells the case apart, a link with the old name is what a disk that ignores it would do.
	suite('a file name whose case is changed, with the old name still working', () => {
		function rename() {
			fs.renameSync(path.join(directory, 'readme.md'), path.join(directory, 'README.md'));
			if (!fs.existsSync(path.join(directory, 'readme.md'))) {
				fs.symlinkSync('README.md', path.join(directory, 'readme.md'));
			}
		}

		function addToReadme() {
			list.addBookmark({ ...ref('readme.md'), group: list.activeGroup.id, line: 10, column: 0, label: 'L10', lineText: 'L10' });
		}

		setup(() => {
			close();
			connect({ folders: [], groups: [], bookmarks: [] }, undefined, () => true);
			write(text(), 'readme.md');
			commit();
			addToReadme();
		});

		test('the bookmark takes over the new name', async () => {
			await checks.checkAll();
			rename();
			await checks.checkAll();
			assert.strictEqual(state(), 'L10:10 README.md');
			assert.strictEqual(list.getTrackedFile(ref('readme.md')), undefined);
			assert.ok(list.getTrackedFile(ref('README.md')) !== undefined);
		});

		test('the file is changed too', async () => {
			await checks.checkAll();
			rename();
			write(text([3, 'x\ny\nL3']), 'README.md');
			await checks.checkAll();
			assert.strictEqual(state(), 'L10:12 README.md');
		});

		test('both names find the bookmark before the check, and edits move it after it', async () => {
			let editor = await open('readme.md');
			await checks.checkAll();
			rename();
			let locate = (name: string) => folders.locate(vscode.Uri.file(path.join(directory, name)));
			assert.deepStrictEqual(locate('README.md'), ref('readme.md'));
			await checks.checkAll();
			assert.deepStrictEqual(locate('readme.md'), ref('README.md'));
			await editor.edit(edit => edit.insert(new vscode.Position(0, 0), 'new\n'));
			await until('L10:11 README.md');
		});

		test('renaming in VS Code', async () => {
			await checks.checkAll();
			let edit = new vscode.WorkspaceEdit();
			edit.renameFile(
				vscode.Uri.file(path.join(directory, 'readme.md')), vscode.Uri.file(path.join(directory, 'README.md'))
			);
			await vscode.workspace.applyEdit(edit);
			await until('L10:10 README.md');
		});
	});

	test('a link to a file with another name keeps its own', async () => {
		close();
		connect({ folders: [], groups: [], bookmarks: [] }, undefined, () => true);
		write(text(), 'target.md');
		fs.symlinkSync('target.md', path.join(directory, 'readme.md'));
		list.addBookmark({ ...ref('readme.md'), group: list.activeGroup.id, line: 10, column: 0, label: 'L10', lineText: 'L10' });
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:10 readme.md');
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
			list.forgetPlacements([first.id]);
			list.setPosition(first.id, { line: 5, lineText: 'L5' });
		});
		await untilRecorded();
		assert.strictEqual(state(), 'L10:5 L20:20');
		commit(text([0, 'x\nL0'], [30, undefined]));
		await until('L10:6 L20:21');
		await new Promise(resolve => setTimeout(resolve, 1000));
		assert.strictEqual(state(), 'L10:6 L20:21');
	});

	test('an import during a check', async () => {
		let gate = connectWithGate();
		commit(text());
		add(10);
		await untilRecorded();
		gate.close();
		let running = checks.check(ref(), true);
		await gate.untilWaiting();
		list.change('import', () => addWith(20, 'L25', 'L25'));
		await sleep(700);
		gate.open();
		await running;
		await until('L10:10 L25:25');
	});

	test('a file that is deleted during a check, and restored', async () => {
		let gate = connectWithGate();
		commit(text());
		add(10);
		await untilRecorded();
		gate.close();
		let running = checks.check(ref(), true);
		await gate.untilWaiting();
		deleteFile();
		gate.open();
		await running;
		assert.strictEqual(state(), 'L10:10z');
		write(text());
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:10');
	});

	test('a file that is deleted right after an outside change, and restored', async () => {
		commit(text());
		let { document } = await open();
		add(10);
		await untilRecorded();
		let changed = text([9, 'x'], [11, 'y']);
		write(changed);
		for (let i = 0; i < 250 && document.lineAt(9).text !== 'x'; i++) {
			await sleep(20);
		}
		await sleep(100); // until the change is no longer held back
		deleteFile();
		await sleep(1000);
		assert.strictEqual(state(), 'L10:10z');
		write(changed);
		await checks.checkAll();
		assert.strictEqual(state(), 'L10:10');
	});

	test('a file that is found missing while an outside change is held back', async () => {
		close();
		connect({ folders: [], groups: [], bookmarks: [] }, { getGit: async () => undefined });
		write(text());
		let { document } = await open();
		add(10);
		await untilRecorded();
		let changed = new Promise<void>(resolve => {
			let subscription = vscode.workspace.onDidChangeTextDocument(event => {
				if (event.document === document && event.contentChanges.length > 0) {
					subscription.dispose();
					resolve();
				}
			});
		});
		write(text([9, 'x']));
		await changed;
		fs.unlinkSync(path.join(directory, 'a.txt'));
		await checks.fileIsMissing(ref());
		await sleep(1000);
		assert.strictEqual(state(), 'L10:10z');
	});

	test('a line at the end is removed by an outside change during a check that had nothing to place', async () => {
		let isGateClosed = false;
		let waiting = 0;
		close();
		connect({ folders: [], groups: [], bookmarks: [] }, {
			getGit: async () => {
				waiting++;
				while (isGateClosed) {
					await sleep(20);
				}
				return undefined;
			}
		});
		write(text());
		let { document } = await open();
		add(5, 38);
		await untilRecorded();
		isGateClosed = true;
		waiting = 0;
		let running = checks.check(ref(), true);
		for (let i = 0; i < 100 && waiting === 0; i++) {
			await sleep(20);
		}
		assert.ok(waiting > 0);
		write(['new', 'new', ...lines.slice(0, 20)].join('\n'));
		for (let i = 0; i < 100 && document.lineAt(0).text !== 'new'; i++) {
			await sleep(20);
		}
		assert.strictEqual(document.lineAt(0).text, 'new');
		isGateClosed = false;
		await running;
		await until('L5:7 L38:38z');
	});

	test('a bookmark added or moved during a check is recorded', async () => {
		let gate = connectWithGate();
		commit(text());
		add(10, 20);
		await untilRecorded();
		gate.close();
		let running = checks.check(ref(), true);
		await gate.untilWaiting();
		add(25);
		let { id } = list.bookmarks[0];
		list.change('user', () => {
			list.forgetPlacements([id]);
			list.setPosition(id, { line: 5, lineText: 'L5' });
		});
		gate.open();
		await running;
		await sleep(1500);
		let confirmed = list.getTrackedFile(ref())?.placements.filter(placement => placement.confirmed).map(({ line }) => line) ?? [];
		assert.deepStrictEqual(confirmed.sort((a, b) => Number(a) - Number(b)), [5, 20, 25]);
	});

	test('typing right after adding a bookmark doesn\'t cancel the check', async () => {
		commit(text());
		let editor = await open();
		add(10);
		assert.ok(await editor.edit(edit => edit.insert(new vscode.Position(0, 0), 'x')));
		await sleep(1500);
		assert.strictEqual(state(), 'L10:10');
		assert.notStrictEqual(list.getTrackedFile(ref()), undefined);
	});

	test('another outside change just before the bookmarks are placed', async () => {
		let access = new GitAccess(settings);
		let beforeAnswer: (() => Promise<void>) | undefined;
		close();
		connect({ folders: [], groups: [], bookmarks: [] }, {
			getGit: async () => {
				let git = await access.getGit();
				return git && Object.assign(Object.create(git) as Git, {
					diffFile: async (...args: Parameters<Git['diffFile']>) => {
						let answer = await git.diffFile(...args);
						let wait = beforeAnswer;
						beforeAnswer = undefined;
						await wait?.();
						return answer;
					}
				});
			}
		});
		commit(text());
		await open();
		add(25);
		await untilRecorded();
		let textWhenPlaced: string | undefined;
		beforeAnswer = () => new Promise(resolve => {
			let subscription = vscode.workspace.onDidChangeTextDocument(() => {
				subscription.dispose();
				let placed = list.onDidChange(() => {
					let [{ line, uncertain, lineText }] = list.bookmarks;
					if (!uncertain) {
						placed.dispose();
						textWhenPlaced = line + ' ' + lineText;
					}
				});
				resolve();
			});
			write('new\nnew\n' + text([24, 'x'], [26, 'y']));
		});
		write(text([24, 'x'], [26, 'y']));
		await until('L25:27');
		assert.strictEqual(textWhenPlaced, '27 L25');
		assert.strictEqual(list.bookmarks[0].lineText, 'L25');
	});

	test('the empty line after the last line break, which git doesn\'t know', async () => {
		commit(text());
		addWith(40, 'end', '');
		await untilRecorded();
		commit('p\nq\n' + text().trimEnd());
		await checks.checkAll();
		assert.strictEqual(state(), 'end:41?');
	});

	test('a blank line that is moved during a check', async () => {
		let gate = connectWithGate();
		commit(text([10, '']));
		let editor = await open();
		addWith(10, 'blank', '');
		await untilRecorded();
		gate.close();
		write(text([9, 'x'], [10, ''], [11, 'yy']));
		await until('blank:10?');
		await gate.untilWaiting();
		// as "Move Line Down" does it
		assert.ok(await editor.edit(edit => {
			edit.insert(new vscode.Position(10, 0), 'yy\n');
			edit.delete(new vscode.Range(10, 0, 11, 2));
		}));
		assert.strictEqual(editor.document.lineAt(10).text, 'yy');
		gate.open();
		await until('blank:11');
	});

	suite('links that lead out of the folders', () => {
		let outside: string;

		setup(() => {
			outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-outside-'));
			fs.writeFileSync(path.join(outside, 'x.txt'), 'SECRET\n'.repeat(40));
		});

		teardown(async () => {
			await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
			await removeFolder(outside);
		});

		function replaceByLink() {
			fs.unlinkSync(path.join(directory, 'a.txt'));
			fs.symlinkSync(path.join(outside, 'x.txt'), path.join(directory, 'a.txt'));
		}

		// as after a start, with one bookmark that has no text and one that has
		function load() {
			let { id: folder } = list.folders.find(({ name }) => name === 'other') ?? assert.fail();
			let [group] = list.groups;
			let bookmark = { ...ref(), folder, group: group.id, column: 0, state: 'placed', uncertain: false } as const;
			let data: ListData = {
				folders: list.folders, groups: [group], bookmarks: [
					{ ...bookmark, id: 'a', line: 3, label: 'a' }, { ...bookmark, id: 'b', line: 5, label: 'b', lineText: 'L5' }
				]
			};
			close();
			connect(data);
		}

		let hasSecret = () => JSON.stringify(list.getData()).includes('SECRET');

		test('bookmarks of an open file are left alone', async () => {
			write(text());
			replaceByLink();
			load();
			let editor = await open();
			await checks.check(ref());
			assert.deepStrictEqual([state(), hasSecret()], ['a:3 b:5', false]);
			await editor.edit(edit => {
				edit.insert(new vscode.Position(0, 0), 'new\n');
				edit.insert(new vscode.Position(3, 0), 'x');
			});
			await editor.document.save();
			await sleep(700);
			assert.deepStrictEqual([state(), hasSecret()], ['a:3 b:5', false]);
		});

		test('an open file is replaced by a link, and is a normal one again later', async () => {
			write(text());
			load();
			await open();
			await checks.check(ref());
			assert.strictEqual(state(), 'a:3 b:5');
			replaceByLink();
			let document = vscode.window.activeTextEditor?.document ?? assert.fail();
			for (let i = 0; i < 80 && !document.getText().includes('SECRET'); i++) {
				await sleep(100);
			}
			assert.ok(document.getText().includes('SECRET'));
			await sleep(1000);
			assert.deepStrictEqual([state(), hasSecret()], ['a:3 b:5', false]);

			fs.unlinkSync(path.join(directory, 'a.txt'));
			write('new\n' + text());
			await until('a:4 b:6');
		});

		test('git isn\'t used for a file outside, even if it is missing', async () => {
			let used = 0;
			fs.symlinkSync(outside, path.join(directory, 'link'));
			execFileSync('git', ['init', '-q'], { cwd: outside });
			close();
			let access = new GitAccess(settings);
			connect({ folders: [], groups: [], bookmarks: [] }, {
				getGit: async () => {
					let git = await access.getGit() ?? assert.fail();
					return new Proxy(git, {
						get: (target, name) => {
							let member = Reflect.get(target, name);
							return typeof member !== 'function' ? member : (...args: Array<unknown>) => {
								used++;
								return member.apply(target, args);
							};
						}
					});
				}
			});
			list.addBookmark({
				...ref('link/none.txt'), group: list.activeGroup.id, line: 0, column: 0, label: 'x', lineText: 'x'
			});
			let id = 'a'.repeat(40);
			list.setTrackedFile({
				...ref('link/none.txt'), versions: [{ id: 1, blob: id, commit: id, path: ref('link/none.txt').path }],
				placements: [{ bookmark: list.bookmarks[0].id, version: 1, line: 0, confirmed: true }]
			});
			await checks.checkAll();
			await checks.fileIsMissing(ref('link/none.txt'));
			assert.strictEqual(used, 0);
		});
	});
});
