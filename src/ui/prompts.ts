import * as vscode from 'vscode';
import { Folder, FileRef, visibleText } from '../core/model';
import { OpenedWorkspace, restoreOwnCopies, takeCarryOver } from '../open_workspace';
import { CarryOverOffer } from '../storage/carry_over';
import { SavedText } from '../storage/storage';
import { confirm } from './dialogs';
import { Exporter } from './exporter';
import { chooseSubfolder } from './folder_picker';
import { countText, escapeIcons, escapeLinks } from './presentation';
import { Settings } from './settings';

const markerSetting = 'labeledBookmarks.unicodeMarkers';
const maxShownNames = 3;

// What the user is told or asked about the saved bookmarks and the settings. Closing a question without an answer
// changes nothing, and it is asked again at the next start.
export class Prompts {
    private readonly asked = new Set<string>(); // ids of missing folders
    // whether the line text setting has to be looked at (again), and whether that is being done
    private lineText = { isChanged: false, isBusy: false };
    private readonly subscriptions: Array<{ dispose: () => void }>;

    constructor(
        private readonly workspace: OpenedWorkspace,
        private readonly settings: Settings,
        private readonly exporter: Exporter
    ) {
        this.subscriptions = [
            workspace.list.onDidChange(({ folders }) => {
                if (folders) {
                    void this.askAboutMissingFolders();
                }
            }),
            settings.onDidChange(({ storeLineText, unfitMarkers }) => {
                if (storeLineText !== settings.values.storeLineText) {
                    void this.lineTextSettingChanged();
                }
                if (unfitMarkers.join('\n') !== settings.values.unfitMarkers.join('\n')) {
                    void this.reportUnfitMarkers();
                }
            }),
        ];
    }

    public dispose() {
        this.subscriptions.forEach(subscription => subscription.dispose());
    }

    public start() {
        this.reportOpening();
        void this.reportUnfitMarkers();
        // it can also have changed while the bookmarks were loading
        void this.lineTextSettingChanged();
        void this.offerOwnCopies();
        void this.offerCarryOver();
        void this.askAboutMissingFolders();
    }

    private reportOpening() {
        let { damaged, skipped, migration } = this.workspace;
        if (damaged === 'lost') {
            void vscode.window.showErrorMessage(
                'The saved bookmarks of this workspace are damaged and could not be read. The damaged file was set aside.'
            );
        } else if (damaged === 'copy used') {
            void vscode.window.showWarningMessage(
                'The saved bookmarks of this workspace were damaged. They were restored from a copy.'
            );
        }
        if (skipped > 0) {
            void vscode.window.showWarningMessage(
                `Some saved bookmark data was invalid and left out: ${countText(skipped, 'entry', 'entries')}.`
            );
        }
        if (migration !== undefined && migration.migrated + migration.leftOut > 0) {
            void vscode.window.showInformationMessage([
                `Labeled Bookmarks 2 took over ${countText(migration.migrated, 'bookmark')} of this workspace.`,
                ...migration.leftOut > 0
                    ? [`Left out, because they are outside the open folders: ${migration.leftOut}.`] : [],
                'Shortcuts that began with Ctrl+Alt+B now begin with Shift+Alt+B.',
            ].join(' '));
        }
    }

    // -- carry-over copies --

    private async offerCarryOver() {
        let { carryOver, storage } = this.workspace;
        if (carryOver.length === 0) {
            return;
        }
        let copy = 'Copy Bookmarks';
        let startEmpty = 'Start Empty';
        let answer = await vscode.window.showInformationMessage(carryOverQuestion(carryOver), copy, startEmpty);
        if (answer === copy) {
            let offer = carryOver.length === 1 ? carryOver[0] : await pickOffer(carryOver);
            if (offer !== undefined) {
                takeCarryOver(this.workspace, offer);
            }
        } else if (answer === startEmpty) {
            storage.carryOverAnswered();
            let folders = carryOver.filter(({ from }) => from === 'folder');
            if (folders.length > 0) {
                void vscode.window.showInformationMessage(
                    `The bookmarks of ${quotedNames(folders)} are still there when the folder is opened alone.`
                );
            }
        }
    }

