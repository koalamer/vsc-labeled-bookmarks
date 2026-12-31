import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { IconOptions, iconSvg, svgToDataUri } from '../core/icons';
import { distinctNames } from '../core/locations';
import { Bookmark, FileRef, Group, GroupIcon, maxBookmarks, maxGroups, visibleText } from '../core/model';

export function iconUri(icon: GroupIcon, options?: IconOptions): vscode.Uri {
    return vscode.Uri.parse(svgToDataUri(iconSvg(icon, options)));
}

export function bookmarkIconUri(list: BookmarkList, bookmark: Bookmark): vscode.Uri {
    return iconUri(list.getGroup(bookmark.group) as Group, {
        variant: bookmark.state === 'dormant' ? 'dormant' : 'normal',
        uncertain: bookmark.state === 'placed' && bookmark.uncertain,
    });
}

// Undefined if there is only one folder, as its name says nothing then.
export function folderName(list: BookmarkList, file: FileRef): string | undefined {
    let { folders } = list;
    return folders.length > 1
        ? visibleText(distinctNames(folders)[folders.findIndex(({ id }) => id === file.folder)]) : undefined;
}

export function pathText(list: BookmarkList, file: FileRef): string {
    let name = folderName(list, file);
    let path = visibleText(file.path);
    return name === undefined ? path : `${name}: ${path}`;
}

// All names, labels and line texts have to go through one of the following two or visibleText before they are shown.

// Popups and the status bar turn "$(name)" into an icon, which code such as "$(document)" can contain.
export function escapeIcons(text: string): string {
    return visibleText(text).replace(/\$\([a-z0-9-]+(?:~[a-z]+)?\)/gi, '\\$&');
}

// Notifications turn "[text](command:...)" into a link that runs the command, and names can contain that. An invisible
// character prevents it. Needed for every name in a message, but not in modal dialogs, which show it as it is.
export function escapeLinks(text: string): string {
    return visibleText(text).replace(/\](?=\()/g, ']\u200b');
}

export function limitText(limit: 'bookmarks' | 'groups'): string {
    return limit === 'bookmarks'
        ? `A workspace can have at most ${maxBookmarks} bookmarks, so nothing was added. Dormant ones and those of missing folders count too.`
        : `A workspace can have at most ${maxGroups} groups, so nothing was added.`;
}

export function countText(count: number, singular: string, plural: string = singular + 's'): string {
    return `${count} ${count === 1 ? singular : plural}`;
}

export function sortedGroups(list: BookmarkList): Array<Group> {
    return [...list.groups].sort((a, b) => a.name.localeCompare(b.name));
}
