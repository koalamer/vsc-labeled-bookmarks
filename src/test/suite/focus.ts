import * as assert from 'assert';
import * as vscode from 'vscode';

// Commands such as undo and cut do nothing while another window has the keyboard focus.
export async function focusEditor() {
	for (let i = 0; i < 100 && !vscode.window.state.focused; i++) {
		await new Promise(resolve => setTimeout(resolve, 100));
	}
	assert.ok(vscode.window.state.focused, 'this test only works while its window has the focus');
	await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
}
