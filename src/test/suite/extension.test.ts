import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

// Runs in an actual VSCode instance, and uses the extension only through its commands.
suite('Extension Test Suite', function () {
	this.timeout(20000);

	let directory: string;
	let editor: vscode.TextEditor;

	function run(command: string) {
		return vscode.commands.executeCommand('vsc-labeled-bookmarks.' + command);
	}

	function sleep(milliseconds: number) {
		return new Promise(resolve => setTimeout(resolve, milliseconds));
	}

	async function goTo(line: number) {
		editor.selection = new vscode.Selection(line, 0, line, 0);
		editor.revealRange(editor.selection);
		await sleep(100);
	}

	async function navigateToNextFromTop(): Promise<number> {
		await goTo(0);
		await run('navigateToNextBookmark');
		await sleep(500);
		return editor.selection.start.line;
	}

	suiteSetup(async () => {
		await vscode.extensions.getExtension('koalamer.labeled-bookmarks')?.activate();
		directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-files-'));
		let file = path.join(directory, 'test.txt');
		fs.writeFileSync(file, Array.from({ length: 500 }, (_, i) => 'line ' + i).join('\n'));
		editor = await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
	});

	suiteTeardown(async () => {
		await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
		fs.rmdirSync(directory, { recursive: true });
	});

	test('a bookmark follows its line, and navigation puts it in the center', async () => {
		await goTo(300);
		await run('toggleBookmark');

		await editor.edit(edit => {
			edit.insert(new vscode.Position(10, 0), 'new\nnew\nnew\n');
			edit.delete(new vscode.Range(20, 0, 21, 0));
		});

		assert.strictEqual(await navigateToNextFromTop(), 302);
		assert.strictEqual(editor.document.lineAt(302).text, 'line 300');

		let visible = editor.visibleRanges[0];
		let center = (visible.start.line + visible.end.line) / 2;
		assert.ok(Math.abs(center - 302) <= 3, `line 302 is off center in ${visible.start.line}-${visible.end.line}`);

		await run('toggleBookmark');
		assert.strictEqual(await navigateToNextFromTop(), 0);
	});

	test('a labeled bookmark can be added and removed', async () => {
		// the selected text is offered as the label
		editor.selection = new vscode.Selection(200, 0, 200, 4);
		let toggled = run('toggleLabeledBookmark');
		await sleep(500);
		await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
		await toggled;
		await sleep(300);
		assert.strictEqual(await navigateToNextFromTop(), 200);

		await run('toggleLabeledBookmark');
		await sleep(300);
		assert.strictEqual(await navigateToNextFromTop(), 0);
	});
});
