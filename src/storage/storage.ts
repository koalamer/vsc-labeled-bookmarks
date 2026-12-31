import * as path from 'path';
import { BookmarkList, ListChange, ListData } from '../core/bookmark_list';
import {
    hasLineText, parseBookmarks, parseTracking, removeLineText, serializeBookmarks, serializeCombined,
    SerializeOptions, serializeTracking
} from '../core/data_format';
import { CarryOver, CarryOverOffer, OwnCopy } from './carry_over';
import { ReadResult, SafeFile } from './safe_file';

const trackingDelay = 1000;

const viewKey = 'labeledBookmarks.view';
const copyKey = 'labeledBookmarks.copy';
const carryOverKey = 'labeledBookmarks.carryOver';

// The part of vscode.Memento that is needed here.
export interface KeyValueStore {
    get(key: string): unknown;
    update(key: string, value: unknown): PromiseLike<void>;
}

export interface ViewSettings {
    readonly activeGroup: string | undefined; // id
    readonly hideAll: boolean;
    readonly hideInactiveGroups: boolean;
}

export interface StorageOptions {
    readonly directory: string | undefined; // undefined if the window has no storage of its own
    readonly state: KeyValueStore;
    readonly carryOver: CarryOver | undefined;
    readonly isRemote: boolean;
    readonly onError: (error: unknown) => void; // everything that failed, for the log
    readonly onSaved: (isSaved: boolean) => void; // after each try to save bookmarks or tracking data
}

// Text of bookmarked lines that is still on the disk.
export interface SavedText {
    readonly damaged: number; // files that can only be deleted as a whole
}

export type LoadResult =
    {
        readonly result: 'ok';
        readonly data: ListData;
        readonly skipped: number; // invalid entries that were left out
        readonly damaged: boolean; // the file was damaged, and this is a copy
    }
    | { readonly result: 'missing' }
    | { readonly result: 'damaged' } // and there was no copy to use
    | { readonly result: 'newer' }; // saved by a newer version of the extension

// Loads and saves the bookmarks of a workspace. After loading a newer version's data, or if loading failed,
// it must not be attached to a list, as that would overwrite the data.
export class Storage {
    private readonly bookmarkFile: SafeFile | undefined;
    private readonly trackingFile: SafeFile | undefined;
    // Stays on until it is certain that no saved text gets lost by turning it off.
    private storeLineText = true;

    private list: BookmarkList | undefined;
    private subscription: { dispose: () => void } | undefined;
    private unsaved = { bookmarks: false, tracking: false };
    private timer: NodeJS.Timeout | undefined;
    private queue: Promise<void> = Promise.resolve();

    constructor(private readonly options: StorageOptions) {
        if (options.directory !== undefined) {
            this.bookmarkFile = new SafeFile(path.join(options.directory, 'bookmarks.json'));
            this.trackingFile = new SafeFile(path.join(options.directory, 'tracking.json'));
        }
    }

    public async load(): Promise<LoadResult> {
        if (this.bookmarkFile === undefined || this.trackingFile === undefined) {
            return this.loadCopy('missing');
        }

        let bookmarks = await this.bookmarkFile.read(parseBookmarks);
        if (bookmarks.result === 'newer') {
            return bookmarks;
        }
        // Damaged files are replaced as soon as there is a list. Without a file, the next start would look like the first.
        this.unsaved.bookmarks = !isIntact(bookmarks);
        if (bookmarks.result !== 'ok') {
            return this.loadCopy(bookmarks.result);
        }

        // losing tracking data never costs a bookmark, so it isn't worth a message
        let tracking = await this.trackingFile.read(parseTracking);
        if (tracking.result === 'newer') {
            return tracking;
        }
        this.unsaved.tracking = !isIntact(tracking);
        return {
            ...bookmarks,
            data: { ...bookmarks.data, trackedFiles: tracking.result === 'ok' ? tracking.data : [] },
        };
    }

    // Saves every change of the list from now on.
    public attach(list: BookmarkList) {
        this.list = list;
        this.subscription = list.onDidChange(change => this.onListChanged(change));
        void this.enqueue(() => this.saveChanges());
        void this.enqueue(() => this.saveCarryOver());
    }

