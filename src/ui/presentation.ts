import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { IconOptions, iconSvg, svgToDataUri } from '../core/icons';
import { distinctNames } from '../core/locations';
import { Bookmark, FileRef, Group, GroupIcon } from '../core/model';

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
    return folders.length > 1 ? distinctNames(folders)[folders.findIndex(({ id }) => id === file.folder)] : undefined;
}

export function pathText(list: BookmarkList, file: FileRef): string {
    let name = folderName(list, file);
    return name === undefined ? file.path : `${name}: ${file.path}`;
}

// Popups and the status bar turn "$(name)" into an icon, which code such as "$(document)" can contain.
export function escapeIcons(text: string): string {
    return text.replace(/\$\([a-z0-9-]+(?:~[a-z]+)?\)/gi, '\\$&');
}

// Notifications turn "[text](command:...)" into a link that runs the command, and names can contain that. An invisible
// character prevents it. Needed for every name in a message, but not in modal dialogs, which show it as it is.
export function escapeLinks(text: string): string {
    return text.replace(/\](?=\()/g, ']\u200b');
}

export function countText(count: number, singular: string, plural: string = singular + 's'): string {
    return `${count} ${count === 1 ? singular : plural}`;
}

export function sortedGroups(list: BookmarkList): Array<Group> {
    return [...list.groups].sort((a, b) => a.name.localeCompare(b.name));
}
