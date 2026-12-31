import * as vscode from 'vscode';
import { BookmarkList, ListData } from '../core/bookmark_list';
import { maxImportSize, parseImport, tooLarge } from '../core/data_format';
import {
    FolderMapping, isClearMapping, mappingsToFolder, mappingToSubfolder, RatedMapping, rateMappings, sampleFiles,
    sortMappings
} from '../core/folder_mapping';
import {
    bookmarksOfGroup, ExistingGroups, filesOf, ImportPlan, ImportResult, makeDormant, planImport, previewImport, runImport
} from '../core/import_export';
import { fileKey, Folder, Group, visibleText } from '../core/model';
import { KeyValueStore } from '../storage/storage';
import { ignoresCase, WorkspaceFolders } from '../workspace_folders';
import { confirm } from './dialogs';
import { exportDirectory, jsonFilter } from './exporter';
import { chooseSubfolder } from './folder_picker';
import { Pickers } from './pickers';
import { countText, escapeIcons, folderName, limitText } from './presentation';

const sampleSize = 50;
const searchedFiles = 5;
const searchTimeout = 5000;
const maxShownNames = 10; // so that the dialog fits on the screen

// Adds the bookmarks of an export. Nothing is changed before the last step.
export class Importer {
    constructor(
        private readonly list: BookmarkList,
        private readonly folders: WorkspaceFolders,
        private readonly pickers: Pickers,
        private readonly globalState: KeyValueStore,
        private readonly flush: () => void
    ) { }

    public async importBookmarks(): Promise<void> {
        if (this.list.folders.length === 0) {
            void vscode.window.showInformationMessage('Open a folder first.');
            return;
        }
        let [source] = await vscode.window.showOpenDialog({
            defaultUri: exportDirectory(this.globalState),
            filters: jsonFilter,
            openLabel: 'Import',
            title: 'Import Bookmarks',
        }) ?? [];
        let exported = source && await readExport(source);
        if (exported === undefined) {
            return;
        }

        let groups = await this.chooseGroups(exported);
        if (groups === undefined || groups.length === 0) {
            return;
        }
        let groupIds = new Set(groups.map(({ id }) => id));
        let mappings = await this.chooseMappings(exported, groupIds);
        let existingGroups = mappings && await this.chooseExistingGroups(groups);
        if (mappings === undefined || existingGroups === undefined) {
            return;
        }

        let plan = planImport(exported, { groups: groupIds, mappings, existingGroups }, this.list);
        let missing = await this.folders.findUnavailable(
            filesOf(plan.data.bookmarks.filter(({ state }) => state === 'placed'))
        );
        plan = makeDormant(plan, file => missing.has(fileKey(file)));
        await this.confirmAndRun(plan);
    }

    private async confirmAndRun(plan: ImportPlan) {
        let { list } = this;
        let { folders, bookmarks } = plan.data;
        let needed = new Set([...folders.map(({ id }) => id), ...bookmarks.map(({ folder }) => folder)]);
        let isClosed = () => [...needed].some(folder => !list.folders.some(({ id }) => id === folder));
        if (isClosed()) {
            showFolderClosed();
            return;
        }
        this.flush();
        let hasRoom = ({ added, deleted, newGroups }: ImportResult) => {
            let limit = list.exceededLimit({ bookmarks: added, deleted, groups: newGroups });
            if (limit !== undefined) {
                void vscode.window.showWarningMessage(limitText(limit));
            }
            return limit === undefined;
        };
        let preview = previewImport(list, plan, ignoresCase);
        if (preview.added === 0 && preview.newGroups === 0 && plan.replacedGroups.length === 0) {
            void vscode.window.showInformationMessage(['There is nothing to import.', ...describe(preview)].join(' '));
            return;
        }
        if (!hasRoom(preview)) {
            return;
        }
        let details = [...describeRenamed(plan), ...describe(preview)].join('\n');
        if (!await confirm(`Import ${countText(preview.added, 'bookmark')}?`, 'Import', details || undefined)) {
            return;
        }
        if (isClosed()) {
            showFolderClosed();
            return;
        }
        this.flush();
        if (!hasRoom(previewImport(list, plan, ignoresCase))) {
            return;
        }
        let { added } = runImport(list, plan, ignoresCase);
        void vscode.window.showInformationMessage(`Imported ${countText(added, 'bookmark')}.`);
    }

