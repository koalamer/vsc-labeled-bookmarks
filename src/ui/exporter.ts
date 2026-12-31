import * as os from 'os';
import * as vscode from 'vscode';
import { BookmarkList, ListData } from '../core/bookmark_list';
import { parseImport, serializeExport } from '../core/data_format';
import { exportFileName, selectBookmarks } from '../core/import_export';
import { Folder } from '../core/model';
import { KeyValueStore } from '../storage/storage';
import { Pickers } from './pickers';
import { countText } from './presentation';
import { Settings } from './settings';

const directoryKey = 'labeledBookmarks.exportDirectory';

export const jsonFilter = { 'JSON': ['json'] }; // eslint-disable-line @typescript-eslint/naming-convention

// The folder of the last export, at first the home folder, so that exports aren't committed by accident.
export function exportDirectory(globalState: KeyValueStore): vscode.Uri {
    let saved = globalState.get(directoryKey);
    let home = vscode.Uri.file(os.homedir());
    if (typeof saved !== 'string') {
        return home;
    }
    try {
        return vscode.Uri.parse(saved, true);
    } catch {
        return home;
    }
}

// Writes bookmarks to a file that the user chooses.
export class Exporter {
    constructor(
        private readonly list: BookmarkList,
        private readonly pickers: Pickers,
        private readonly settings: Settings,
        private readonly globalState: KeyValueStore,
        private readonly flush: () => void
    ) { }

    public async exportBookmarks(): Promise<void> {
        let { list, pickers } = this;
        if (list.bookmarks.length === 0) {
            void vscode.window.showInformationMessage('There are no bookmarks to export.');
            return;
        }
        let groups = list.groups.length === 1
            ? list.groups : await pickers.pickGroups('select the groups to export', { areAllPicked: true });
        if (groups === undefined || groups.length === 0) {
            return;
        }
        let folders = list.folders.length === 1
            ? list.folders : await pickers.pickFolders('select the folders to export');
        if (folders === undefined || folders.length === 0) {
            return;
        }
        await this.save(folders, new Set(groups.map(({ id }) => id)));
    }

    // For the bookmarks of a missing folder. Returns whether they are in a file now.
    public exportFolder(folder: Folder): Promise<boolean> {
        return this.save([folder]);
    }

    // Without groups given, all bookmarks of the folders are exported.
    private async save(folders: ReadonlyArray<Folder>, groups?: ReadonlySet<string>): Promise<boolean> {
        // text that must not be saved doesn't belong in an export either
        let includeLineText = this.settings.values.storeLineText && await this.askAboutLineText();
        if (includeLineText === undefined) {
            return false;
        }
        let advice = groups === undefined
            ? 'Move the bookmarks to another folder instead, and export them in parts from there.' : 'Choose fewer groups or folders.';
        let name = exportFileName(folders, vscode.workspace.name, new Date());
        let target = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.joinPath(exportDirectory(this.globalState), name),
            filters: jsonFilter,
            saveLabel: 'Export',
            title: 'Export Bookmarks',
        });
        if (target === undefined) {
            return false;
        }

        this.flush();
        let all = this.list.getData();
        let folderIds = new Set(folders.map(({ id }) => id));
        // chosen only now, as bookmarks can move to another group while a dialog is open
        groups ??= new Set(all.bookmarks.filter(({ folder }) => folderIds.has(folder)).map(({ group }) => group));
        let data = selectBookmarks(all, groups, folderIds);
        let text = makeExport(data, includeLineText && this.settings.values.storeLineText);
        if ('problem' in text) {
            void vscode.window.showErrorMessage(
                `Nothing was exported, as the file could not be imported again: ${text.problem}. ${advice}`
            );
            return false;
        }
        try {
            await vscode.workspace.fs.writeFile(target, Buffer.from(text.content, 'utf8'));
        } catch {
            void vscode.window.showErrorMessage('The export could not be saved.');
            return false;
        }
        await this.globalState.update(directoryKey, vscode.Uri.joinPath(target, '..').toString());
        void vscode.window.showInformationMessage(`Exported ${countText(data.bookmarks.length, 'bookmark')}.`);
        return true;
    }

    private async askAboutLineText(): Promise<boolean | undefined> {
        return (await vscode.window.showQuickPick([
            {
                label: 'With line text',
                detail: 'The file will contain file names, labels and single lines of source code.',
                value: true,
            },
            {
                label: 'Without line text',
                detail: 'The file will contain file names and labels. Finding the lines in changed files is less reliable.',
                value: false,
            },
        ], { placeHolder: 'export the text of the bookmarked lines?', ignoreFocusOut: true }))?.value;
    }
}

// Only what can be imported again counts as exported. The placement history can be left out if there is too much of it.
export function makeExport(data: ListData, includeLineText: boolean): { content: string } | { problem: string } {
    let problem = '';
    for (let trackedFiles of [data.trackedFiles, []]) {
        let content = serializeExport({ ...data, trackedFiles }, { includeLineText, savedAt: new Date() });
        let parsed = parseImport(content);
        if (parsed.result === 'ok') {
            return { content };
        }
        problem = parsed.result === 'invalid' ? parsed.reason : parsed.result;
    }
    return { problem };
}
