import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { Bookmark, FileRef, fileKey, getPresentLineText, Group, isSameFile, visibleText } from '../core/model';
import { findNearest, Place } from '../core/navigation';
import { WorkspaceFolders } from '../workspace_folders';
import { bookmarkIconUri, folderName, iconUri, pathText, sortedGroups } from './presentation';

const refreshDelay = 100;

type Section = 'activeGroup' | 'inactiveGroups' | 'files' | 'dormant';

const views: { readonly [section in Section]: string } = {
    'activeGroup': 'bookmarksByActiveGroup',
    'inactiveGroups': 'bookmarksByInactiveGroups',
    files: 'bookmarksByFile',
    dormant: 'dormantBookmarks',
};

interface GroupNode {
    readonly kind: 'group';
    readonly section: Section;
    readonly group: string;
}

interface FileNode {
    readonly kind: 'file';
    readonly section: Section;
    readonly parent: GroupNode | undefined;
    readonly file: FileRef;
}

interface BookmarkNode {
    readonly kind: 'bookmark';
    readonly parent: FileNode;
    readonly bookmark: string;
}

interface EmptyNode {
    readonly kind: 'empty';
    readonly parent: GroupNode;
}

export type TreeNode = GroupNode | FileNode | BookmarkNode | EmptyNode;

// The bookmarks shown below a group or file.
export function bookmarksBelow(list: BookmarkList, node: GroupNode | FileNode): ReadonlyArray<Bookmark> {
    let group = node.kind === 'group' ? node.group : node.parent?.group;
    let bookmarks = node.kind === 'group' ? list.bookmarks : list.inFile(node.file);
    return bookmarks.filter(bookmark =>
        (bookmark.state === 'dormant') === (node.section === 'dormant')
        && (group === undefined || bookmark.group === group)
    );
}

class SectionProvider implements vscode.TreeDataProvider<TreeNode> {
    public readonly emitter = new vscode.EventEmitter<void>();
    public readonly onDidChangeTreeData = this.emitter.event;

    constructor(
        private readonly section: Section,
        private readonly list: BookmarkList,
        private readonly folders: WorkspaceFolders
    ) { }

    public getParent(node: TreeNode): TreeNode | undefined {
        return node.kind === 'group' ? undefined : node.parent;
    }

    public getChildren(node?: TreeNode): Array<TreeNode> {
        if (node === undefined) {
            return this.getRoots();
        }
        switch (node.kind) {
            case 'group': {
                let files = this.getFiles(bookmarksBelow(this.list, node), node);
                return files.length > 0 ? files : [{ kind: 'empty', parent: node }];
            }
            case 'file':
                return bookmarksBelow(this.list, node).map(({ id }) => ({ kind: 'bookmark', parent: node, bookmark: id }));
            default:
                return [];
        }
    }

    // The ids let VS Code recognise the same item after a refresh.
    public getTreeItem(node: TreeNode): vscode.TreeItem {
        let item: vscode.TreeItem;
        switch (node.kind) {
            case 'group': item = this.groupItem(this.list.getGroup(node.group), node); break;
            case 'file': item = this.fileItem(node); break;
            case 'bookmark': item = this.bookmarkItem(this.list.getBookmark(node.bookmark)); break;
            case 'empty':
                item = new vscode.TreeItem(' ');
                item.description = 'none';
                item.tooltip = 'none';
                break;
        }
        item.id = nodeId(node);
        return item;
    }

    private getRoots(): Array<TreeNode> {
        let groupNodes = (groups: ReadonlyArray<Group>) => groups.map(
            (group): GroupNode => ({ kind: 'group', section: this.section, group: group.id })
        );
        switch (this.section) {
            case 'activeGroup':
                return groupNodes([this.list.activeGroup]);
            case 'inactiveGroups':
                return groupNodes(sortedGroups(this.list).filter(group => group.id !== this.list.activeGroup.id));
            case 'files':
                return this.getFiles(this.list.bookmarks.filter(({ state }) => state === 'placed'), undefined);
            case 'dormant':
                return groupNodes(sortedGroups(this.list)).filter(
                    node => bookmarksBelow(this.list, node as GroupNode).length > 0
                );
        }
    }

    // The bookmarks are sorted, so those of a file follow each other.
    private getFiles(bookmarks: ReadonlyArray<Bookmark>, parent: GroupNode | undefined): Array<TreeNode> {
        return bookmarks.filter((bookmark, i) => i === 0 || !isSameFile(bookmark, bookmarks[i - 1])).map(
            ({ folder, path }) => ({ kind: 'file', section: this.section, parent, file: { folder, path } })
        );
    }