    private async chooseGroups({ groups, bookmarks }: ListData): Promise<ReadonlyArray<Group> | undefined> {
        return groups.length < 2 ? groups : this.pickers.pickGroups('select the groups to import', {
            groups,
            areAllPicked: true,
            describe: ({ id }) => countText(bookmarks.filter(({ group }) => group === id).length, 'bookmark'),
        });
    }

    // -- groups that exist already --

    private async chooseExistingGroups(groups: ReadonlyArray<Group>): Promise<ExistingGroups | undefined> {
        let existing = groups.flatMap(({ name }) => this.list.findGroup(name) ?? []);
        if (existing.length === 0) {
            return 'merge';
        }
        interface Item extends vscode.QuickPickItem { value: ExistingGroups }
        let items: Array<Item> = [
            { label: 'Merge', detail: 'Add the bookmarks to the existing groups, which keep their icons.', value: 'merge' },
            { label: 'Skip', detail: 'Leave these groups out.', value: 'skip' },
            { label: 'Replace', detail: 'Delete the bookmarks of the existing groups, and take over the imported icons.', value: 'replace' },
            { label: 'Rename', detail: 'Import them as new groups, such as "default (2)".', value: 'rename' },
        ];
        let names = existing.slice(0, 3).map(({ name }) => `"${visibleText(name)}"`).join(', ') + (existing.length > 3 ? ', …' : '');
        let choice = (await vscode.window.showQuickPick(items, {
            placeHolder: existing.length === 1 ? `the group ${names} exists already` : `${existing.length} groups exist already: ${names}`,
            ignoreFocusOut: true,
        }))?.value;

        let count = existing.reduce((sum, { id }) => sum + bookmarksOfGroup(this.list, id).length, 0);
        if (choice === 'replace' && count > 0 && !await confirm(
            existing.length === 1
                ? `Replace the group ${names} and delete its ${countText(count, 'bookmark')}?`
                : `Replace ${existing.length} groups and delete their ${countText(count, 'bookmark')}?`,
            'Replace', 'Nothing is deleted before the last step of the import.'
        )) {
            return undefined;
        }
        return choice;
    }

    // -- folders --

