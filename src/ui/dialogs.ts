import * as vscode from 'vscode';

// For what can't be taken back. Closing the dialog means no.
export async function confirm(question: string, button: string, detail?: string): Promise<boolean> {
    return await vscode.window.showWarningMessage(question, { modal: true, detail }, button) === button;
}
