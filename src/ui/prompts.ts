import * as vscode from 'vscode';
import { Folder, FileRef } from '../core/model';
import { OpenedWorkspace, restoreOwnCopies, takeCarryOver } from '../open_workspace';
import { CarryOverOffer } from '../storage/carry_over';
import { confirm } from './dialogs';
import { Exporter } from './exporter';
import { chooseSubfolder } from './folder_picker';
import { countText } from './presentation';
import { Settings } from './settings';

// What the user is told or asked about the saved bookmarks. Closing a question without an answer
// changes nothing, and it is asked again at the next start.
export class Prompts {
    private readonly asked = new Set<string>(); // ids of missing folders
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
            settings.onDidChange(({ storeLineText }) => {
                if (storeLineText !== settings.values.storeLineText) {
                    void this.lineTextSettingChanged();
                }
            }),
        ];
    }

    public dispose() {
        this.subscriptions.forEach(subscription => subscription.dispose());
    }

    public start() {
        this.reportOpening();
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

    // -- missing folders --

    private async askAboutMissingFolders() {
        let { list } = this.workspace;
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
            `The folder "${name}" is no longer part of the workspace. What should happen to its ${countText(count(), 'bookmark')}?`,
            move, exportAndDelete, remove
        );
        if (answer === move) {
            let target = await this.pickTarget();
            if (target !== undefined && isMissing()) {
                let before = count();
                let leftOut = await this.workspace.folders.moveMissingFolder(id, target);
                void vscode.window.showInformationMessage(
                    `Moved ${countText(before - leftOut, 'bookmark')}.` + (leftOut > 0 ? ` Already present: ${leftOut}.` : '')
                );
            }
        } else if (answer === exportAndDelete && isMissing()) {
            if (await this.exporter.exportFolder(folder) && isMissing()) {
                list.deleteMissingFolder(id);
            }
        } else if (answer === remove && isMissing()) {
            if (count() < 2 || await confirm(`Delete the ${count()} bookmarks of the folder "${name}"?`, 'Delete')) {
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
                label: folder.name,
                description: vscode.Uri.parse(folder.uri).path,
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

    private async lineTextSettingChanged() {
        let { list, storage } = this.workspace;
        if (this.settings.values.storeLineText) {
            await storage.setStoreLineText(true);
            return;
        }
        let hasText = list.getData().bookmarks.some(({ lineText }) => lineText);
        if (!hasText || await confirm(
            'Delete the saved text of bookmarked lines in this workspace?', 'Delete',
            'The bookmarks are kept. Other workspaces lose their saved text when their bookmarks are saved the next time.'
            + ' Cancel turns the setting on again.'
        )) {
            await storage.setStoreLineText(this.settings.values.storeLineText);
        } else {
            await this.settings.turnOnLineText();
        }
    }
}

function carryOverQuestion(offers: ReadonlyArray<CarryOverOffer>): string {
    let independent = 'The two sets are independent from then on.';
    let [{ from, data, name }] = offers;
    if (offers.length > 1) {
        return 'VS Code switched to a new workspace with separate bookmark storage.'
            + ` Copy the bookmarks of one of these into it: ${quotedNames(offers)}? ${independent}`;
    }
    let count = countText(data.bookmarks.length, 'bookmark');
    return from === 'folder'
        ? 'Adding a folder made VS Code switch to a new workspace with separate bookmark storage.'
        + ` Copy your ${count} from "${name}" into it? ${independent}`
        + ` Opening "${name}" alone always shows the original set.`
        : 'Saving the workspace made VS Code switch to a new workspace with separate bookmark storage.'
        + ` Copy your ${count} into it? The unsaved workspace can't be opened again,`
        + ' so without copying, there is no other way to these bookmarks.';
}

function quotedNames(named: ReadonlyArray<{ readonly name: string }>): string {
    return named.map(({ name }) => `"${name}"`).join(', ');
}

async function pickOffer(offers: ReadonlyArray<CarryOverOffer>): Promise<CarryOverOffer | undefined> {
    return (await vscode.window.showQuickPick(offers.map(offer => ({
        label: offer.name,
        description: (offer.from === 'folder' ? '' : 'unsaved workspace, ') + countText(offer.data.bookmarks.length, 'bookmark'),
        offer,
    })), { placeHolder: 'select the bookmarks to copy', ignoreFocusOut: true }))?.offer;
}
