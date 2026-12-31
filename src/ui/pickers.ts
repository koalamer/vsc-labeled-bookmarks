import * as vscode from 'vscode';
import { BookmarkList, checkMarker } from '../core/bookmark_list';
import { Bookmark, Folder, getPresentLineText, Group, GroupIcon, vectorShapes, visibleText } from '../core/model';
import { Navigator } from './navigator';
import { bookmarkIconUri, countText, escapeIcons, folderName, iconUri, pathText, sortedGroups } from './presentation';
import { SettingValues } from './settings';

interface Item<T> extends vscode.QuickPickItem {
    readonly value: T;
}

export interface BookmarkPickOptions {
    readonly placeHolder: string;
    readonly showGroups: boolean;
    readonly preview: boolean; // go to each bookmark while moving through the list
}

// The popup lists. Each returns undefined if it was closed without choosing.
export class Pickers {
    constructor(
        private readonly list: BookmarkList,
        private readonly navigator: Navigator
    ) { }

    public async pickBookmark(
        bookmarks: ReadonlyArray<Bookmark>, options: BookmarkPickOptions
    ): Promise<Bookmark | undefined> {
        let { onDidSelectItem, finish } = this.previewer(options.preview);
        let picked = await vscode.window.showQuickPick(this.bookmarkItems(bookmarks, options.showGroups), {
            placeHolder: options.placeHolder, matchOnDescription: true, ignoreFocusOut: true, onDidSelectItem,
        });
        await finish(picked === undefined);
        return picked?.value;
    }

    public async pickBookmarks(
        bookmarks: ReadonlyArray<Bookmark>, options: BookmarkPickOptions
    ): Promise<ReadonlyArray<Bookmark> | undefined> {
        let { onDidSelectItem, finish } = this.previewer(options.preview);
        let picked = await vscode.window.showQuickPick(this.bookmarkItems(bookmarks, options.showGroups), {
            placeHolder: options.placeHolder, matchOnDescription: true, ignoreFocusOut: true, onDidSelectItem, canPickMany: true,
        });
        await finish(true);
        return picked?.map(({ value }) => value);
    }

    public async pickGroup(placeHolder: string, groups = sortedGroups(this.list)): Promise<Group | undefined> {
        return (await vscode.window.showQuickPick(this.groupItems(groups), { placeHolder }))?.value;
    }

    // The groups can also be those of an export, which need a description of their own.
    public async pickGroups(placeHolder: string, options: {
        readonly groups?: ReadonlyArray<Group>, readonly areAllPicked?: boolean, readonly describe?: (group: Group) => string
    } = {}): Promise<ReadonlyArray<Group> | undefined> {
        let { groups = sortedGroups(this.list), areAllPicked = false, describe } = options;
        let items = this.groupItems(groups).map(item => ({
            ...item, picked: areAllPicked, description: describe?.(item.value) ?? item.description
        }));
        let picked = await vscode.window.showQuickPick(
            items, { placeHolder, canPickMany: true, ignoreFocusOut: areAllPicked }
        );
        return picked?.map(({ value }) => value);
    }

    // All are ticked at first.
    public async pickFolders(placeHolder: string): Promise<ReadonlyArray<Folder> | undefined> {
        let count = (id: string) => this.list.bookmarks.filter(({ folder }) => folder === id).length;
        let picked = await vscode.window.showQuickPick(this.list.folders.map((folder): Item<Folder> => ({
            label: escapeIcons(folderName(this.list, { folder: folder.id, path: '' }) ?? folder.name),
            description: countText(count(folder.id), 'bookmark'),
            picked: true,
            value: folder,
        })), { placeHolder, canPickMany: true, ignoreFocusOut: true });
        return picked?.map(({ value }) => value);
    }

