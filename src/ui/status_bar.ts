import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { countText, escapeIcons } from './presentation';
import { ViewState } from './view_state';

// Two items beside each other, as one item can have only one color.
export class StatusBar {
    private readonly icon = vscode.window.createStatusBarItem('activeGroupIcon', vscode.StatusBarAlignment.Left, 1.001);
    private readonly text = vscode.window.createStatusBarItem('activeGroup', vscode.StatusBarAlignment.Left, 1);
    private readonly subscriptions: Array<{ dispose: () => void }>;

    constructor(private readonly list: BookmarkList, private readonly view: ViewState) {
        this.icon.name = 'Active Bookmark Group (Icon)';
        this.text.name = 'Active Bookmark Group';
        for (let item of [this.icon, this.text]) {
            item.command = 'vsc-labeled-bookmarks.selectGroup';
        }
        this.subscriptions = [list.onDidChange(() => this.update()), view.onDidChange(() => this.update())];
        this.update();
        this.icon.show();
        this.text.show();
    }

    public dispose() {
        this.subscriptions.forEach(subscription => subscription.dispose());
        this.icon.dispose();
        this.text.dispose();
    }

    private update() {
        let { activeGroup, groups } = this.list;
        this.icon.text = activeGroup.shape === 'unicode'
            ? escapeIcons(activeGroup.unicodeMarker)
            : `$(labeled-bookmarks-${activeGroup.shape})`;
        this.icon.color = '#' + activeGroup.color;

        let hidden = this.view.hideAll ? 'all icons hidden'
            : this.view.hideInactiveGroups ? 'icons of inactive groups hidden' : undefined;
        this.text.text = (hidden === undefined ? '' : '$(eye-closed) ')
            + `${escapeIcons(activeGroup.name)}: ${this.list.countInGroup(activeGroup.id).placed}`;

        let tooltip = `Bookmarks: ${countText(groups.length, 'group')}, ${hidden ?? 'all icons visible'}`;
        this.icon.tooltip = tooltip;
        this.text.tooltip = tooltip;
    }
}
