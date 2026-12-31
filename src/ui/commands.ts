import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { ChangeTracker } from '../core/change_tracker';
import { Bookmark, FileRef, Group, maxGroupNameLength, normalizeLineText, visibleText } from '../core/model';
import { findAgain, linesForLabel, parseLabelInput, planToggle, suggestLabel, TogglePlan } from '../core/toggle';
import { EditEvents } from '../edit_events';
import { FileChecks } from '../file_checks';
import { deleteOldData, hasOldData, readOldData } from '../open_workspace';
import { KeyValueStore } from '../storage/storage';
import { getOpenFolders, ignoresCase, WorkspaceFolders } from '../workspace_folders';
import { confirm } from './dialogs';
import { Exporter } from './exporter';
import { Importer } from './importer';
import { Navigator } from './navigator';
import { Pickers } from './pickers';
import { countText, escapeLinks, limitText, pathText } from './presentation';
import { Settings } from './settings';
import { BookmarkTreeView, bookmarksBelow, TreeNode } from './tree_view';
import { ViewState } from './view_state';

export const commandPrefix = 'vsc-labeled-bookmarks.';

export interface CommandServices {
    readonly list: BookmarkList;
    readonly folders: WorkspaceFolders;
    readonly tracker: ChangeTracker;
    readonly edits: EditEvents;
    readonly checks: FileChecks;
    readonly navigator: Navigator;
    readonly pickers: Pickers;
    readonly settings: Settings;
    readonly tree: BookmarkTreeView;
    readonly view: ViewState;
    readonly state: KeyValueStore;
    readonly exporter: Exporter;
    readonly importer: Importer;
}

interface CursorLine {
    readonly line: number;
    readonly column: number;
    readonly text: string;
    // only if the line wasn't found again after the file changed
    readonly presentText?: string;
    readonly uncertain?: boolean;
}

interface CursorPlace {
    readonly document: vscode.TextDocument;
    readonly file: FileRef;
    readonly lines: ReadonlyArray<CursorLine>; // each once, that of the main cursor first
    readonly selectedText: string;
}

// What the commands and the items of the tree view do.
export class Commands {
    constructor(private readonly services: CommandServices) { }

