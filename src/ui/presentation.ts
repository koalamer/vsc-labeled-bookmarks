import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { IconOptions, iconSvg, svgToDataUri } from '../core/icons';
import { distinctNames } from '../core/locations';
import { Bookmark, FileRef, Group, GroupIcon, normalizeLineText } from '../core/model';
import { WorkspaceFolders } from '../workspace_folders';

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

// The text of the line a bookmark is on now. An uncertain one has the text of the line it lost, so its present
// one is known only while the file is open.
export function presentLineText(folders: WorkspaceFolders, bookmark: Bookmark): string {
    if (bookmark.uncertain && bookmark.state === 'placed') {
        let uri = folders.getUri(bookmark)?.toString();
        let document = vscode.workspace.textDocuments.find(open => open.uri.toString() === uri);
        if (document !== undefined && bookmark.line < document.lineCount) {
            return normalizeLineText(document.lineAt(bookmark.line).text);
        }
    }
    return bookmark.lineText ?? '';
}

// Popups and the status bar turn "$(name)" into an icon, which code such as "$(document)" can contain.
export function escapeIcons(text: string): string {
    return text.replace(/\$\([a-z0-9~-]+\)/gi, '\\$&');
}

export function countText(count: number, singular: string, plural: string = singular + 's'): string {
    return `${count} ${count === 1 ? singular : plural}`;
}

export function sortedGroups(list: BookmarkList): Array<Group> {
    return [...list.groups].sort((a, b) => a.name.localeCompare(b.name));
}
