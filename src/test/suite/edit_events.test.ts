import * as assert from 'assert';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { focusEditor } from './focus';
import { BookmarkList } from '../../core/bookmark_list';
import { ChangeTracker } from '../../core/change_tracker';
import { TextChange, TextLines } from '../../core/line_edits';
import { EditEvents } from '../../edit_events';
import { WorkspaceFolders } from '../../workspace_folders';

suite('Edit events', function () {
	this.timeout(20000);

	let fileCount = 0;
	let kinds: Array<string>;
	let events: EditEvents;
	let folders: WorkspaceFolders;
	let file: vscode.Uri;
	let editor: vscode.TextEditor;

	async function until(expected: Array<string>) {
		for (let i = 0; i < 50 && kinds.length < expected.length; i++) {
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		await new Promise(resolve => setTimeout(resolve, 100));
		assert.deepStrictEqual(kinds, expected);
	}

	setup(async () => {
		let list = new BookmarkList(
			{ folders: [], groups: [], bookmarks: [] },
			{ name: 'default', shape: 'bookmark', color: '00ddddff', unicodeMarker: '' }
		);
		folders = new WorkspaceFolders(list);
		kinds = [];
		let recorder = {
			isConcerned: () => true,
			documentChanged: (_: unknown, changes: ReadonlyArray<TextChange>, lines: TextLines, kind: string) =>
				kinds.push(`${kind} ${changes.length} ${lines.lineAt(0)}`),
		};
		let folder = (vscode.workspace.workspaceFolders ?? []).find(({ name }) => name === 'other')?.uri ?? assert.fail();
		// a new name each time, as VS Code may still have the last one in memory
		file = vscode.Uri.joinPath(folder, `events${fileCount++}.txt`);
		fs.writeFileSync(file.fsPath, 'a\nb\nc\n');
		editor = await vscode.window.showTextDocument(file, { preview: false });
		events = new EditEvents(recorder as unknown as ChangeTracker, folders, {
			documentChanged: (_document, _file, _changes, _lines, _isOutside, action) => action(),
			updateContentIds: () => { },
			checkBelow: () => { },
		}, () => { });
	});

	teardown(async () => {
		events.dispose();
		folders.dispose();
		await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
		fs.unlinkSync(file.fsPath);
	});

	test('typing, undo and redo', async () => {
		await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '1'));
		await editor.edit(edit => edit.insert(new vscode.Position(0, 1), '2'));
		await until(['edit 1 1a', 'edit 1 12a']);
		await editor.document.save();
		await focusEditor();
		await vscode.commands.executeCommand('undo');
		await vscode.commands.executeCommand('redo');
		// edits close to each other can be undone together, so the text isn't known
		for (let i = 0; i < 50 && kinds.length < 4; i++) {
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		assert.deepStrictEqual(kinds.map(kind => kind.split(' ')[0]), ['edit', 'edit', 'undo', 'redo']);
	});

	test('changes by another program', async () => {
		// The window may have just opened, and VS Code misses changes until it watches the folder. Seen on macOS.
		// Writing the same text again changes nothing if VS Code has noticed it before.
		for (let i = 0; i < 10 && kinds.length === 0; i++) {
			fs.writeFileSync(file.fsPath, 'x\nb\nc\n');
			await new Promise(resolve => setTimeout(resolve, 1000));
		}
		await until(['outside 1 x']);
		await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '1'));
		await until(['outside 1 x', 'edit 1 1x']);
		await vscode.commands.executeCommand('workbench.action.files.revert');
		await until(['outside 1 x', 'edit 1 1x', 'outside 1 x']);
	});
});