    public async pickShape(group: Group, settings: SettingValues): Promise<Partial<GroupIcon> | undefined> {
        type Icon = Pick<GroupIcon, 'shape' | 'unicodeMarker'>;
        let item = (label: string, value: Icon): Item<Icon | 'other'> => ({
            label: escapeIcons(label),
            description: value.shape === group.shape && value.unicodeMarker === group.unicodeMarker ? 'current' : undefined,
            iconPath: iconUri({ ...group, ...value }),
            value,
        });
        let separator = (label: string): Item<Icon | 'other'> => ({
            label, kind: vscode.QuickPickItemKind.Separator, value: group
        });
        let picked = (await vscode.window.showQuickPick([
            separator('vector'),
            ...vectorShapes.map(shape => item(shape, { shape, unicodeMarker: '' })),
            separator('unicode'),
            ...settings.unicodeMarkers.map(({ name, value }) => item(name, { shape: 'unicode', unicodeMarker: value })),
            { label: 'Other character…', value: 'other' as const },
        ], { placeHolder: `select the icon shape of group "${visibleText(group.name)}"` }))?.value;
        return picked === 'other' ? this.askMarker(group) : picked;
    }

    private async askMarker({ unicodeMarker }: Group): Promise<Partial<GroupIcon> | undefined> {
        let input = await vscode.window.showInputBox({
            placeHolder: 'character',
            prompt: 'Enter a character for the icon, such as an emoji',
            value: checkMarker(unicodeMarker) === undefined ? unicodeMarker : '',
            ignoreFocusOut: true, // the character may be copied from elsewhere
            validateInput: value => {
                switch (checkMarker(value)) {
                    case 'empty': return 'Enter a character that can be seen.';
                    case 'several': return 'Enter only one character.';
                    case 'too long': return 'This character is too long to be used as an icon.';
                    default: return undefined;
                }
            },
        });
        return input === undefined ? undefined : { shape: 'unicode', unicodeMarker: input };
    }

    public async pickColor(group: Group, settings: SettingValues): Promise<string | undefined> {
        return (await vscode.window.showQuickPick(settings.colors.map(({ name, value }): Item<string> => ({
            label: escapeIcons(name),
            description: value === group.color ? 'current' : undefined,
            // most emoji have their own colors, so they wouldn't show the difference
            iconPath: iconUri({ shape: group.shape === 'unicode' ? 'circle' : group.shape, color: value, unicodeMarker: '' }),
            value,
        })), { placeHolder: `select the icon color of group "${visibleText(group.name)}"` }))?.value;
    }

    private groupItems(groups: ReadonlyArray<Group>): Array<Item<Group>> {
        return groups.map(group => ({
            label: escapeIcons(group.name),
            description: countText(this.list.countInGroup(group.id).placed, 'bookmark')
                + (group.id === this.list.activeGroup.id ? ', active' : ''),
            iconPath: iconUri(group),
            value: group,
        }));
    }

    private bookmarkItems(bookmarks: ReadonlyArray<Bookmark>, showGroups: boolean): Array<Item<Bookmark>> {
        return bookmarks.map(bookmark => {
            let presentText = getPresentLineText(bookmark);
            let lineText = escapeIcons(presentText ?? '');
            let label = bookmark.label === undefined ? lineText : `$(tag) ${escapeIcons(bookmark.label)}\u2003${lineText}`;
            let description = [
                ...bookmark.label === undefined && presentText === '' ? ['empty line'] : [],
                ...showGroups ? [`(${escapeIcons(this.list.getGroup(bookmark.group)?.name ?? '')})`] : [],
            ].join(' ');
            return {
                label,
                description,
                detail: escapeIcons(`line ${bookmark.line + 1} - ${pathText(this.list, bookmark)}`),
                iconPath: bookmarkIconUri(this.list, bookmark),
                value: bookmark,
            };
        });
    }

    // Only the latest bookmark is previewed if the user moves faster than files open.
    private previewer(isEnabled: boolean) {
        if (!isEnabled) {
            return { onDidSelectItem: undefined, finish: async () => { } };
        }
        let goBack = this.navigator.rememberPlace();
        let latest: Bookmark | undefined;
        let previews: Promise<void> | undefined;
        let isFinished = false;
        return {
            onDidSelectItem: (item: vscode.QuickPickItem | string) => {
                let { value } = item as Item<Bookmark>;
                latest = value;
                previews = (previews ?? Promise.resolve()).then(async () => {
                    if (latest === value && !isFinished) {
                        await this.navigator.open(value.id, { preview: true, preserveFocus: true });
                    }
                });
            },
            finish: async (isReturning: boolean) => {
                isFinished = true;
                await previews;
                if (isReturning && previews !== undefined) {
                    await goBack();
                }
            },
        };
    }
}
