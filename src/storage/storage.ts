import * as path from 'path';
import { BookmarkList, ListChange, ListData } from '../core/bookmark_list';
import {
    parseBookmarks, parseTracking, serializeBookmarks, serializeCombined, SerializeOptions, serializeTracking
} from '../core/data_format';
import { CarryOver, CarryOverOffer } from './carry_over';
import { SafeFile } from './safe_file';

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
    readonly storeLineText: boolean;
    readonly onError: (error: unknown) => void;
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
    private storeLineText: boolean;

    private list: BookmarkList | undefined;
    private subscription: { dispose: () => void } | undefined;
    private unsaved = { bookmarks: false, tracking: false };
    private timer: NodeJS.Timeout | undefined;
    private queue: Promise<void> = Promise.resolve();

    constructor(private readonly options: StorageOptions) {
        this.storeLineText = options.storeLineText;
        if (options.directory !== undefined) {
            this.bookmarkFile = new SafeFile(path.join(options.directory, 'bookmarks.json'));
            this.trackingFile = new SafeFile(path.join(options.directory, 'tracking.json'));
        }
    }

    public async load(): Promise<LoadResult> {
        if (this.bookmarkFile === undefined || this.trackingFile === undefined) {
            return { result: 'missing' };
        }

        let bookmarks = await this.bookmarkFile.read(parseBookmarks);
        if (bookmarks.result === 'newer') {
            return bookmarks;
        }
        if (bookmarks.result !== 'ok') {
            return this.loadCopy(bookmarks.result);
        }

        // losing tracking data never costs a bookmark, so it isn't worth a message
        let tracking = await this.trackingFile.read(parseTracking);
        if (tracking.result === 'newer') {
            return tracking;
        }
        return {
            ...bookmarks,
            data: { ...bookmarks.data, trackedFiles: tracking.result === 'ok' ? tracking.data : [] },
        };
    }

    // Saves every change of the list from now on.
    public attach(list: BookmarkList) {
        this.list = list;
        this.subscription = list.onDidChange(change => this.onListChanged(change));
        this.enqueue(() => this.saveCarryOver());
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

    // Turning it off removes the text that was saved before.
    public async setStoreLineText(storeLineText: boolean) {
        if (storeLineText === this.storeLineText) {
            return;
        }
        this.storeLineText = storeLineText;
        this.unsaved.bookmarks = true;
        await this.flush();
        if (!storeLineText) {
            await this.enqueue(async () => { await this.bookmarkFile?.deleteDamaged(); });
        }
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

    public deleteOldCopies(): Promise<void> {
        return this.enqueue(async () => { await this.options.carryOver?.deleteOld(Date.now()); });
    }

    // For remote windows: the files are on the remote machine, which may have been rebuilt.
    private loadCopy(result: 'missing' | 'damaged'): LoadResult {
        let copy = this.options.state.get(copyKey);
        if (typeof copy !== 'string') {
            return { result };
        }
        let parsed = parseBookmarks(copy);
        if (parsed.result === 'ok') {
            return { ...parsed, damaged: result === 'damaged' };
        }
        return parsed.result === 'newer' ? parsed : { result };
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
        try {
            if (unsaved.bookmarks) {
                let text = this.serialize(data);
                await this.bookmarkFile?.write(text);
                if (this.options.isRemote) {
                    await this.options.state.update(copyKey, text);
                }
            }
            if (unsaved.tracking) {
                await this.trackingFile?.write(serializeTracking(data.trackedFiles ?? []));
            }
        } catch (error) {
            // tried again with the next change, and when closing
            this.unsaved.bookmarks ||= unsaved.bookmarks;
            this.unsaved.tracking ||= unsaved.tracking;
            throw error;
        }
        await this.saveCarryOver();
    }

    private async saveCarryOver() {
        let data = this.list?.getData();
        if (data !== undefined) {
            await this.options.carryOver?.save(serializeCombined(data, this.serializeOptions()), data.bookmarks.length === 0);
        }
    }

    private serialize(data: ListData): string {
        return serializeBookmarks(data, this.serializeOptions());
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
