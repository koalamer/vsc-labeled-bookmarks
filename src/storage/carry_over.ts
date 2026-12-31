import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { ListData } from '../core/bookmark_list';
import { hasLineText, parseCombined, ParseResult, removeLineText } from '../core/data_format';
import { OpenFolder, outermostFolders } from '../core/locations';
import { deleteFile, ignoreMissing, isNotFound, renameFile, writeWhole } from './safe_file';

const maxAge = 90 * 24 * 60 * 60 * 1000;
const namePattern = /^(folder-[0-9a-f]{32}|workspace-[0-9a-f]{32}-[0-9a-f]{32}|unanswered-\d+-(folder|workspace)-[0-9a-f]{32})\.json$/;

export interface WindowInfo {
    readonly folders: ReadonlyArray<OpenFolder>; // all that are open now, in the order of the Explorer
    readonly workspaceFile: string | undefined; // the location, also given for untitled workspaces
    readonly isUntitled: boolean;
    readonly ignoreCase: boolean; // of the system, see comparable
}

export interface CarryOverOffer {
    readonly from: 'folder' | 'untitled workspace';
    readonly name: string; // of the folder, or of all folders of the workspace
    readonly data: ListData;
}

// The copy of this window's own folder or workspace, from before its storage was lost.
export interface OwnCopy {
    readonly fileName: string;
    readonly data: ListData;
}

// Copies of the bookmarks of single folders and untitled workspaces, in the extension's global storage folder.
// VS Code gives a window new, empty storage when a second folder is added or an untitled workspace is saved.
// The file names say what a copy belongs to, without revealing any path.
//
// A folder that was deleted and created again also gets new, empty storage. The window then finds its own copy,
// and the user is asked whether to restore it. Until the answer, the copy has another name, starting with
// "unanswered". So nothing that is saved or deleted meanwhile can touch it, and as long as there is such a file,
// the question is open. That needs no other record that could get lost.
export class CarryOver {
    // Of the single folder or untitled workspace. Stays the same while the window is open.
    private readonly ownId: string | undefined;

    constructor(private readonly directory: string, private readonly window: WindowInfo) {
        let { workspaceFile, isUntitled, folders } = window;
        if (workspaceFile === undefined && folders.length === 1) {
            this.ownId = this.folderId(folders[0]);
        } else if (workspaceFile !== undefined && isUntitled) {
            this.ownId = `workspace-${hash(workspaceFile)}`;
        }
    }

    // The folders of an untitled workspace can change while it is open.
    private get ownName(): string | undefined {
        if (this.ownId === undefined || this.window.folders.length === 0) {
            return undefined;
        }
        return this.ownId.startsWith('folder-') ? `${this.ownId}.json` : `${this.ownId}-${this.folderSet()}.json`;
    }

    // Without bookmarks, there is nothing to carry over.
    public async save(text: string, isEmpty: boolean) {
        let { ownName } = this;
        if (ownName === undefined) {
            return;
        }
        if (isEmpty) {
            await deleteFile(path.join(this.directory, ownName));
        } else {
            await writeWhole(path.join(this.directory, ownName), text);
        }

        // the same workspace with other folders
        if (ownName.startsWith('workspace-')) {
            await this.deleteCopies(name => name.startsWith(this.ownId + '-') && name !== ownName);
        }
    }

    // What this window saved the last time, for when its own files are damaged or gone.
    // Undefined if there is nothing in it that can be used.
    public async readOwn(): Promise<Exclude<ParseResult<ListData>, { result: 'invalid' }> | undefined> {
        let parsed = this.ownName === undefined ? undefined : await this.read(this.ownName);
        if (parsed === undefined || parsed.result === 'invalid') {
            return undefined;
        }
        return parsed.result === 'ok' && parsed.data.bookmarks.length === 0 ? undefined : parsed;
    }

    // Keeps the window's own copy until the user has answered.
    public async setAsideOwn() {
        if (this.ownName !== undefined) {
            await renameFile(
                path.join(this.directory, this.ownName),
                path.join(this.directory, `unanswered-${Date.now()}-${this.ownId}.json`)
            );
        }
    }

    // Those the user hasn't answered about yet, the oldest first. There can be several if the storage was lost again.
    public async findOwn(): Promise<Array<OwnCopy>> {
        let copies = new Array<OwnCopy>();
        for (let fileName of await this.listUnanswered(this.ownId)) {
            // the date of the file shows when the folder was last open
            await fs.utimes(path.join(this.directory, fileName), new Date(), new Date());
            let data = await this.readData(fileName);
            if (data !== undefined) {
                copies.push({ fileName, data });
            }
        }
        return copies;
    }

    public async deleteOwn(copies: ReadonlyArray<OwnCopy>) {
        for (let { fileName } of copies) {
            await deleteFile(path.join(this.directory, fileName));
        }
    }

    // All that belong to this window, answered or not. Damaged ones can't be restored.
    public async readAll(): Promise<Array<{ name: string, isDamaged: boolean, text: string }>> {
        let { ownId } = this;
        if (ownId === undefined) {
            return [];
        }
        let copies = new Array<{ name: string, isDamaged: boolean, text: string }>();
        for (let { name } of [...await this.list(), ...await this.list('.tmp')]) {
            if (name.startsWith(ownId) || name.startsWith('unanswered-') && name.includes(`-${ownId}.json`)) {
                let text = await fs.readFile(path.join(this.directory, name), 'utf8').catch(ignoreMissing);
                if (text !== undefined) {
                    copies.push({ name, isDamaged: !name.endsWith('.tmp') && removeLineText(text) === undefined, text });
                }
            }
        }
        return copies;
    }