    public saveAll(): Promise<void> {
        this.unsaved = { bookmarks: true, tracking: true };
        return this.flush();
    }

    // Has to be awaited when the window closes. Never fails: errors are reported by onError.
    public flush(): Promise<void> {
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        return this.enqueue(() => this.saveChanges());
    }

    public close(): Promise<void> {
        this.subscription?.dispose();
        return this.flush();
    }

    public async startSavingLineText() {
        if (!this.storeLineText) {
            this.storeLineText = true;
            this.unsaved.bookmarks ||= (this.list?.getData().bookmarks.length ?? 0) > 0;
            await this.flush();
        }
    }

    // Only if none is saved. Otherwise returns what there is, and goes on saving it, as the next save would remove it
    // before the user has decided.
    public async stopSavingLineText(): Promise<SavedText | undefined> {
        let saved: SavedText | undefined = { damaged: 0 }; // if looking for it fails
        await this.enqueue(async () => {
            saved = await this.findSavedText();
            if (saved === undefined) {
                this.storeLineText = false;
            }
        });
        return saved;
    }

    // Deletes it everywhere and doesn't save it any more. The bookmarks are kept, except in damaged files.
    // Returns whether that worked.
    public async deleteSavedText(): Promise<boolean> {
        let isDeleted = false;
        await this.enqueue(async () => {
            this.storeLineText = false;
            // a workspace without bookmarks needs no file
            if ((await this.bookmarkFile?.readAll() ?? []).some(({ isDamaged }) => !isDamaged)) {
                this.unsaved.bookmarks = true;
            }
            await this.saveChanges();
            let copy = this.options.state.get(copyKey);
            if (typeof copy === 'string') {
                this.updateState(copyKey, removeLineText(copy));
            }
            await this.bookmarkFile?.deleteDamaged();
            await this.options.carryOver?.deleteLineText();
            isDeleted = await this.findSavedText() === undefined;
        });
        return isDeleted;
    }

    private async findSavedText(): Promise<SavedText | undefined> {
        let files = [...await this.bookmarkFile?.readAll() ?? [], ...await this.options.carryOver?.readAll() ?? []];
        let copy = this.options.state.get(copyKey);
        return files.some(({ text }) => hasLineText(text)) || typeof copy === 'string' && hasLineText(copy)
            ? { damaged: files.filter(({ isDamaged }) => isDamaged).length } : undefined;
    }

    public loadView(): ViewSettings {
        let saved = this.options.state.get(viewKey) as Partial<Record<keyof ViewSettings, unknown>> | null | undefined;
        return {
            activeGroup: typeof saved?.activeGroup === 'string' ? saved.activeGroup : undefined,
            hideAll: saved?.hideAll === true,
            hideInactiveGroups: saved?.hideInactiveGroups === true,
        };
    }

    public saveView(view: Partial<ViewSettings>) {
        this.updateState(viewKey, { ...this.loadView(), ...view });
    }

    // The bookmarks that VS Code left behind when it switched to a new workspace. They are offered until
    // the user has answered, even if new bookmarks were added in the meantime.
    public async findCarryOver(hasOwnData: boolean): Promise<Array<CarryOverOffer>> {
        let state = this.options.state.get(carryOverKey);
        if (this.options.carryOver === undefined || state === 'done' || state !== 'pending' && hasOwnData) {
            return [];
        }
        let offers = await this.options.carryOver.findOffers();
        this.updateState(carryOverKey, offers.length > 0 ? 'pending' : 'done');
        return offers;
    }

    public carryOverAnswered() {
        this.updateState(carryOverKey, 'done');
    }

    // The bookmarks this folder or untitled workspace had before its storage was lost, until the user has answered.
    public async findOwnCopies(): Promise<Array<OwnCopy>> {
        return await this.options.carryOver?.findOwn() ?? [];
    }

    // Deletes them, but only once everything that was restored from them is saved.
    public ownCopiesAnswered(copies: ReadonlyArray<OwnCopy>): Promise<void> {
        return this.enqueue(async () => {
            await this.saveChanges();
            await this.options.carryOver?.deleteOwn(copies);
        });
    }