    public register(): vscode.Disposable {
        let { navigator, tree, view, list, checks, exporter, importer } = this.services;
        let all: { [name: string]: (...args: Array<any>) => unknown } = {
            toggleBookmark: () => this.toggleBookmark(),
            toggleLabeledBookmark: () => this.toggleLabeledBookmark(),
            deleteBookmark: () => this.deleteBookmark(),
            moveBookmarksFromActiveGroup: () => this.moveBookmarksFromActiveGroup(),
            clearDormantBookmarks: () => this.clearDormantBookmarks(),

            navigateToBookmark: () => this.navigateToBookmark(false),
            navigateToBookmarkOfAnyGroup: () => this.navigateToBookmark(true),
            navigateToNextBookmark: () => navigator.step('active group', 'next'),
            navigateToPreviousBookmark: () => navigator.step('active group', 'previous'),
            navigateToNextBookmarkInFile: () => navigator.step('active group in file', 'next'),
            navigateToPreviousBookmarkInFile: () => navigator.step('active group in file', 'previous'),
            navigateToNextBookmarkOfAnyGroupInFile: () => navigator.step('all groups in file', 'next'),
            navigateToPreviousBookmarkOfAnyGroupInFile: () => navigator.step('all groups in file', 'previous'),
            expandSelectionToNextBookmark: () => navigator.expandSelection('next'),
            expandSelectionToPreviousBookmark: () => navigator.expandSelection('previous'),
            jumpToBookmark: (id: string, preview: boolean = false) => navigator.goTo(id, { preview, preserveFocus: preview }),

            selectGroup: () => this.selectGroup(),
            addGroup: () => this.addGroup(),
            deleteGroup: () => this.pickAndDeleteGroups(),
            setGroupIconShape: () => this.setIconShape(list.activeGroup),
            setGroupIconColor: () => this.setIconColor(list.activeGroup),
            toggleHideAll: () => view.toggle('hideAll'),
            toggleHideInactiveGroups: () => view.toggle('hideInactiveGroups'),

            showTreeView: () => tree.show(navigator.getPlace()),
            refreshTreeView: async () => {
                await checks.checkAll();
                tree.refresh();
            },
            activateTreeItem: (node?: TreeNode) => this.withGroup(node, group => list.setActiveGroup(group.id)),
            editTreeItem: (node?: TreeNode) => node?.kind === 'group'
                ? this.withGroup(node, group => this.renameGroup(group))
                : this.withBookmark(node, bookmark => this.relabel(bookmark)),
            deleteTreeItem: (node?: TreeNode) => this.deleteTreeItem(node),
            setTreeItemIconShape: (node?: TreeNode) => this.withGroup(node, group => this.setIconShape(group)),
            setTreeItemIconColor: (node?: TreeNode) => this.withGroup(node, group => this.setIconColor(group)),
            moveTreeItemToGroup: (node?: TreeNode) => this.withBookmark(node, bookmark => this.moveToGroup(bookmark)),
            moveTreeItemToCursor: (node?: TreeNode) => this.withBookmark(node, bookmark => this.moveToCursor(bookmark)),
            confirmTreeItemPosition: (node?: TreeNode) => this.withBookmark(node, bookmark => this.confirmPosition(bookmark)),

            exportBookmarks: () => exporter.exportBookmarks(),
            importBookmarks: () => importer.importBookmarks(),
            importOldBookmarks: () => this.importOldBookmarks(),
            deleteOldData: () => this.deleteOldData(),
        };
        return vscode.Disposable.from(...Object.entries(all).map(([name, run]) =>
            vscode.commands.registerCommand(commandPrefix + name, (...args) => {
                this.services.edits.flush();
                return run(...args);
            })
        ));
    }

    // -- bookmarks --

    private async toggleBookmark() {
        let { list } = this.services;
        let place = this.getCursorLines();
        if (place === undefined) {
            return;
        }
        let { document, file, lines } = place;
        let makePlan = () => planToggle(list, file, lines.map(({ line }) => line), list.activeGroup.id);
        let plan = makePlan();
        if (plan.action === 'add') {
            if (!await this.canAdd(file)) {
                return;
            }
            let isAsked = this.mustConfirm(plan.lines.length);
            if (isAsked) {
                if (!this.hasRoom(plan.lines.length) || !await confirmAdding(plan.lines.length)) {
                    return;
                }
                let present = await this.findLinesAgain(place);
                if (present === undefined) {
                    this.showUnavailable(file);
                    return;
                }
                ({ file, lines } = present);
            } else {
                lines = findLines(document, lines);
            }
            plan = makePlan();
            // the bookmarks can be on other lines than the user meant, or were added while the question was open
            if (plan.action !== 'add' && (isAsked || lines.some(({ uncertain }) => uncertain))) {
                return;
            }
            if (plan.action === 'add' && !this.hasRoom(plan.lines.length)) {
                return;
            }
        }
        await this.runToggle(plan, file, lines, list.activeGroup);
    }