    // By folder id in the export, without those that are skipped. Undefined if a popup was closed.
    private async chooseMappings(
        { folders, bookmarks }: ListData, groups: ReadonlySet<string>
    ): Promise<Map<string, FolderMapping> | undefined> {
        let mappings = new Map<string, FolderMapping>();
        for (let folder of folders) {
            let own = bookmarks.filter(bookmark => bookmark.folder === folder.id && groups.has(bookmark.group));
            if (own.length === 0) {
                continue;
            }
            if (this.list.folders.length === 0) {
                showFolderClosed();
                return undefined;
            }
            // files of dormant bookmarks may be gone, so they say less
            let placed = own.filter(({ state }) => state === 'placed');
            let sample = sampleFiles((placed.length > 0 ? placed : own).map(({ path }) => path), sampleSize);
            let rated = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Window, title: 'Looking for the bookmarked files' },
                () => this.rate(folder, sample)
            );
            let mapping = isClearMapping(rated[0], sample.length, folder.name, this.list.folders)
                ? rated[0].mapping : await this.pickMapping(folder, rated, sample.length);
            if (mapping === undefined) {
                return undefined;
            }
            if (mapping !== 'skip') {
                mappings.set(folder.id, mapping);
            }
        }
        return mappings;
    }

    // The possible mappings, the best first. There is at least one for every open folder.
    private async rate(folder: Folder, sample: ReadonlyArray<string>): Promise<Array<RatedMapping>> {
        let exists = async (file: Parameters<WorkspaceFolders['checkFile']>[0]) => await this.folders.checkFile(file) === 'ok';
        let sort = (rated: Array<RatedMapping>) => sortMappings(rated, folder.name, this.list.folders);
        let rated = sort(await rateMappings(
            this.list.folders.flatMap(({ id }) => mappingsToFolder(sample, id)), sample, exists
        ));
        if (rated[0].found === sample.length) {
            return rated;
        }
        return sort([...rated, ...await rateMappings(await this.findSubfolders(sample), sample, exists)]);
    }

    // Subfolders of the open folders that have some of the files.
    private async findSubfolders(sample: ReadonlyArray<string>): Promise<Array<FolderMapping>> {
        let mappings = new Map<string, FolderMapping>();
        let source = new vscode.CancellationTokenSource();
        let timer = setTimeout(() => source.cancel(), searchTimeout);
        try {
            for (let path of sampleFiles(sample, searchedFiles)) {
                // special characters stand for any character here, as the result is compared anyway
                let pattern = '**/' + path.replace(/[*?{}[\]!,]/g, '?');
                let found = await Promise.all(this.list.folders.map(({ uri }) => vscode.workspace.findFiles(
                    new vscode.RelativePattern(vscode.Uri.parse(uri), pattern), undefined, 20, source.token
                )));
                for (let uri of found.flat()) {
                    let file = this.folders.locate(uri);
                    let mapping = file && mappingToSubfolder(path, file);
                    if (mapping !== undefined) {
                        mappings.set(fileKey(mapping.to), mapping);
                    }
                }
            }
        } catch {
            // not every kind of folder can be searched, and there are other ways to choose one
        } finally {
            clearTimeout(timer);
            source.dispose();
        }
        return [...mappings.values()];
    }

    private async pickMapping(
        folder: Folder, rated: ReadonlyArray<RatedMapping>, sampled: number
    ): Promise<FolderMapping | 'skip' | undefined> {
        interface Item extends vscode.QuickPickItem { value: FolderMapping | 'skip' | 'choose' }
        let whole = this.list.folders.flatMap(({ id }) =>
            rated.find(({ mapping: { to } }) => to.folder === id && to.path === '') ?? []
        );
        let suggestion = rated[0].found > 0 ? [rated[0]] : [];
        let items = [...suggestion, ...whole.filter(({ mapping }) => mapping !== suggestion[0]?.mapping)].map(
            ({ mapping, found }): Item => ({
                label: escapeIcons(this.describeTarget(mapping)),
                description: `${found} of ${sampled} files found`,
                detail: mapping.from === '' ? undefined : escapeIcons(`only for the files in ${mapping.from}`),
                value: mapping,
            })
        );
        let value = (await vscode.window.showQuickPick<Item>([
            ...items,
            { label: 'Choose a subfolder…', value: 'choose' },
            { label: 'Skip this folder', value: 'skip' },
        ], { placeHolder: `which folder is "${visibleText(folder.name)}" of the export?`, ignoreFocusOut: true }))?.value;
        if (value !== 'choose') {
            return value;
        }
        let to = await chooseSubfolder(this.list, this.folders);
        return to && { from: '', to };
    }

    private describeTarget({ to }: FolderMapping): string {
        let name = folderName(this.list, to) ?? this.list.getFolder(to.folder)?.name ?? '';
        return to.path === '' ? name : `${name}/${to.path}`;
    }
}

function describeRenamed({ renamedGroups }: ImportPlan): Array<string> {
    let more = renamedGroups.length - maxShownNames;
    return [
        ...renamedGroups.slice(0, maxShownNames).map(({ from, to }) => visibleText(`Group "${from}" is imported as "${to}".`)),
        ...more > 0 ? [`${countText(more, 'more group')} renamed in the same way.`] : [],
    ];
}

function describe({ alreadyPresent, dormant, leftOut, deleted }: ImportResult): Array<string> {
    return [
        ...dormant > 0 ? [`Dormant, as their file or line isn't there now: ${dormant}.`] : [],
        ...alreadyPresent > 0 ? [`Already present: ${alreadyPresent}.`] : [],
        ...leftOut > 0 ? [`Left out, because of their folder or group: ${leftOut}.`] : [],
        ...deleted > 0 ? [`Deleted from the replaced groups: ${deleted}.`] : [],
    ];
}

function showFolderClosed() {
    void vscode.window.showWarningMessage('A folder was closed in the meantime. Nothing was imported.');
}

// Shows a message if the file can't be used.
async function readExport(source: vscode.Uri): Promise<ListData | undefined> {
    let refuse = (reason: string) => {
        void vscode.window.showErrorMessage(`The file can't be imported: ${reason}. Nothing was changed.`);
        return undefined;
    };
    let bytes: Uint8Array;
    try {
        if ((await vscode.workspace.fs.stat(source)).size > maxImportSize) {
            return refuse(tooLarge);
        }
        bytes = await vscode.workspace.fs.readFile(source);
    } catch {
        return refuse('it could not be read');
    }
    let text: string;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return refuse('it has invalid characters');
    }
    let parsed = parseImport(text);
    if (parsed.result === 'newer') {
        return refuse('it was made by a newer version of Labeled Bookmarks. Update the extension to use it');
    }
    return parsed.result === 'ok' ? parsed.data : refuse(parsed.reason);
}