    private groupItem(group: Group | undefined, { section }: GroupNode): vscode.TreeItem {
        let item = new vscode.TreeItem(visibleText(group?.name ?? ''), section === 'inactiveGroups'
            ? vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.Expanded);
        if (group !== undefined) {
            item.iconPath = iconUri(group);
            item.tooltip = `Group "${visibleText(group.name)}"`;
            item.contextValue = section === 'dormant' ? 'dormantGroup'
                : group.id === this.list.activeGroup.id ? 'activeGroup' : 'group';
        }
        return item;
    }

    private fileItem({ file, section }: FileNode): vscode.TreeItem {
        let item = new vscode.TreeItem(
            visibleText(file.path.substring(file.path.lastIndexOf('/') + 1)),
            section === 'files' ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded
        );
        item.resourceUri = this.folders.getUri(file);
        item.iconPath = vscode.ThemeIcon.File;
        item.description = folderName(this.list, file);
        item.tooltip = pathText(this.list, file);
        item.contextValue = 'file';
        return item;
    }

    private bookmarkItem(bookmark: Bookmark | undefined): vscode.TreeItem {
        if (bookmark === undefined) {
            return new vscode.TreeItem('');
        }
        let label = (bookmark.line + 1) + (bookmark.label === undefined ? '' : ': ' + visibleText(bookmark.label));
        let isDormant = bookmark.state === 'dormant';
        let state = isDormant ? 'dormant' : bookmark.uncertain ? 'uncertain' : '';
        let item = new vscode.TreeItem(label);
        item.iconPath = bookmarkIconUri(this.list, bookmark);
        item.description = [state, visibleText(getPresentLineText(bookmark) ?? '')].filter(Boolean).join(' · ');
        item.tooltip = `${pathText(this.list, bookmark)}: ${label}` + (state === '' ? '' : ` (${state})`);
        item.contextValue = state === '' ? 'bookmark' : state + 'Bookmark';
        if (!isDormant) {
            item.command = {
                title: 'jump to bookmark',
                command: 'vsc-labeled-bookmarks.jumpToBookmark',
                arguments: [bookmark.id, true],
            };
        }
        return item;
    }
}

// The sections in the side bar.
export class BookmarkTreeView {
    private readonly providers: ReadonlyArray<SectionProvider>;
    private readonly activeGroupView: vscode.TreeView<TreeNode>;
    private readonly subscriptions: Array<{ dispose: () => void }> = [];
    private timer: NodeJS.Timeout | undefined;
    private hasDormant: boolean | undefined;

    constructor(private readonly list: BookmarkList, folders: WorkspaceFolders) {
        let create = (section: Section) => {
            let provider = new SectionProvider(section, list, folders);
            let view = vscode.window.createTreeView(views[section], { treeDataProvider: provider });
            this.subscriptions.push(view, provider.emitter);
            return { provider, view };
        };
        let activeGroup = create('activeGroup');
        this.activeGroupView = activeGroup.view;
        this.providers = [
            activeGroup.provider, ...(['inactiveGroups', 'files', 'dormant'] as const).map(section => create(section).provider)
        ];
        this.subscriptions.push(list.onDidChange(() => {
            this.timer ??= setTimeout(() => this.refresh(), refreshDelay);
        }));
        this.updateContext();
    }

    public dispose() {
        clearTimeout(this.timer);
        this.subscriptions.forEach(subscription => subscription.dispose());
    }

    public refresh() {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.updateContext();
        this.providers.forEach(provider => provider.emitter.fire());
    }

    // Opens the view, and selects the bookmark that is closest to the cursor.
    public async show(place: Place | undefined) {
        let group: GroupNode = { kind: 'group', section: 'activeGroup', group: this.list.activeGroup.id };
        let bookmark = place === undefined ? undefined : findNearest(this.list, place);
        if (this.timer !== undefined) {
            this.refresh();
        }
        if (bookmark === undefined) {
            await this.activeGroupView.reveal(group);
            return;
        }
        let file: FileNode = {
            kind: 'file', section: 'activeGroup', parent: group, file: { folder: bookmark.folder, path: bookmark.path }
        };
        await this.activeGroupView.reveal({ kind: 'bookmark', parent: file, bookmark: bookmark.id });
    }

    private updateContext() {
        let hasDormant = this.list.bookmarks.some(({ state }) => state === 'dormant');
        if (hasDormant !== this.hasDormant) {
            this.hasDormant = hasDormant;
            void vscode.commands.executeCommand('setContext', 'labeledBookmarks.hasDormant', hasDormant);
        }
    }
}

function nodeId(node: TreeNode): string {
    switch (node.kind) {
        case 'group': return 'group ' + node.group;
        case 'file': return `file ${node.parent?.group ?? ''} ${fileKey(node.file)}`;
        case 'bookmark': return 'bookmark ' + node.bookmark;
        case 'empty': return 'empty ' + node.parent.group;
    }
}