    private async toggleLabeledBookmark() {
        let { list, settings } = this.services;
        let place = this.getCursorLines();
        if (place === undefined) {
            return;
        }
        let plan = planToggle(list, place.file, place.lines.map(({ line }) => line), list.activeGroup.id);
        if (plan.action !== 'add') {
            await this.runToggle(plan, place.file, place.lines, list.activeGroup);
            return;
        }
        if (!await this.canAdd(place.file)) {
            return;
        }

        let input = await vscode.window.showInputBox({
            placeHolder: 'label or label@@group or @@group',
            prompt: 'Enter label and/or group to be created',
            value: suggestLabel(place.selectedText),
            validateInput: value => {
                let name = parseLabelInput(value).group;
                return name === '' || list.findGroup(name) !== undefined ? undefined : this.groupNameProblem(name);
            },
        });
        let { label, group: groupName } = parseLabelInput(input ?? '');
        if (label === '' && groupName === '') {
            return;
        }
        // which lines get a bookmark. A new group has none yet.
        let findFree = ({ file, lines }: Pick<CursorPlace, 'file' | 'lines'>): ReadonlyArray<number> => {
            let numbers = lines.map(({ line }) => line);
            let group = groupName === '' ? list.activeGroup : list.findGroup(groupName);
            return label === '' ? [] : group === undefined ? numbers : linesForLabel(list, file, numbers, group.id, label);
        };
        let hasRoom = (count: number) => this.hasRoom(count, groupName !== '' && list.findGroup(groupName) === undefined ? 1 : 0);
        let count = findFree(place).length;
        if (!hasRoom(count) || this.mustConfirm(count) && !await confirmAdding(count)) {
            return;
        }
        let present = label === '' ? place : await this.findLinesAgain(place);
        if (present === undefined) {
            this.showUnavailable(place.file);
            return;
        }
        let { file, lines } = present;
        let free = findFree(present);
        if (!hasRoom(free.length)) {
            return;
        }
        list.change('user', () => {
            if (groupName !== '') {
                list.setActiveGroup(
                    (list.findGroup(groupName) ?? list.addGroup(groupName, settings.newGroupIcon(list.groups))).id
                );
            }
            if (label === '') {
                return;
            }
            this.addBookmarks(file, lines.filter(({ line }) => free.includes(line)), list.activeGroup, label);
            if (free.length === 0) {
                void vscode.window.showInformationMessage(
                    `Group "${escapeLinks(list.activeGroup.name)}" already has a bookmark with this label here.`
                );
            }
        });
    }

    private mustConfirm(count: number): boolean {
        let { confirmAddingMoreThan } = this.services.settings.values;
        return confirmAddingMoreThan > 0 && count > confirmAddingMoreThan;
    }

    // Shows a message if the workspace can't have this many more.
    private hasRoom(bookmarks: number, groups: number = 0): boolean {
        let limit = this.services.list.exceededLimit({ bookmarks, groups });
        if (limit !== undefined) {
            void vscode.window.showWarningMessage(limitText(limit));
        }
        return limit === undefined;
    }

    private showUnavailable(file: FileRef) {
        void vscode.window.showWarningMessage(
            `${escapeLinks(pathText(this.services.list, file))} is not available any more, so no bookmark was added.`
        );
    }

    private addBookmarks(file: FileRef, lines: ReadonlyArray<CursorLine>, group: Group, label: string | undefined) {
        let { list } = this.services;
        list.change('user', () => {
            for (let { line, column, text, presentText, uncertain } of lines) {
                list.addBookmark({
                    ...file, group: group.id, line, column, label, lineText: text, presentLineText: presentText, uncertain
                });
            }
        });
    }

    // After a popup, as the file can have changed in the meantime. Undefined if it is gone.
    private async findLinesAgain({ document, lines }: CursorPlace): Promise<Pick<CursorPlace, 'file' | 'lines'> | undefined> {
        let { folders, edits } = this.services;
        let locate = () => folders.locate(document.uri);
        let file = locate();
        let check = file === undefined ? 'missing' : await folders.checkFile(file);
        if (check === 'missing' || check === 'outside' || document.isClosed && check !== 'ok') {
            return undefined;
        }
        let present = document;
        if (document.isClosed) {
            try {
                present = await vscode.workspace.openTextDocument(document.uri);
            } catch {
                return undefined;
            }
        }
        edits.flush();
        file = locate(); // the folders can have changed too
        if (file === undefined) {
            return undefined;
        }
        return { file, lines: findLines(present, lines) };
    }

