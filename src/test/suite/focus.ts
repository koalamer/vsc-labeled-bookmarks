import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as vscode from 'vscode';

// Commands such as undo and cut do nothing while another window has the keyboard focus.
export async function focusEditor() {
	for (let i = 0; i < 100 && !vscode.window.state.focused; i++) {
		if (process.platform === 'darwin' && i % 10 === 0) {
			await takeFocus();
		}
		await new Promise(resolve => setTimeout(resolve, 100));
	}
	assert.ok(vscode.window.state.focused, 'this test only works while its window has the focus' + describeFrontApp());
	await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
}

// The window sometimes opens in the background on the Macs of GitHub. VS Code 1.97 doesn't have this command yet.
async function takeFocus() {
	let command = 'workbench.action.focusWindow';
	if ((await vscode.commands.getCommands()).includes(command)) {
		await vscode.commands.executeCommand(command);
	}
}

function describeFrontApp(): string {
	if (process.platform !== 'darwin' || vscode.window.state.focused) {
		return '';
	}
	try {
		let app = execFileSync('lsappinfo', ['front'], { encoding: 'utf8', timeout: 5000 }).trim();
		return ', in front is ' + execFileSync('lsappinfo', ['info', '-only', 'name', app], { encoding: 'utf8', timeout: 5000 }).trim();
	} catch {
		return ', and it is unknown what is in front';
	}
}