    // VS Code has lost the storage of this folder, but there is still a copy. Why is only a guess.
    private async offerOwnCopies() {
        let { list, storage, ownCopies } = this.workspace;
        if (ownCopies.length === 0) {
            return;
        }
        let bookmarks = countText(ownCopies.reduce((sum, { data }) => sum + data.bookmarks.length, 0), 'bookmark');
        let restore = 'Restore Bookmarks';
        let remove = 'Delete Copy';
        let answer = await vscode.window.showInformationMessage(
            `Earlier bookmarks of ${quotedNames(list.folders)} are no longer in VS Code's storage, but there is still a copy`
            + ` of ${bookmarks}. This can happen after a folder was deleted and created again, for example by cloning it.`
            + ' Restore them from the copy?',
            restore, remove
        );
        if (answer === restore) {
            await restoreOwnCopies(this.workspace);
        } else if (answer === remove && await confirm(`Delete the copy of ${bookmarks}?`, 'Delete')) {
            await storage.ownCopiesAnswered(ownCopies);
        }
    }

    // -- icon characters --

    private async reportUnfitMarkers() {
        let names = this.settings.values.unfitMarkers;
        if (names.length === 0) {
            return;
        }
        let shown = names.slice(0, maxShownNames).map(name => `"${escapeLinks(name)}"`).join(', ');
        let open = 'Open Settings';
        let answer = await vscode.window.showWarningMessage(
            `The setting ${markerSetting} should have a single character for each icon. Please correct: ${shown}`
            + (names.length > maxShownNames ? ' …' : '.')
            + ' Until then, only the first visible character is used, and entries without a usable one are left out.',
            open
        );
        if (answer === open) {
            await vscode.commands.executeCommand('workbench.action.openSettings', markerSetting);
        }
    }

    // -- missing folders --

    private async askAboutMissingFolders() {
        let { list } = this.workspace;
        // One that was opened again is asked about the next time it is removed, even if the earlier question is
        // still open: VS Code hides it after a while.
        for (let id of this.asked) {
            if (!list.missingFolders.some(folder => folder.id === id)) {
                this.asked.delete(id);
            }
        }
        for (let folder of list.missingFolders) {
            // without any folder there is nowhere to move them, and the window is probably about to change
            if (this.asked.has(folder.id) || list.folders.length === 0) {
                continue;
            }
            this.asked.add(folder.id);
            await this.askAboutMissingFolder(folder);
        }
    }

    private async askAboutMissingFolder(folder: Folder) {
        let { id, name } = folder;
        let { list } = this.workspace;
        let isMissing = () => list.missingFolders.some(folder => folder.id === id);
        let count = () => list.getData().bookmarks.filter(bookmark => bookmark.folder === id).length;
        if (!isMissing() || count() === 0) {
            this.asked.delete(id);
            return;
        }

        let move = 'Move to Another Folder…';
        let exportAndDelete = 'Export and Delete…';
        let remove = 'Delete';
        let answer = await vscode.window.showWarningMessage(
            `The folder "${escapeLinks(name)}" is no longer part of the workspace. What should happen to its ${countText(count(), 'bookmark')}?`,
            move, exportAndDelete, remove
        );
        if (answer === move) {
            let target = await this.pickTarget();
            if (target !== undefined) {
                let result = await this.workspace.folders.moveMissingFolder(id, target);
                if (result === undefined) {
                    void vscode.window.showWarningMessage('A folder was opened or closed in the meantime. Nothing was moved.');
                } else {
                    let { moved, leftOut } = result;
                    void vscode.window.showInformationMessage(
                        `Moved ${countText(moved, 'bookmark')}.` + (leftOut > 0 ? ` Already present: ${leftOut}.` : '')
                    );
                }
            }
        } else if (answer === exportAndDelete && isMissing()) {
            if (await this.exporter.exportFolder(folder) && isMissing()) {
                list.deleteMissingFolder(id);
            }
        } else if (answer === remove && isMissing()) {
            if (count() < 2 || await confirm(`Delete the ${count()} bookmarks of the folder "${visibleText(name)}"?`, 'Delete')) {
                if (isMissing()) {
                    list.deleteMissingFolder(id);
                }
            }
        }
        if (!isMissing()) {
            this.asked.delete(id);
        }
    }

    private async pickTarget(): Promise<FileRef | undefined> {
        let { list, folders } = this.workspace;
        interface Item extends vscode.QuickPickItem { target: FileRef | undefined }
        let picked = await vscode.window.showQuickPick<Item>([
            ...list.folders.map(folder => ({
                label: escapeIcons(folder.name),
                description: escapeIcons(vscode.Uri.parse(folder.uri).path),
                target: { folder: folder.id, path: '' },
            })),
            { label: 'Choose a subfolder…', target: undefined },
        ], { placeHolder: 'select the folder the bookmarked files are in now', ignoreFocusOut: true });
        if (picked === undefined || picked.target !== undefined) {
            return picked?.target;
        }
        return chooseSubfolder(list, folders);
    }