    private async runToggle(
        plan: TogglePlan, file: FileRef, lines: ReadonlyArray<CursorLine>, group: Group
    ) {
        let { list, pickers } = this.services;
        switch (plan.action) {
            case 'add':
                this.addBookmarks(file, lines.filter(({ line }) => plan.lines.includes(line)), group, undefined);
                break;
            case 'remove':
                list.deleteBookmarks(plan.bookmarks.map(({ id }) => id));
                break;
            case 'choose':
                this.deleteAll(await pickers.pickBookmarks(plan.bookmarks, {
                    placeHolder: 'there are several bookmarks here, select those to be deleted',
                    showGroups: false,
                    preview: false,
                }));
                break;
        }
    }

    // The lines of all cursors. Shows a message if the file can't have bookmarks. Before a bookmark is put into it,
    // canAdd has to be asked too.
    private getCursorLines(): CursorPlace | undefined {
        let editor = vscode.window.activeTextEditor;
        if (editor === undefined) {
            void vscode.window.showInformationMessage('Open a text file to add bookmarks.');
            return undefined;
        }

        let { document, selection } = editor;
        let lines = new Map<number, CursorLine>();
        for (let { start: { line, character } } of editor.selections) {
            if (!lines.has(line)) {
                lines.set(line, { line, column: character, text: normalizeLineText(document.lineAt(line).text) });
            }
        }
        let file = this.services.folders.locate(document.uri);
        if (file === undefined) {
            void vscode.window.showInformationMessage(refusal(document));
            return undefined;
        }
        return { document, file, lines: [...lines.values()], selectedText: document.getText(selection) };
    }

    // Shows a message if not. Bookmarks that are there already can always be removed.
    private async canAdd(file: FileRef): Promise<boolean> {
        let { folders, edits } = this.services;
        let isOutside = await folders.checkFile(file) === 'outside';
        if (isOutside) {
            void vscode.window.showInformationMessage(
                'This file is a link that leads out of the open folders. To bookmark it, open the folder it is in.'
            );
        }
        edits.flush();
        return !isOutside;
    }

    private async navigateToBookmark(ofAnyGroup: boolean) {
        let { list, pickers, navigator } = this.services;
        let picked = await pickers.pickBookmark(this.placed(ofAnyGroup ? undefined : list.activeGroup), {
            placeHolder: ofAnyGroup ? 'navigate to bookmark of any bookmark group' : 'navigate to bookmark',
            showGroups: ofAnyGroup,
            preview: true,
        });
        if (picked !== undefined) {
            await navigator.goTo(picked.id, { preview: false });
        }
    }

    private async deleteBookmark() {
        let { list, pickers } = this.services;
        this.deleteAll(await pickers.pickBookmarks(this.placed(list.activeGroup), {
            placeHolder: 'select bookmarks to be deleted', showGroups: false, preview: true,
        }));
    }

    private async moveBookmarksFromActiveGroup() {
        let { list, pickers } = this.services;
        let source = list.activeGroup;
        let target = await this.pickOtherGroup(source.id);
        if (target === undefined) {
            return;
        }
        let picked = await pickers.pickBookmarks(this.placed(source), {
            placeHolder: visibleText(`move bookmarks from ${source.name} into ${target.name}`), showGroups: false, preview: false,
        });
        this.moveAll(picked ?? [], target);
    }

    private async moveToGroup(bookmark: Bookmark) {
        let target = await this.pickOtherGroup(bookmark.group);
        if (target !== undefined) {
            this.moveAll([bookmark], target);
        }
    }

    private async pickOtherGroup(id: string): Promise<Group | undefined> {
        let { list, pickers } = this.services;
        if (list.groups.length < 2) {
            void vscode.window.showInformationMessage('There is no other group to move bookmarks into.');
            return undefined;
        }
        return pickers.pickGroup(
            'select destination group to move bookmarks into',
            list.groups.filter(group => group.id !== id).sort((a, b) => a.name.localeCompare(b.name))
        );
    }

