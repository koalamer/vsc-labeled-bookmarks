import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { Bookmark } from '../core/model';
import { Storage } from '../storage/storage';

// The two switches that hide icons in the editor. They have no other effect.
export class ViewState {
    private values: { hideAll: boolean, hideInactiveGroups: boolean };
    private readonly emitter = new vscode.EventEmitter<void>();
    public readonly onDidChange = this.emitter.event;

    constructor(private readonly list: BookmarkList, private readonly storage: Storage) {
        let { hideAll, hideInactiveGroups } = storage.loadView();
        this.values = { hideAll, hideInactiveGroups };
    }

    public dispose() {
        this.emitter.dispose();
    }

    public get hideAll(): boolean {
        return this.values.hideAll;
    }

    public get hideInactiveGroups(): boolean {
        return this.values.hideInactiveGroups;
    }

    public toggle(name: 'hideAll' | 'hideInactiveGroups') {
        this.values = { ...this.values, [name]: !this.values[name] };
        this.storage.saveView(this.values);
        this.emitter.fire();
    }

    public isIconVisible(bookmark: Bookmark): boolean {
        return !this.hideAll && (!this.hideInactiveGroups || bookmark.group === this.list.activeGroup.id);
    }
}
