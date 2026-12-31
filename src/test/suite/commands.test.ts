import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { BookmarkList } from '../../core/bookmark_list';
import { ChangeTracker } from '../../core/change_tracker';
import { Bookmark, FileRef, maxBookmarks, maxGroups, normalizeLineText } from '../../core/model';
import { EditEvents } from '../../edit_events';
import { FileChecks } from '../../file_checks';
import { GitAccess } from '../../git_access';
import { OpenedWorkspace } from '../../open_workspace';
import { Commands, CommandServices } from '../../ui/commands';
import { Exporter } from '../../ui/exporter';
import { Navigator } from '../../ui/navigator';
import { Pickers } from '../../ui/pickers';
import { escapeIcons } from '../../ui/presentation';
import { Prompts } from '../../ui/prompts';
import { Settings } from '../../ui/settings';
import { WorkspaceFolders } from '../../workspace_folders';
import { removeFolder } from './remove';

const replaced = ['showInformationMessage', 'showWarningMessage', 'showErrorMessage', 'showInputBox', 'showQuickPick'];

// Uses real files and editors, but a bookmark list of its own, and answers the popups itself.
suite('Commands', function () {
	this.timeout(30000);

	const icon = { shape: 'bookmark', color: '00ddddff', unicodeMarker: '' } as const;
	const lines = [...Array(20).keys()].map(i => 'L' + i);
	const link = '[x](command:y)';

	let window = vscode.window as unknown as { [name: string]: (...args: Array<any>) => Promise<unknown> };
	let originals: typeof window;
	let messages: Array<string>;
	let input: () => Promise<string | undefined>;
	let directory: string; // in the folder "other"
	let settings: Settings;
	let list: BookmarkList;
	let folders: WorkspaceFolders;
	let checks: FileChecks;
	let navigator: Navigator;
	let parts: Array<{ dispose: () => void }>;
	let commands: Map<string, (...args: Array<unknown>) => unknown>;

	setup(() => {
		let folder = (vscode.workspace.workspaceFolders ?? []).find(({ name }) => name === 'other')?.uri ?? assert.fail();
		directory = fs.mkdtempSync(path.join(folder.fsPath, 'commands-'));
		messages = [];
		input = async () => undefined;
		originals = Object.fromEntries(replaced.map(name => [name, window[name]]));
		for (let name of replaced.slice(0, 3)) {
			window[name] = async text => { messages.push(text); };
		}
		window.showInputBox = () => input();

		settings = new Settings();
		list = new BookmarkList({ folders: [], groups: [], bookmarks: [] }, { name: 'default', ...icon });
		folders = new WorkspaceFolders(list);
		let tracker = new ChangeTracker(list);
		checks = new FileChecks(list, tracker, folders, new GitAccess(settings), () => edits.flush());
		let edits: EditEvents = new EditEvents(tracker, folders, checks, () => { });
		navigator = new Navigator(list, folders, edits, checks);
		let services = {
			list, folders, tracker, edits, checks, navigator, settings, pickers: new Pickers(list, navigator)
		} as Partial<CommandServices> as CommandServices;

		// the extension itself has registered them already
		commands = new Map();
		let { registerCommand } = vscode.commands;
		try {
			vscode.commands.registerCommand = (name: string, run: (...args: Array<unknown>) => unknown) => {
				commands.set(name.split('.')[1], run);
				return { dispose: () => { } };
			};
			parts = [new Commands(services).register(), edits, checks, tracker, folders, settings];
		} finally {
			vscode.commands.registerCommand = registerCommand;
		}
	});

	teardown(async () => {
		Object.assign(window, originals);
		parts.forEach(part => part.dispose());
		await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await removeFolder(directory);
	});

	async function run(command: string, bookmark?: Bookmark) {
		await (commands.get(command) ?? assert.fail(command))(bookmark && { kind: 'bookmark', bookmark: bookmark.id });
	}

	function write(name: string, content: ReadonlyArray<string> = lines) {
		fs.writeFileSync(path.join(directory, name), content.join('\n'));
	}

	function open(name: string): Thenable<vscode.TextEditor> {
		return vscode.window.showTextDocument(vscode.Uri.file(path.join(directory, name)), { preview: false });
	}

	function ref(name: string): FileRef {
		return folders.locate(vscode.Uri.file(path.join(directory, name))) ?? assert.fail();
	}

	function add(name: string, line: number): Bookmark {
		return list.addBookmark({
			...ref(name), group: list.activeGroup.id, line, column: 0, label: undefined, lineText: 'L' + line
		});
	}

	function describe(): string {
		return list.bookmarks.map(({ path, line, label, lineText, state, uncertain }) =>
			`${path.split('/').pop()}:${line}${uncertain ? '?' : ''}${state === 'dormant' ? 'z' : ''} ${label ?? '-'} ${lineText}`
		).join(', ');
	}

	function place(): string {
		let editor = vscode.window.activeTextEditor ?? assert.fail();
		return `${path.basename(editor.document.fileName)}:${editor.selection.start.line}`;
	}

	suite('adding with a label while the file changes', () => {
		async function addWhile(line: number, change: (editor: vscode.TextEditor) => unknown, content = lines) {
			write('a.txt', content);
			let editor = await open('a.txt');
			editor.selection = new vscode.Selection(line, 0, line, 0);
			input = async () => {
				await change(editor);
				return 'x';
			};
			await run('toggleLabeledBookmark');
		}

		let insert = (line: number, text: string) => (editor: vscode.TextEditor) =>
			editor.edit(edit => edit.insert(new vscode.Position(line, 0), text));

		test('the line has moved', async () => {
			await addWhile(5, insert(0, 'new\nnew\n'));
			assert.strictEqual(describe(), 'a.txt:7 x L5');
		});

		test('the line is still there, and others have the same text', async () => {
			await addWhile(5, insert(8, 'L5\n'));
			assert.strictEqual(describe(), 'a.txt:5 x L5');
		});

		test('several lines could be the one', async () => {
			await addWhile(5, insert(0, 'new\n'), [...lines, 'L5']);
			assert.strictEqual(describe(), 'a.txt:5? x L5');
			assert.strictEqual(list.bookmarks[0].presentLineText, 'L4');
		});

		test('the line is gone, and the file has become too short', async () => {
			await addWhile(15, editor => editor.edit(edit => edit.delete(new vscode.Range(9, 2, 19, 3))));
			assert.strictEqual(describe(), 'a.txt:9? x L15');
		});

		test('the file is gone', async () => {
			await addWhile(5, async () => {
				let edit = new vscode.WorkspaceEdit();
				edit.deleteFile(vscode.Uri.file(path.join(directory, 'a.txt')));
				await vscode.workspace.applyEdit(edit);
			});
			assert.strictEqual(describe(), '');
			assert.match(messages.join(), /a\.txt is not available any more/);
		});

		test('the folder is gone', async () => {
			await addWhile(5, () => list.setOpenFolders(list.folders.filter(({ name }) => name !== 'other')));
			assert.strictEqual(describe(), '');
			assert.match(messages.join(), /a\.txt is not available any more/);
		});
	});

	suite('the file changes while it is checked', () => {
		async function runWhile(command: string, text: string, bookmark?: Bookmark, content = lines) {
			write('a.txt', content);
			let editor = await open('a.txt');
			editor.selection = new vscode.Selection(5, 0, 5, 0);
			let checkFile = folders.checkFile.bind(folders);
			folders.checkFile = async file => {
				folders.checkFile = checkFile;
				let check = await checkFile(file);
				await editor.edit(edit => edit.insert(new vscode.Position(0, 0), text));
				return check;
			};
			await run(command, bookmark);
		}

		test('adding', async () => {
			await runWhile('toggleBookmark', 'new\nnew\n');
			assert.strictEqual(describe(), 'a.txt:7 - L5');
		});

		test('adding, if several lines could be the one', async () => {
			await runWhile('toggleBookmark', 'new\n', undefined, [...lines, 'L5']);
			assert.strictEqual(describe(), 'a.txt:5? - L5');
		});

		test('a bookmark on another line is not removed instead', async () => {
			add('a.txt', 4);
			await runWhile('toggleBookmark', 'new\n', undefined, [...lines, 'L5']);
			assert.strictEqual(describe(), 'a.txt:5 - L4');
		});

		test('moving', async () => {
			await runWhile('moveTreeItemToCursor', 'new\nnew\n', add('a.txt', 1));
			assert.strictEqual(describe(), 'a.txt:7 - L5');
		});
	});

	test('a position that changes while it is confirmed is only shown', async () => {
		write('a.txt', lines.map((line, i) => i === 8 || i === 15 ? 'L5' : line === 'L5' ? 'other' : line));
		// as if it was there at the start
		let bookmark = list.change('tracking', () => add('a.txt', 5));
		list.change('tracking', () => list.setPosition(bookmark.id, { uncertain: true }));
		await run('confirmTreeItemPosition', bookmark);
		assert.strictEqual(describe(), 'a.txt:8? - L5');
		assert.strictEqual(place(), 'a.txt:8');
		assert.strictEqual(messages.length, 1);
		await run('confirmTreeItemPosition', bookmark);
		assert.strictEqual(describe(), 'a.txt:8 - L5');
		assert.strictEqual(messages.length, 1);
	});

	test('a file behind a link that leads outside can\'t get more bookmarks', async () => {
		let outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-outside-'));
		try {
			fs.writeFileSync(path.join(outside, 'x.txt'), lines.join('\n'));
			fs.symlinkSync(path.join(outside, 'x.txt'), path.join(directory, 'link.txt'));
			write('a.txt');
			add('link.txt', 3);
			let other = add('a.txt', 1);
			let editor = await open('link.txt');
			editor.selection = new vscode.Selection(5, 0, 5, 0);
			input = async () => 'x';
			for (let command of ['toggleBookmark', 'toggleLabeledBookmark', 'moveTreeItemToCursor']) {
				await run(command, other);
				assert.strictEqual(describe(), 'a.txt:1 - L1, link.txt:3 - L3', command);
				assert.match(messages.splice(0).join(), /leads out of the open folders/);
			}
			editor.selection = new vscode.Selection(3, 0, 3, 0);
			await run('toggleBookmark');
			assert.strictEqual(describe(), 'a.txt:1 - L1');
			assert.deepStrictEqual(messages, []);
		} finally {
			await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
			await removeFolder(outside);
		}
	});

	test('next and previous pass over files that can\'t be opened, and stop after one round', async () => {
		write('a.txt');
		write('b.bin', ['\0\0\0']);
		write('c.txt');
		add('a.txt', 2);
		add('b.bin', 0);
		add('b.bin', 1);
		add('c.txt', 4);
		await open('a.txt');
		await run('navigateToNextBookmark');
		await run('navigateToNextBookmark');
		assert.strictEqual(place(), 'c.txt:4');
		assert.strictEqual(messages.length, 1);
		assert.match(messages[0], /b\.bin can't be opened/);
		await run('navigateToPreviousBookmark');
		assert.strictEqual(place(), 'a.txt:2');
		assert.strictEqual(messages.length, 2);

		list.deleteBookmarks(list.bookmarks.filter(({ path }) => path.endsWith('.txt')).map(({ id }) => id));
		await run('navigateToNextBookmark');
		assert.strictEqual(place(), 'a.txt:2');
		assert.strictEqual(messages.length, 3);
	});

	test('the message after a file was renamed and the line removed', async () => {
		let git = (...args: Array<string>) => execFileSync(
			'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: directory }
		);
		git('init', '-q');
		write('a.txt');
		git('add', '-A');
		git('commit', '-q', '-m', 'x');
		let { id } = add('a.txt', 5);
		await checks.check(ref('a.txt'), true);
		git('mv', 'a.txt', 'b.txt');
		write('b.txt', lines.filter(line => line !== 'L5'));
		git('commit', '-q', '-a', '-m', 'y');
		await navigator.goTo(id, { preview: true });
		assert.strictEqual(describe(), 'b.txt:5z - L5');
		assert.strictEqual(messages.length, 1);
		assert.match(messages[0], /line was removed from .*b\.txt/);
	});

	suite('another character as the icon', () => {
		let box: vscode.InputBoxOptions | undefined;

		// Chooses "Other character…" and types the text, which is only accepted if the box has no objection.
		async function choose(text: string | undefined, meanwhile = () => { }): Promise<unknown> {
			let problem: unknown;
			box = undefined;
			window.showQuickPick = async items => items.find(({ label }: vscode.QuickPickItem) => label === 'Other character…');
			window.showInputBox = async options => {
				box = options;
				meanwhile();
				problem = text === undefined ? undefined : await box?.validateInput?.(text);
				return problem === undefined ? text : undefined;
			};
			await run('setGroupIconShape');
			return problem;
		}

		function shape(): string {
			return `${list.activeGroup.shape} ${list.activeGroup.unicodeMarker}`;
		}

		test('is used as it was typed, and offered the next time', async () => {
			for (let [text, marker] of [['é', 'é'], [' 👍🏽 ', '👍🏽'], ['🇭🇺', '🇭🇺'], ['👩‍💻', '👩‍💻'], ['🏴󠁧󠁢󠁥󠁮󠁧󠁿', '🏴󠁧󠁢󠁥󠁮󠁧󠁿']]) {
				let before = list.activeGroup.unicodeMarker;
				assert.strictEqual(await choose(text), undefined);
				assert.strictEqual(shape(), 'unicode ' + marker);
				assert.strictEqual(list.activeGroup.color, icon.color);
				assert.strictEqual(box?.value, before);
			}
		});

		test('nothing changes if the box is closed or the text can\'t be used', async () => {
			await choose(undefined);
			assert.ok(box !== undefined);
			for (let [text, problem] of [[' ', /can be seen/], ['ab', /only one character/], ['👨🏽‍👩🏽‍👧🏽‍👦🏽', /too long/]] as const) {
				assert.match(String(await choose(text)), problem);
			}
			assert.strictEqual(shape(), 'bookmark ');
		});

		test('the group is deleted while the box is open', async () => {
			list.setActiveGroup(list.addGroup('other', icon).id);
			await choose('🦊', () => list.deleteGroup(list.activeGroup.id, { name: 'default', ...icon }));
			assert.ok(box !== undefined);
			assert.strictEqual(list.groups.length, 1);
			assert.strictEqual(shape(), 'bookmark ');
		});
	});

	suite('adding many at once', () => {
		let answer: (() => Promise<string | undefined>) | undefined;
		let questions: Array<string>;

		setup(() => {
			questions = [];
			answer = undefined;
			window.showWarningMessage = async (text, options) => {
				(options?.modal ? questions : messages).push(text);
				return options?.modal ? answer?.() : undefined;
			};
		});

		function limitTo(confirmAddingMoreThan: number) {
			settings.values = { ...settings.values, confirmAddingMoreThan };
		}

		async function openWithCursors(count: number): Promise<vscode.TextEditor> {
			write('a.txt');
			let editor = await open('a.txt');
			editor.selections = [...Array(count).keys()].map(line => new vscode.Selection(line, 0, line, 0));
			return editor;
		}

		test('is only done after a confirmation', async () => {
			limitTo(3);
			await openWithCursors(4);
			input = async () => 'x';
			for (let command of ['toggleBookmark', 'toggleLabeledBookmark']) {
				await run(command);
				assert.deepStrictEqual([questions.splice(0), list.bookmarks.length], [['Add 4 bookmarks?'], 0], command);
			}
			answer = async () => 'Add';
			await run('toggleBookmark');
			assert.strictEqual(list.bookmarks.length, 4);
			await run('toggleBookmark');
			assert.strictEqual(list.bookmarks.length, 0, 'removing');
			await run('toggleLabeledBookmark');
			assert.strictEqual(list.bookmarks.length, 4);
			assert.strictEqual(questions.length, 2);
		});

		test('no question up to the number, or if it is 0', async () => {
			for (let [limit, count] of [[3, 3], [0, 20]]) {
				limitTo(limit);
				await openWithCursors(count);
				await run('toggleBookmark');
				assert.strictEqual(list.bookmarks.length, count);
				await run('toggleBookmark');
			}
			assert.deepStrictEqual(questions, []);
		});

		test('the file changes while the question is open', async () => {
			limitTo(1);
			let editor = await openWithCursors(2);
			answer = async () => {
				await editor.edit(edit => edit.insert(new vscode.Position(0, 0), 'new\n'));
				return 'Add';
			};
			await run('toggleBookmark');
			assert.strictEqual(describe(), 'a.txt:1 - L0, a.txt:2 - L1');
		});

		test('nothing is added above the limits', async () => {
			await openWithCursors(2);
			list.change('user', () => {
				for (let i = 0; i < maxBookmarks - 1; i++) {
					add('b.txt', i);
				}
				for (let i = list.groups.length; i < maxGroups; i++) {
					list.addGroup('g' + i, icon);
				}
			});
			input = async () => 'x';
			await run('toggleBookmark');
			await run('toggleLabeledBookmark');
			input = async () => '@@new';
			await run('toggleLabeledBookmark');
			input = async () => 'new';
			await run('addGroup');
			assert.deepStrictEqual(messages.map(text => /at most (\d+ \w+)/.exec(text)?.[1]), [
				'5000 bookmarks', '5000 bookmarks', '500 groups', '500 groups'
			]);
			assert.deepStrictEqual([list.bookmarks.length, list.groups.length], [maxBookmarks - 1, maxGroups]);
			input = async () => 'g7';
			await run('addGroup');
			assert.strictEqual(list.activeGroup.name, 'g7');
		});
	});

	suite('names that look like icons', () => {
		const name = '$(heart)';
		const escaped = '\\$(heart)';

		test('only what VS Code takes for an icon is escaped', () => {
			for (let text of ['$(heart)', '$(sync~spin)', '$(A-1)']) {
				assert.strictEqual(escapeIcons(`a ${text} b`), `a \\${text} b`);
			}
			for (let text of ['$(a~1)', '$()', '$(a b)', '$x', '(x)']) {
				assert.strictEqual(escapeIcons(text), text);
			}
		});

		test('the message that a group has no bookmarks', async () => {
			let shown: Array<string> = [];
			let original = vscode.window.setStatusBarMessage;
			let target = vscode.window as unknown as { setStatusBarMessage: (text: string) => vscode.Disposable };
			target.setStatusBarMessage = text => {
				shown.push(text);
				return { dispose: () => { } };
			};
			try {
				list.setActiveGroup(list.addGroup(name, icon).id);
				await navigator.step('active group', 'next');
			} finally {
				vscode.window.setStatusBarMessage = original;
			}
			assert.deepStrictEqual(shown, [`No bookmarks of group "${escaped}"`]);
		});

		test('folders to choose from', async () => {
			let picks: Array<Array<vscode.QuickPickItem>> = [];
			window.showQuickPick = async items => { picks.push(items); };
			let choose = async (text: string, ...buttons: Array<unknown>) =>
				buttons.find(button => button === 'Copy Bookmarks' || button === 'Move to Another Folder…');
			window.showInformationMessage = choose;
			window.showWarningMessage = choose;
			let folder = { id: 'gone', name: 'gone', uri: 'file:///gone' };
			let data = {
				folders: [folder],
				groups: [{ id: 'g', name: 'default', ...icon }],
				bookmarks: [{
					id: 'b', group: 'g', folder: 'gone', path: 'a.txt', line: 0, column: 0,
					state: 'placed' as const, uncertain: false
				}],
			};
			let gone = new BookmarkList(data, { name: 'default', ...icon });
			gone.setOpenFolders([{ id: 'open', name, uri: 'file:///' + name }]);
			let offer = { from: 'folder', name, data };
			let prompts = new Prompts({
				list: gone, carryOver: [offer, offer], damaged: 'no', skipped: 0, ownCopies: [],
				storage: { startSavingLineText: async () => { } },
			} as unknown as OpenedWorkspace, settings, undefined as unknown as Exporter);
			parts.push(prompts);
			prompts.start();
			await new Promise(resolve => setTimeout(resolve, 50));
			assert.strictEqual(picks.length, 2);
			let [copies, targets] = picks;
			assert.deepStrictEqual(copies.map(({ label }) => label), [escaped, escaped]);
			assert.deepStrictEqual([targets[0].label, targets[0].description], [escaped, '/' + escaped]);
		});
	});

	suite('names that look like links', () => {
		// what VS Code turns into a link
		let isLink = (text: string) => /\[([^\]]+)\]\(((?:https?:\/\/|command:|file:)[^)\s]+)(?: (["'])(.+?)(\3))?\)/i.test(text);

		test('groups and files', async () => {
			write(link, ['\0\0\0']);
			write('a.txt');
			list.setActiveGroup(list.addGroup(link, icon).id);
			let editor = await open('a.txt');
			editor.selection = new vscode.Selection(4, 0, 4, 0);
			input = async () => {
				list.setLabel(add('a.txt', 4).id, 'x');
				return 'x';
			};
			await run('toggleLabeledBookmark');
			let { id } = add(link, 0);
			await navigator.goTo(id, { preview: true });
			await navigator.step('active group', 'next');
			fs.unlinkSync(path.join(directory, link));
			await run('confirmTreeItemPosition', list.getBookmark(id));
			await navigator.goTo(id, { preview: true });
			assert.strictEqual(messages.length, 5);
			assert.ok(messages.every(message => message.includes('command:y') && !isLink(message)), messages.join('\n'));
		});

		test('folders and copies', async () => {
			let folder = { id: 'gone', name: link, uri: 'file:///gone' };
			let gone = new BookmarkList({
				folders: [folder],
				groups: [{ id: 'g', name: 'default', ...icon }],
				bookmarks: [{
					id: 'b', group: 'g', folder: 'gone', path: 'a.txt', line: 0, column: 0, state: 'placed', uncertain: false
				}],
			}, { name: 'default', ...icon });
			let data = gone.getData();
			gone.setOpenFolders([{ id: 'open', name: link, uri: 'file:///open' }]);
			for (let count of [1, 2]) {
				let carryOver = Array.from({ length: count }, () => ({ from: 'folder', name: link, data }));
				window.showInformationMessage = async (text, ...buttons) => {
					messages.push(text);
					return buttons.find(button => button === 'Start Empty');
				};
				let prompts = new Prompts({
					list: gone, carryOver, damaged: 'no', skipped: 0,
					ownCopies: [{ fileName: 'x', data }],
					storage: { carryOverAnswered: () => { }, startSavingLineText: async () => { } },
				} as unknown as OpenedWorkspace, settings, undefined as unknown as Exporter);
				parts.push(prompts);
				prompts.start();
				await new Promise(resolve => setTimeout(resolve, 50));
			}
			assert.strictEqual(messages.length, 8);
			assert.ok(messages.every(message => message.includes('command:y') && !isLink(message)), messages.join('\n'));
		});
	});
});