    private async relabel({ id, label }: Bookmark) {
        let { list } = this.services;
        let input = await vscode.window.showInputBox({
            placeHolder: 'bookmark label', prompt: 'Enter new bookmark label, or nothing to remove it', value: label,
        });
        if (input !== undefined && list.getBookmark(id) !== undefined) {
            list.setLabel(id, input);
        }
    }

    private async moveToCursor({ id }: Bookmark) {
        let { list } = this.services;
        let place = this.getCursorLines();
        if (place === undefined || !await this.canAdd(place.file)) {
            return;
        }
        let bookmark = list.getBookmark(id);
        if (bookmark === undefined) {
            return;
        }
        let { state, uncertain } = bookmark;
        let [{ line, column, text, presentText, uncertain: isUnsure = false }] = findLines(place.document, place.lines);
        list.change('user', () => {
            // unless this corrects a position that was lost, it is about another line from now on
            if (state === 'placed' && !uncertain) {
                list.forgetPlacements([id]);
            }
            list.setPosition(id, {
                ...place.file, line, column, lineText: text, presentLineText: presentText, state: 'placed', uncertain: isUnsure
            });
        });
    }

    private async confirmPosition(bookmark: Bookmark) {
        let { list, folders, checks, edits, navigator } = this.services;
        let uri = folders.getUri(bookmark);
        if (uri === undefined || await folders.checkFile(bookmark) !== 'ok') {
            void vscode.window.showWarningMessage(`${escapeLinks(pathText(list, bookmark))} is not available.`);
            return;
        }
        let document = await vscode.workspace.openTextDocument(uri);
        await checks.check(bookmark);
        edits.flush();
        let { line, state, uncertain } = list.getBookmark(bookmark.id) ?? {};
        if (line === undefined || state !== 'placed') {
            return;
        }
        // the user has confirmed another line than the one it is on now
        if (uncertain && line !== bookmark.line) {
            if (await navigator.goTo(bookmark.id, { preview: true })) {
                void vscode.window.showInformationMessage(
                    'The file has changed, so the bookmark is on another line now. If this is the right one, confirm its position again.'
                );
            }
            return;
        }
        if (line >= document.lineCount) {
            void vscode.window.showWarningMessage('The file has become too short to have this line.');
            return;
        }
        list.setPosition(bookmark.id, { uncertain: false, lineText: normalizeLineText(document.lineAt(line).text) });
    }

    private async clearDormantBookmarks() {
        let { list } = this.services;
        let count = list.bookmarks.filter(({ state }) => state === 'dormant').length;
        if (count === 0) {
            void vscode.window.showInformationMessage('There are no dormant bookmarks.');
            return;
        }
        if (await confirm(
            `Delete ${countText(count, 'dormant bookmark')}?`, 'Delete',
            'They would come back if their file or line returned, for example after switching to another branch.'
        )) {
            this.deleteAll(list.bookmarks.filter(({ state }) => state === 'dormant'));
        }
    }

    // -- groups --

    private async selectGroup() {
        let { list, pickers } = this.services;
        let group = await pickers.pickGroup('select bookmark group');
        if (group !== undefined && list.getGroup(group.id) !== undefined) {
            list.setActiveGroup(group.id);
        }
    }

    private async addGroup() {
        let { list, settings } = this.services;
        let name = (await vscode.window.showInputBox({
            placeHolder: 'group name',
            prompt: 'Enter group name to create or switch to',
            validateInput: value => value.trim() === '' || list.findGroup(value.trim()) !== undefined
                ? undefined : this.groupNameProblem(value.trim()),
        }))?.trim();
        if (name && this.hasRoom(0, list.findGroup(name) === undefined ? 1 : 0)) {
            list.change('user', () => list.setActiveGroup(
                (list.findGroup(name) ?? list.addGroup(name, settings.newGroupIcon(list.groups))).id
            ));
        }
    }

