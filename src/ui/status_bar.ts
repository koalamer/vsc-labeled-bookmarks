import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { countText, escapeIcons } from './presentation';
import { ViewState } from './view_state';

// The icon has the color of the text, as an item can have only one, and two items would have a gap between them.
export class StatusBar {
    private readonly item = vscode.window.createStatusBarItem('activeGroup', vscode.StatusBarAlignment.Left, 1);
    private readonly subscriptions: Array<{ dispose: () => void }>;

    constructor(private readonly list: BookmarkList, private readonly view: ViewState) {
        this.item.name = 'Active Bookmark Group';
        this.item.command = 'vsc-labeled-bookmarks.selectGroup';
        this.subscriptions = [list.onDidChange(() => this.update()), view.onDidChange(() => this.update())];
        this.update();
        this.item.show();
    }

    public dispose() {
        this.subscriptions.forEach(subscription => subscription.dispose());
        this.item.dispose();
    }

    private update() {
        let { activeGroup, groups } = this.list;
        let icon = activeGroup.shape === 'unicode'
            ? escapeIcons(activeGroup.unicodeMarker)
            : `$(labeled-bookmarks-${activeGroup.shape})`;

        let hidden = this.view.hideAll ? 'all icons hidden'
            : this.view.hideInactiveGroups ? 'icons of inactive groups hidden' : undefined;
        this.item.text = `${icon} ` + (hidden === undefined ? '' : '$(eye-closed) ')
            + `${escapeIcons(activeGroup.name)}: ${this.list.countInGroup(activeGroup.id).placed}`;

        this.item.tooltip = `Bookmarks: ${countText(groups.length, 'group')}, ${hidden ?? 'all icons visible'}`;
    }
}