    // The bookmarks in the copies are kept, except in damaged ones.
    public async deleteLineText() {
        for (let { name, text } of await this.readAll()) {
            let rest = name.endsWith('.tmp') ? undefined : removeLineText(text);
            if (rest === undefined) {
                await deleteFile(path.join(this.directory, name));
            } else if (hasLineText(text)) {
                await writeWhole(path.join(this.directory, name), rest);
            }
        }
    }

    // The copies this window could take over: that of an untitled workspace with the same folders first, the latest
    // one if there are several, then those of its folders. A single folder has its own storage and needs none.
    public async findOffers(): Promise<Array<CarryOverOffer>> {
        let { workspaceFile, folders } = this.window;
        if (workspaceFile === undefined || folders.length === 0) {
            return [];
        }

        let offers = new Array<CarryOverOffer>();
        let ending = `-${this.folderSet()}.json`;
        let sameFolders = (await this.list()).filter(
            ({ name }) => name.startsWith('workspace-') && name.endsWith(ending) && name !== this.ownName
        );
        for (let { name } of sameFolders.sort((a, b) => b.savedAt - a.savedAt)) {
            let data = await this.readData(name);
            if (data !== undefined) {
                offers.push({ from: 'untitled workspace', name: folders.map(folder => folder.name).join(', '), data });
                break;
            }
        }

        if (folders.length > 1) {
            for (let folder of folders) {
                let id = this.folderId(folder);
                for (let name of [id + '.json', ...(await this.listUnanswered(id)).reverse()]) {
                    let data = await this.readData(name);
                    if (data !== undefined) {
                        offers.push({ from: 'folder', name: folder.name, data });
                        break;
                    }
                }
            }
        }
        return offers;
    }

    // Opening a folder or workspace saves its copy again, so the date of the file shows when it was last open.
    public async deleteOld(now: number) {
        let own = [this.ownName, ...await this.listUnanswered(this.ownId)];
        await this.deleteCopies((name, savedAt) => !own.includes(name) && now - savedAt > maxAge);
    }

    private async readData(name: string): Promise<ListData | undefined> {
        let parsed = await this.read(name);
        return parsed?.result === 'ok' && parsed.data.bookmarks.length > 0 ? parsed.data : undefined;
    }

    private async read(name: string): Promise<ParseResult<ListData> | undefined> {
        let text: string;
        try {
            text = await fs.readFile(path.join(this.directory, name), 'utf8');
        } catch (error) {
            if (isNotFound(error)) {
                return undefined;
            }
            throw error;
        }
        return parseCombined(text);
    }

    private async listUnanswered(id: string | undefined): Promise<Array<string>> {
        return id === undefined ? [] : (await this.list())
            .map(({ name }) => name)
            .filter(name => name.startsWith('unanswered-') && name.endsWith(`-${id}.json`))
            .sort();
    }

    // With the temporary files that are left if saving was interrupted.
    private async deleteCopies(condition: (name: string, savedAt: number) => boolean) {
        for (let { name, savedAt } of [...await this.list(), ...await this.list('.tmp')]) {
            if (condition(name, savedAt)) {
                await deleteFile(path.join(this.directory, name));
            }
        }
    }

    private async list(ending = ''): Promise<Array<{ name: string, savedAt: number }>> {
        let copies = new Array<{ name: string, savedAt: number }>();
        for (let name of await fs.readdir(this.directory).catch(ignoreMissing) ?? []) {
            if (name.endsWith(ending) && namePattern.test(name.substring(0, name.length - ending.length))) {
                // another window may delete copies at the same time
                let stats = await fs.stat(path.join(this.directory, name)).catch(ignoreMissing);
                if (stats !== undefined) {
                    copies.push({ name, savedAt: stats.mtimeMs });
                }
            }
        }
        return copies;
    }

    private folderId(folder: OpenFolder): string {
        return `folder-${hash(this.comparable(folder.uri))}`;
    }

    // Folders inside others have no bookmarks of their own, so opening one doesn't make a new copy necessary.
    private folderSet(): string {
        let { folders, ignoreCase } = this.window;
        return hash(outermostFolders(folders, () => ignoreCase).map(folder => this.comparable(folder.uri)).sort().join('\n'));
    }

    // Goes by the system and not by the disk, as what is found out about a disk can differ from one start to the
    // next. The names of the copies would change with it, and they wouldn't be found any more.
    private comparable(uri: string): string {
        if (!this.window.ignoreCase || !/^file:/i.test(uri)) {
            return uri;
        }
        // letters outside ASCII are escaped, and everything else keeps the form it always had in these names
        return uri.replace(/(?:%[89a-f][0-9a-f])+/gi, escaped => {
            try {
                return encodeURIComponent(decodeURIComponent(escaped).toLowerCase());
            } catch {
                return escaped;
            }
        }).toLowerCase();
    }
}

function hash(text: string): string {
    return createHash('sha256').update(text).digest('hex').substring(0, 32);
}
