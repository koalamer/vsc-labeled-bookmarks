import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { focusEditor } from './focus';
import { removeFolder } from './remove';

interface SavedBookmark {
	id: string;
	path: string;
	line: number;
	label?: string;
	lineText?: string;
	group: string;
	state: string;
}

// Runs in an actual VSCode instance, and uses the extension only through its commands.
suite('Extension Test Suite', function () {
	this.timeout(20000);

	let folder: vscode.Uri;
	let editor: vscode.TextEditor;

	function run(command: string, ...args: Array<unknown>) {
		return vscode.commands.executeCommand('vsc-labeled-bookmarks.' + command, ...args);
	}

	function sleep(milliseconds: number) {
		return new Promise(resolve => setTimeout(resolve, milliseconds));
	}

	async function openFile(name: string, lineCount: number = 500): Promise<vscode.TextEditor> {
		let uri = vscode.Uri.joinPath(folder, name);
		fs.writeFileSync(uri.fsPath, Array.from({ length: lineCount }, (_, i) => 'line ' + i).join('\n'));
		return vscode.window.showTextDocument(uri, { preview: false });
	}

	async function goTo(...lines: Array<number>) {
		editor.selections = lines.map(line => new vscode.Selection(line, 0, line, 0));
		editor.revealRange(editor.selection);
		await sleep(100);
	}

	async function stepFrom(line: number, command: string): Promise<number> {
		await goTo(line);
		await run(command);
		await sleep(300);
		return vscode.window.activeTextEditor?.selection.start.line ?? -1;
	}

	// The file is in a folder whose name isn't known here.
	function readSaved(): { groups: Array<{ id: string, name: string }>, bookmarks: Array<SavedBookmark> } {
		let storage = path.join(process.env.LBM_USER_DATA_DIR ?? '', 'User', 'workspaceStorage');
		let files = fs.readdirSync(storage)
			.map(name => path.join(storage, name, 'koalamer.labeled-bookmarks', 'bookmarks.json'))
			.filter(file => fs.existsSync(file));
		return files.length === 0 ? { groups: [], bookmarks: [] } : JSON.parse(fs.readFileSync(files[0], 'utf8'));
	}

	// Commands don't wait until everything is saved, which can take a second on Windows if another program uses the file.
	// Tracking is saved after a delay.
	async function assertSaved(expected: Array<unknown>, describe: (bookmark: SavedBookmark) => unknown) {
		let actual: Array<unknown> = [];
		for (let i = 0; i < 30; i++) {
			actual = readSaved().bookmarks.map(describe).sort();
			if (JSON.stringify(actual) === JSON.stringify(expected)) {
				return;
			}
			await sleep(100);
		}
		assert.deepStrictEqual(actual, expected);
	}

	async function acceptInput(command: Thenable<unknown>) {
		await sleep(500);
		await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
		await command;
	}

	suiteSetup(async () => {
		await vscode.extensions.getExtension('koalamer.labeled-bookmarks')?.activate();
		folder = (vscode.workspace.workspaceFolders ?? []).find(({ name }) => name === 'other')?.uri ?? assert.fail();
	});

	setup(async () => {
		editor = await openFile('test.txt');
	});

	teardown(async () => {
		// not by deleting the text, as reverting the file would bring them back
		// The last ones may not be saved yet, so this goes on until there are none for a while.
		for (let i = 0, empty = 0; i < 50 && empty < 3; i++) {
			let { bookmarks } = readSaved();
			for (let { id } of bookmarks) {
				await run('deleteTreeItem', { kind: 'bookmark', bookmark: id });
			}
			empty = bookmarks.length === 0 ? empty + 1 : 0;
			await sleep(100);
		}
		await assertSaved([], ({ line }) => line);
		await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
	});

	test('every command and shortcut is registered', async () => {
		let { commands, keybindings } = vscode.extensions.getExtension('koalamer.labeled-bookmarks')?.packageJSON.contributes;
		let registered = await vscode.commands.getCommands();
		for (let { command } of [...commands, ...keybindings]) {
			assert.ok(registered.includes(command), command);
		}
	});

	test('a bookmark follows its line, and navigation puts it in the center', async () => {
		await goTo(300);
		await run('toggleBookmark');

		await editor.edit(edit => {
			edit.insert(new vscode.Position(10, 0), 'new\nnew\nnew\n');
			edit.delete(new vscode.Range(20, 0, 21, 0));
		});

		assert.strictEqual(await stepFrom(0, 'navigateToNextBookmark'), 302);
		assert.strictEqual(editor.document.lineAt(302).text, 'line 300');

		let visible = editor.visibleRanges[0];
		let center = (visible.start.line + visible.end.line) / 2;
		assert.ok(Math.abs(center - 302) <= 3, `line 302 is off center in ${visible.start.line}-${visible.end.line}`);
		await assertSaved(['302 line 300'], ({ line, lineText }) => `${line} ${lineText}`);

		await run('toggleBookmark');
		assert.strictEqual(await stepFrom(0, 'navigateToNextBookmark'), 0);
	});

	test('a labeled bookmark can be added and removed', async () => {
		// the selected text is offered as the label
		editor.selection = new vscode.Selection(200, 0, 200, 4);
		await acceptInput(run('toggleLabeledBookmark'));
		await assertSaved(['200 line'], ({ line, label }) => `${line} ${label}`);
		assert.strictEqual(await stepFrom(0, 'navigateToNextBookmark'), 200);

		await run('toggleLabeledBookmark');
		await assertSaved([], ({ line }) => line);
	});

	test('several cursors are treated together', async () => {
		await goTo(5);
		await run('toggleBookmark');
		await goTo(5, 7, 7, 9);
		await run('toggleBookmark');
		await assertSaved([5, 7, 9], ({ line }) => line);
		await run('toggleBookmark');
		await assertSaved([], ({ line }) => line);
	});

	test('navigation scopes', async () => {
		await goTo(10);
		await run('toggleBookmark');
		await assertSaved([10], ({ line }) => line);
		let first = readSaved().groups[0].name;
		await vscode.env.clipboard.writeText('second');
		let adding = run('addGroup');
		await sleep(500);
		await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
		await acceptInput(adding);
		await goTo(20);
		await run('toggleBookmark');
		await assertSaved([10, 20], ({ line }) => line);
		let groups = readSaved().groups;
		assert.deepStrictEqual(groups.map(({ name }) => name), [first, 'second']);

		let other = await openFile('other.txt', 50);
		other.selection = new vscode.Selection(30, 0, 30, 0);
		await run('toggleBookmark');
		editor = await vscode.window.showTextDocument(editor.document, { preview: false });

		assert.strictEqual(await stepFrom(0, 'navigateToNextBookmarkInFile'), 20);
		assert.strictEqual(await stepFrom(20, 'navigateToNextBookmarkInFile'), 20);
		assert.strictEqual(await stepFrom(20, 'navigateToNextBookmarkOfAnyGroupInFile'), 10);
		assert.strictEqual(await stepFrom(0, 'navigateToPreviousBookmarkOfAnyGroupInFile'), 20);
		assert.strictEqual(await stepFrom(20, 'navigateToNextBookmark'), 30);
		assert.ok(vscode.window.activeTextEditor?.document.fileName.endsWith('other.txt'));

		await run('toggleBookmark');
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		editor = await vscode.window.showTextDocument(editor.document, { preview: false });
	});

	test('undo, and cut and paste, bring bookmarks back', async () => {
		await editor.document.save();
		await goTo(40);
		await run('toggleBookmark');
		await focusEditor();
		await vscode.commands.executeCommand('editor.action.deleteLines');
		assert.strictEqual(editor.document.lineAt(40).text, 'line 41');
		await assertSaved([], ({ line }) => line);
		await focusEditor();
		await vscode.commands.executeCommand('undo');
		await assertSaved([40], ({ line }) => line);

		await editor.document.save();
		await goTo(40);
		await focusEditor();
		await vscode.commands.executeCommand('editor.action.clipboardCutAction');
		await assertSaved([], ({ line }) => line);
		await goTo(60);
		await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
		await assertSaved(['60 line 40'], ({ line, lineText }) => `${line} ${lineText}`);
	});

	test('renaming and deleting files', async () => {
		await goTo(3);
		await run('toggleBookmark');
		let other = await openFile('renamed.txt', 20);
		other.selection = new vscode.Selection(8, 0, 8, 0);
		await run('toggleBookmark');

		let target = vscode.Uri.joinPath(folder, 'z', 'new.txt');
		let edit = new vscode.WorkspaceEdit();
		edit.renameFile(other.document.uri, target);
		await vscode.workspace.applyEdit(edit);
		await assertSaved(['test.txt 3 placed', 'z/new.txt 8 placed'], ({ path, line, state }) => `${path} ${line} ${state}`);

		edit = new vscode.WorkspaceEdit();
		edit.deleteFile(target);
		await vscode.workspace.applyEdit(edit);
		await assertSaved(['test.txt 3 placed', 'z/new.txt 8 dormant'], ({ path, line, state }) => `${path} ${line} ${state}`);

		editor = await vscode.window.showTextDocument(editor.document, { preview: false });
		assert.strictEqual(await stepFrom(3, 'navigateToNextBookmark'), 3);

		// a dormant bookmark gets a new position
		let { id } = readSaved().bookmarks.find(({ state }) => state === 'dormant') ?? assert.fail();
		await goTo(12);
		await run('moveTreeItemToCursor', { kind: 'bookmark', bookmark: id });
		await assertSaved(['test.txt 12 placed', 'test.txt 3 placed'], ({ path, line, state }) => `${path} ${line} ${state}`);
	});

	test('next goes on if a file is missing, whose bookmarks become dormant', async () => {
		await goTo(3);
		await run('toggleBookmark');
		let other = await openFile('u.txt', 20);
		other.selection = new vscode.Selection(8, 0, 8, 0);
		await run('toggleBookmark');
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		fs.unlinkSync(other.document.uri.fsPath);

		editor = await vscode.window.showTextDocument(editor.document, { preview: false });
		assert.strictEqual(await stepFrom(5, 'navigateToNextBookmark'), 3);
		await assertSaved(['test.txt placed', 'u.txt dormant'], ({ path, state }) => `${path} ${state}`);

		let { id } = readSaved().bookmarks.find(({ state }) => state === 'dormant') ?? assert.fail();
		await run('deleteTreeItem', { kind: 'bookmark', bookmark: id });
	});

	test('next finds lines that were moved while their file was closed, and passes over those that are gone', async () => {
		await goTo(3);
		await run('toggleBookmark');
		let other = await openFile('v.txt', 20);
		other.selections = [8, 18].map(line => new vscode.Selection(line, 0, line, 0));
		await run('toggleBookmark');
		await sleep(700);
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		let changed = ['new', 'new', ...Array.from({ length: 12 }, (_, i) => 'line ' + i)];
		fs.writeFileSync(other.document.uri.fsPath, changed.join('\n'));
		// VS Code keeps the file loaded for a while, and can take some time to notice the change
		for (let i = 0; i < 50 && !other.document.isClosed && other.document.lineAt(0).text !== 'new'; i++) {
			await sleep(100);
		}

		editor = await vscode.window.showTextDocument(editor.document, { preview: false });
		assert.strictEqual(await stepFrom(5, 'navigateToNextBookmark'), 10);
		assert.ok(vscode.window.activeTextEditor?.document.fileName.endsWith('v.txt'));
		await run('navigateToNextBookmark');
		await sleep(300);
		assert.ok(vscode.window.activeTextEditor?.document.fileName.endsWith('test.txt'));
		await assertSaved(['test.txt 3 placed', 'v.txt 10 placed', 'v.txt 18 dormant'], ({ path, line, state }) => `${path} ${line} ${state}`);
	});

	test('files outside the open folders can\'t be bookmarked, not even through a link', async () => {
		let outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-outside-'));
		let file = path.join(outside, 'x.txt');
		fs.writeFileSync(file, 'one\ntwo\n');
		let link = path.join(folder.fsPath, 'link.txt');
		fs.symlinkSync(file, link);
		for (let name of [file, link]) {
			await vscode.window.showTextDocument(vscode.Uri.file(name));
			await run('toggleBookmark');
			await sleep(200);
			assert.deepStrictEqual(readSaved().bookmarks, []);
		}
		await vscode.commands.executeCommand('notifications.clearAll');
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		editor = await vscode.window.showTextDocument(editor.document, { preview: false });
		fs.unlinkSync(link);
		await removeFolder(outside);
	});
});