    public deleteOldCopies(): Promise<void> {
        return this.enqueue(async () => { await this.options.carryOver?.deleteOld(Date.now()); });
    }

    private async loadCopy(result: 'missing' | 'damaged'): Promise<LoadResult> {
        // for remote windows: the files are on the remote machine, which may have been rebuilt
        let copy = this.options.state.get(copyKey);
        let parsed = typeof copy === 'string' ? parseBookmarks(copy) : undefined;
        if (parsed?.result === 'ok') {
            return { ...parsed, damaged: result === 'damaged' };
        }
        if (parsed?.result === 'newer') {
            return parsed;
        }

        let own = await this.options.carryOver?.readOwn();
        if (own === undefined || own.result === 'newer') {
            return own ?? { result };
        }
        if (result === 'damaged') {
            this.unsaved.tracking = true;
            return { ...own, damaged: true };
        }
        // Perhaps the folder was replaced by another one, so the user is asked. It has to be set aside before
        // anything is saved. If that fails, the bookmarks can't be used, as the copy would be overwritten.
        await this.options.carryOver?.setAsideOwn();
        return { result };
    }

    private onListChanged(change: ListChange) {
        if (change.activeGroup) {
            this.saveView({ activeGroup: this.list?.activeGroup.id });
        }
        if (change.bookmarks.size > 0 || change.groups || change.folders) {
            this.unsaved.bookmarks = true;
        }
        if (change.tracking) {
            this.unsaved.tracking = true;
        }
        if (!this.unsaved.bookmarks && !this.unsaved.tracking) {
            return;
        }
        if (change.cause !== 'tracking') {
            void this.flush();
        } else {
            this.timer ??= setTimeout(() => { void this.flush(); }, trackingDelay);
        }
    }

    private async saveChanges() {
        let unsaved = this.unsaved;
        if (this.list === undefined || !unsaved.bookmarks && !unsaved.tracking) {
            return;
        }

        // both from the same moment
        this.unsaved = { bookmarks: false, tracking: false };
        let data = this.list.getData();
        let text = serializeBookmarks(data, this.serializeOptions());
        try {
            if (unsaved.bookmarks) {
                await this.bookmarkFile?.write(text);
            }
            if (unsaved.tracking) {
                await this.trackingFile?.write(serializeTracking(data.trackedFiles ?? []));
            }
        } catch (error) {
            // tried again with the next change, and when closing
            this.unsaved.bookmarks ||= unsaved.bookmarks;
            this.unsaved.tracking ||= unsaved.tracking;
            this.options.onSaved(false);
            throw error;
        }
        this.options.onSaved(true);

        await this.saveCarryOver();
        // last, as VS Code refuses it while the window closes
        if (unsaved.bookmarks && this.options.isRemote) {
            this.updateState(copyKey, text);
        }
    }

    // A problem with it must not look as if the bookmarks weren't saved.
    private async saveCarryOver() {
        let data = this.list?.getData();
        if (data === undefined) {
            return;
        }
        try {
            await this.options.carryOver?.save(serializeCombined(data, this.serializeOptions()), data.bookmarks.length === 0);
        } catch (error) {
            this.options.onError(error);
        }
    }

    private serializeOptions(): SerializeOptions {
        return { includeLineText: this.storeLineText, savedAt: new Date() };
    }

    // Not queued, as VS Code drops what is still waiting when the window closes.
    private updateState(key: string, value: unknown) {
        this.options.state.update(key, value).then(undefined, this.options.onError);
    }

    // One after the other, so that an older state can't overwrite a newer one.
    private enqueue(action: () => Promise<void>): Promise<void> {
        this.queue = this.queue.then(action).catch(error => this.options.onError(error));
        return this.queue;
    }
}

// False if there is something that saving replaces: a damaged file, or one with invalid entries.
function isIntact(read: ReadResult<unknown>): boolean {
    return read.result === 'missing' || read.result === 'ok' && !read.damaged && read.skipped === 0;
}
