import * as vscode from 'vscode';
import { BookmarkList, ListData } from './core/bookmark_list';
import { GroupIcon } from './core/model';
import { convertOldData } from './core/old_data';
import { CarryOver, CarryOverOffer, OwnCopy } from './storage/carry_over';
import { KeyValueStore, Storage } from './storage/storage';
import {
    findMissingFiles, getOpenFolders, ignoresCase, learnCase, locatePath, systemIgnoresCase, WorkspaceFolders
} from './workspace_folders';

const oldKeys = {
    bookmarks: 'vscLabeledBookmarks.bookmarks',
    groups: 'vscLabeledBookmarks.groups',
    activeGroup: 'vscLabeledBookmarks.activeGroup',
    hideAll: 'vscLabeledBookmarks.hideAll',
    hideInactiveGroups: 'vscLabeledBookmarks.hideInactiveGroups',
};

export interface OpenOptions {
    readonly defaultGroup: { name: string } & GroupIcon;
    readonly storeLineText: boolean;
    readonly onError: (error: unknown) => void;
    readonly onSaved: (isSaved: boolean) => void;
}

export interface MigrationResult {
    readonly migrated: number;
    readonly leftOut: number;
}

// What the user should be told after opening a workspace, or asked.
export interface OpenedWorkspace {
    readonly result: 'ok';
    readonly list: BookmarkList;
    readonly folders: WorkspaceFolders;
    readonly storage: Storage;
    readonly damaged: 'no' | 'copy used' | 'lost';
    readonly skipped: number;
    readonly migration: MigrationResult | undefined;
    readonly carryOver: ReadonlyArray<CarryOverOffer>;
    readonly ownCopies: ReadonlyArray<OwnCopy>;
}

export type OpenResult =
    | OpenedWorkspace
    // In both cases nothing may be saved, so there are no bookmarks to work with.
    | { readonly result: 'newer' }
    | { readonly result: 'failed', readonly error: unknown };

type Context = Pick<vscode.ExtensionContext, 'storageUri' | 'globalStorageUri'> & { workspaceState: KeyValueStore };

// Loads everything first and creates the objects that depend on it afterwards.
export async function openWorkspace(context: Context, options: OpenOptions): Promise<OpenResult> {
    await learnCase();
    let open = getOpenFolders();
    let { workspaceFile } = vscode.workspace;
    let storage = new Storage({
        directory: context.storageUri?.fsPath,
        state: context.workspaceState,
        carryOver: new CarryOver(vscode.Uri.joinPath(context.globalStorageUri, 'carry-over').fsPath, {
            get folders() { return getOpenFolders(); },
            workspaceFile: workspaceFile?.toString(),
            isUntitled: workspaceFile?.scheme === 'untitled',
            ignoreCase: systemIgnoresCase,
        }),
        isRemote: vscode.env.remoteName !== undefined,
        onError: options.onError,
        onSaved: options.onSaved,
    });

    try {
        let loaded = await storage.load();
        if (loaded.result === 'newer') {
            return loaded;
        }
        // before anything is saved
        if (!options.storeLineText) {
            await storage.stopSavingLineText();
        }

        let old = loaded.result === 'missing'
            ? await readOldData(context.workspaceState, options.defaultGroup)
            : undefined;
        let data = loaded.result === 'ok' ? loaded.data : old?.data;
        let list = new BookmarkList(data ?? { folders: [], groups: [], bookmarks: [] }, options.defaultGroup);

        let isChanged = old !== undefined;
        let subscription = list.onDidChange(() => { isChanged = true; });
        list.updateFolders(open, ignoresCase);
        subscription.dispose();

        if (old !== undefined) {
            storage.saveView(old.view);
        }
        let { activeGroup } = storage.loadView();
        if (activeGroup !== undefined && list.getGroup(activeGroup) !== undefined) {
            list.setActiveGroup(activeGroup);
        }

        storage.attach(list);
        // a workspace without bookmarks needs no file yet
        if (isChanged && data !== undefined) {
            await storage.saveAll();
        }

        await learnCase(); // there can be other folders by now
        return {
            result: 'ok',
            list,
            folders: new WorkspaceFolders(list),
            storage,
            damaged: loaded.result === 'damaged' ? 'lost' : loaded.result === 'ok' && loaded.damaged ? 'copy used' : 'no',
            skipped: loaded.result === 'ok' ? loaded.skipped : 0,
            migration: old?.migration,
            ...await findCopies(storage, data !== undefined || loaded.result === 'damaged', options),
        };
    } catch (error) {
        return { result: 'failed', error };
    }
}