    // -- line text --

    // One after the other, so that there is only one question at a time.
    private async lineTextSettingChanged() {
        this.lineText.isChanged = true;
        if (this.lineText.isBusy) {
            return;
        }
        this.lineText.isBusy = true;
        try {
            while (this.lineText.isChanged) {
                this.lineText.isChanged = false;
                await this.applyLineTextSetting();
            }
        } finally {
            this.lineText.isBusy = false;
        }
    }

    private async applyLineTextSetting() {
        let { storage } = this.workspace;
        if (this.settings.values.storeLineText) {
            await storage.startSavingLineText();
            return;
        }
        let saved = await storage.stopSavingLineText();
        if (saved === undefined || this.settings.values.storeLineText) {
            return;
        }

        let remove = 'Delete Saved Text';
        let allowHere = 'Allow in This Workspace';
        let allowEverywhere = 'Allow Everywhere';
        let { workspaceSettings } = this.settings;
        let answer = await vscode.window.showWarningMessage(
            'Delete the saved text of bookmarked lines in this workspace?',
            { modal: true, detail: describeLineTextQuestion(saved, workspaceSettings) },
            remove, ...workspaceSettings === undefined ? [] : [allowHere], allowEverywhere
        );
        if (answer === undefined) {
            return;
        }
        // the question can be open in several windows
        if (this.settings.values.storeLineText) {
            if (answer === remove) {
                void vscode.window.showInformationMessage(
                    'Saving the text of bookmarked lines was turned on in the meantime, so nothing was deleted.'
                );
            }
        } else if (answer === remove) {
            if (!await storage.deleteSavedText()) {
                void vscode.window.showErrorMessage(
                    'Not all saved text of bookmarked lines could be deleted. You are asked again at the next start.'
                );
            }
        } else {
            try {
                await this.settings.allowLineText(answer === allowHere ? 'workspace' : 'everywhere');
            } catch {
                void vscode.window.showErrorMessage(
                    'The settings could not be changed. No text was deleted, and you are asked again at the next start.'
                );
            }
        }
    }
}

function describeLineTextQuestion(saved: SavedText, workspaceSettings: Settings['workspaceSettings']): string {
    let parts = [
        'Saving it is turned off in the settings, but there is still text from before. The bookmarks are kept,'
        + ' but without the text, their lines are harder to find again when files change outside the editor.',
    ];
    if (saved.damaged > 0) {
        parts.push(`This also deletes ${countText(saved.damaged, 'damaged file')} with bookmarks that could not be read completely.`);
    }
    if (workspaceSettings === 'project') {
        parts.push('Allowing it may change .vscode/settings.json in the project.');
    } else if (workspaceSettings === 'workspace file') {
        parts.push('Allowing it may change the settings in the workspace file.');
    }
    parts.push('If you cancel, nothing is deleted, text is still saved for now, and you are asked again at the next start.');
    return parts.join('\n\n');
}

function carryOverQuestion(offers: ReadonlyArray<CarryOverOffer>): string {
    let independent = 'The two sets are independent from then on.';
    let [{ from, data }] = offers;
    if (offers.length > 1) {
        return 'VS Code switched to a new workspace with separate bookmark storage.'
            + ` Copy the bookmarks of one of these into it: ${quotedNames(offers)}? ${independent}`;
    }
    let count = countText(data.bookmarks.length, 'bookmark');
    return from === 'folder'
        ? 'Adding a folder made VS Code switch to a new workspace with separate bookmark storage.'
        + ` Copy your ${count} from ${quotedNames(offers)} into it? ${independent}`
        + ` Opening ${quotedNames(offers)} alone always shows the original set.`
        : 'Saving the workspace made VS Code switch to a new workspace with separate bookmark storage.'
        + ` Copy your ${count} into it? The unsaved workspace can't be opened again,`
        + ' so without copying, there is no other way to these bookmarks.';
}

// For messages.
function quotedNames(named: ReadonlyArray<{ readonly name: string }>): string {
    return named.map(({ name }) => `"${escapeLinks(name)}"`).join(', ');
}

async function pickOffer(offers: ReadonlyArray<CarryOverOffer>): Promise<CarryOverOffer | undefined> {
    return (await vscode.window.showQuickPick(offers.map(offer => ({
        label: escapeIcons(offer.name),
        description: (offer.from === 'folder' ? '' : 'unsaved workspace, ') + countText(offer.data.bookmarks.length, 'bookmark'),
        offer,
    })), { placeHolder: 'select the bookmarks to copy', ignoreFocusOut: true }))?.offer;
}