    private async renameGroup({ id, name }: Group) {
        let { list } = this.services;
        let input = (await vscode.window.showInputBox({
            placeHolder: 'group name',
            prompt: 'Enter new group name',
            value: name,
            validateInput: value => value.trim() === '' ? undefined : this.groupNameProblem(value.trim(), id),
        }))?.trim();
        if (input && list.getGroup(id) !== undefined) {
            list.renameGroup(id, input);
        }
    }

    private async setIconShape(group: Group) {
        let { list, pickers, settings } = this.services;
        let icon = await pickers.pickShape(group, settings.values);
        if (icon !== undefined && list.getGroup(group.id) !== undefined) {
            list.setGroupIcon(group.id, icon);
        }
    }

    private async setIconColor(group: Group) {
        let { list, pickers, settings } = this.services;
        let color = await pickers.pickColor(group, settings.values);
        if (color !== undefined && list.getGroup(group.id) !== undefined) {
            list.setGroupIcon(group.id, { color });
        }
    }

    private async pickAndDeleteGroups() {
        let { pickers } = this.services;
        await this.deleteGroups(await pickers.pickGroups('select bookmark groups to be deleted') ?? []);
    }

    private async deleteGroups(groups: ReadonlyArray<Group>) {
        let { list, settings } = this.services;
        let counts = groups.map(group => list.countInGroup(group.id));
        let sum = (name: keyof typeof counts[number]) => counts.reduce((total, count) => total + count[name], 0);
        let dormant = sum('dormant');
        let missing = sum('inMissingFolders');
        let total = sum('placed') + dormant + missing;
        if (total > 0) {
            let details = [
                ...dormant > 0 ? [`Dormant: ${dormant}.`] : [],
                ...missing > 0 ? [`In folders that are no longer part of the workspace: ${missing}.`] : [],
            ];
            let name = groups.length === 1 ? `the group "${visibleText(groups[0].name)}"` : countText(groups.length, 'group');
            if (!await confirm(
                `Delete ${name} with ${countText(total, 'bookmark')}?`, 'Delete', details.join('\n') || undefined
            )) {
                return;
            }
        }
        list.change('user', () => {
            for (let { id } of groups) {
                if (list.getGroup(id) !== undefined) {
                    list.deleteGroup(id, settings.defaultGroup);
                }
            }
        });
    }

    // -- tree view --

    private async deleteTreeItem(node: TreeNode | undefined) {
        let { list } = this.services;
        if (node?.kind === 'group') {
            await this.withGroup(node, group => this.deleteGroups([group]));
        } else if (node?.kind === 'file') {
            let bookmarks = bookmarksBelow(list, node);
            if (bookmarks.length < 2
                || await confirm(`Delete ${bookmarks.length} bookmarks in ${pathText(list, node.file)}?`, 'Delete')) {
                this.deleteAll(bookmarks);
            }
        } else {
            this.withBookmark(node, bookmark => this.deleteAll([bookmark]));
        }
    }

    // The tree view can be a moment behind, so what an item refers to may be gone.
    private withGroup<T>(node: TreeNode | undefined, action: (group: Group) => T): T | undefined {
        let group = node?.kind === 'group' ? this.services.list.getGroup(node.group) : undefined;
        return group === undefined ? undefined : action(group);
    }

    private withBookmark<T>(node: TreeNode | undefined, action: (bookmark: Bookmark) => T): T | undefined {
        let bookmark = node?.kind === 'bookmark' ? this.services.list.getBookmark(node.bookmark) : undefined;
        return bookmark === undefined ? undefined : action(bookmark);
    }

    // -- data of version 1.x --

