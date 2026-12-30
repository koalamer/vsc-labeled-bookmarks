import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { FileRef } from '../core/model';
import { WorkspaceFolders } from '../workspace_folders';

// Lets the user choose an open folder or one inside. Undefined if the dialog was closed, or after a message
// if the chosen folder is somewhere else.
export async function chooseSubfolder(list: BookmarkList, folders: WorkspaceFolders): Promise<FileRef | undefined> {
    let [chosen] = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        defaultUri: vscode.Uri.parse(list.folders[0].uri),
        openLabel: 'Select Folder',
    }) ?? [];
    let target = chosen === undefined ? undefined : folders.locateFolder(chosen);
    if (chosen !== undefined && target === undefined) {
        void vscode.window.showWarningMessage('The chosen folder is not inside an open folder. Nothing was changed.');
    }
    return target;
}