// Adds the bookmarks of a carry-over copy to the ones made since.
export function takeCarryOver({ list, storage }: OpenedWorkspace, offer: CarryOverOffer) {
    list.change('import', () => {
        list.merge(offer.data, ignoresCase);
        list.updateFolders(getOpenFolders(), ignoresCase);
    });
    storage.carryOverAnswered();
}

// Brings back what this folder had before its storage was lost, next to the bookmarks made since.
export function restoreOwnCopies({ list, storage, ownCopies }: OpenedWorkspace): Promise<void> {
    list.change('import', () => {
        ownCopies.forEach(({ data }) => list.merge(data, ignoresCase));
        list.updateFolders(getOpenFolders(), ignoresCase);
    });
    return storage.ownCopiesAnswered(ownCopies);
}

// The data of version 1.x, or undefined if there is none. It is left as it is, so that going back is possible.
// Without open folders none of the bookmarks could be taken over, so it has to wait until there is one.
export async function readOldData(
    state: KeyValueStore, defaultGroup: OpenOptions['defaultGroup']
): Promise<{ data: ListData, view: Parameters<Storage['saveView']>[0], migration: MigrationResult } | undefined> {
    let open = getOpenFolders();
    let old = {
        bookmarks: state.get(oldKeys.bookmarks),
        groups: state.get(oldKeys.groups),
        activeGroup: state.get(oldKeys.activeGroup),
    };
    if (open.length === 0 || old.bookmarks === undefined && old.groups === undefined) {
        return undefined;
    }

    let empty = new BookmarkList({ folders: [], groups: [], bookmarks: [] }, defaultGroup);
    empty.updateFolders(open, ignoresCase);
    let { folders } = empty;
    let { data, activeGroup, leftOut } = convertOldData(
        old, folders, fsPath => locatePath(fsPath, folders), defaultGroup
    );
    let isMissing = await findMissingFiles(data.bookmarks, folders);
    return {
        data: {
            ...data,
            bookmarks: data.bookmarks.map(
                bookmark => isMissing(bookmark) ? { ...bookmark, state: 'dormant' } : bookmark
            ),
        },
        view: {
            activeGroup,
            hideAll: state.get(oldKeys.hideAll) === true,
            hideInactiveGroups: state.get(oldKeys.hideInactiveGroups) === true,
        },
        migration: { migrated: data.bookmarks.length, leftOut },
    };
}

export async function deleteOldData(state: KeyValueStore) {
    for (let key of Object.values(oldKeys)) {
        await state.update(key, undefined);
    }
}

export function hasOldData(state: KeyValueStore): boolean {
    return Object.values(oldKeys).some(key => state.get(key) !== undefined);
}

// A problem with old copies must not keep the bookmarks from being used.
async function findCopies(
    storage: Storage, hasOwnData: boolean, options: OpenOptions
): Promise<Pick<OpenedWorkspace, 'carryOver' | 'ownCopies'>> {
    let orNone = (error: unknown) => {
        options.onError(error);
        return [];
    };
    let copies = {
        carryOver: await storage.findCarryOver(hasOwnData).catch(orNone),
        ownCopies: await storage.findOwnCopies().catch(orNone),
    };
    void storage.deleteOldCopies();
    return copies;
}