    private async importOldBookmarks() {
        let { list, settings, state } = this.services;
        let old = await readOldData(state, settings.defaultGroup);
        if (old === undefined) {
            void vscode.window.showInformationMessage(getOpenFolders().length === 0
                ? 'Open a folder first.' : 'There are no bookmarks from version 1.x in this workspace.');
            return;
        }
        let { data, migration } = old;
        let { added, alreadyPresent } = list.change('import', () => {
            let result = list.merge(data, ignoresCase);
            list.updateFolders(getOpenFolders(), ignoresCase);
            return result;
        });
        void vscode.window.showInformationMessage([
            `Added ${countText(added, 'bookmark')} from version 1.x.`,
            ...alreadyPresent > 0 ? [`Already present: ${alreadyPresent}.`] : [],
            ...migration.leftOut > 0 ? [`Left out, because they are outside the open folders: ${migration.leftOut}.`] : [],
        ].join(' '));
    }

    private async deleteOldData() {
        let { state } = this.services;
        if (!hasOldData(state)) {
            void vscode.window.showInformationMessage('There is no data from version 1.x in this workspace.');
            return;
        }
        if (await confirm(
            'Delete the bookmarks that version 1.x saved for this workspace?', 'Delete',
            'Your present bookmarks are not affected. After going back to version 1.x, there would be none.'
        )) {
            await deleteOldData(state);
            void vscode.window.showInformationMessage('The data of version 1.x was deleted.');
        }
    }

    // -- helpers --

    private placed(group: Group | undefined): Array<Bookmark> {
        return this.services.list.bookmarks.filter(
            bookmark => bookmark.state === 'placed' && (group === undefined || bookmark.group === group.id)
        );
    }

    private deleteAll(bookmarks: ReadonlyArray<Bookmark> | undefined) {
        this.services.list.deleteBookmarks((bookmarks ?? []).map(({ id }) => id));
    }

    // Some may have been deleted while the popup was open.
    private moveAll(bookmarks: ReadonlyArray<Bookmark>, target: Group) {
        let { list } = this.services;
        if (list.getGroup(target.id) !== undefined) {
            list.moveToGroup(bookmarks.map(({ id }) => id).filter(id => list.getBookmark(id) !== undefined), target.id);
        }
    }

    private groupNameProblem(name: string, except?: string): string | undefined {
        switch (this.services.list.checkGroupName(name, except)) {
            case 'too long': return `Choose a maximum ${maxGroupNameLength} character long group name.`;
            case 'taken': return 'The entered bookmark group name is already in use.';
            case 'invalid': return 'The group name contains characters that can\'t be used.';
            default: return undefined;
        }
    }
}

function confirmAdding(count: number): Promise<boolean> {
    return confirm(
        `Add ${countText(count, 'bookmark')}?`, 'Add',
        'Each line with a cursor gets one. The setting labeledBookmarks.confirmAddingMoreThan decides when you are asked.'
    );
}

function refusal({ uri, isUntitled }: vscode.TextDocument): string {
    if (isUntitled) {
        return 'Save the file in an open folder to add bookmarks.';
    }
    if (uri.scheme === 'vscode-notebook-cell') {
        return 'Notebook cells can\'t be bookmarked.';
    }
    let isOpenScheme = getOpenFolders().some(folder => vscode.Uri.parse(folder.uri).scheme === uri.scheme);
    return isOpenScheme || uri.scheme === 'file'
        ? 'Only files inside an open folder can be bookmarked. To bookmark this file, open the folder it is in.'
        : 'This is not a file of an open folder, so it can\'t be bookmarked.';
}

// Where lines are now, as their file can have changed while something was awaited.
function findLines(document: vscode.TextDocument, lines: ReadonlyArray<CursorLine>): ReadonlyArray<CursorLine> {
    let textAt = (line: number) => document.lineAt(line).text;
    let found = new Map<string, CursorLine>();
    for (let { column, ...before } of lines) {
        let { line, uncertain } = findAgain(before, { lineCount: document.lineCount, lineAt: textAt });
        let key = `${line} ${before.text}`;
        if (!found.has(key)) { // two lines with the same text can have become one
            let presentText = uncertain ? normalizeLineText(textAt(line)) : undefined;
            found.set(key, { line, column, text: before.text, presentText, uncertain });
        }
    }
    return [...found.values()];
}
