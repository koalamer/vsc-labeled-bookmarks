import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { ListData } from '../core/bookmark_list';
import { parseBookmarks } from '../core/data_format';
import { OpenFolder } from '../core/locations';
import { deleteFile, isNotFound, writeWhole } from './safe_file';

const maxAge = 90 * 24 * 60 * 60 * 1000;
const namePattern = /^(folder-[0-9a-f]{32}|workspace-[0-9a-f]{32}-[0-9a-f]{32})\.json$/;

export interface WindowInfo {
    readonly folders: ReadonlyArray<OpenFolder>; // all of them, in the order of the Explorer
    readonly workspaceFile: string | undefined; // the location, also given for untitled workspaces
    readonly isUntitled: boolean;
    readonly ignoreCase: boolean;
}

export interface CarryOverOffer {
    readonly from: 'folder' | 'untitled workspace';
    readonly name: string; // of the folder, or of all folders of the workspace
    readonly data: ListData;
}

// Copies of the bookmarks of single folders and untitled workspaces, in the extension's global storage folder.
// VS Code gives a window new, empty storage when a second folder is added or an untitled workspace is saved.
// The file names say what a copy belongs to, without revealing any path.
export class CarryOver {
    private readonly ownName: string | undefined;

    constructor(private readonly directory: string, private readonly window: WindowInfo) {
        let { workspaceFile, isUntitled, folders } = window;
        if (workspaceFile === undefined && folders.length === 1) {
            this.ownName = this.folderCopy(folders[0]);
        } else if (workspaceFile !== undefined && isUntitled && folders.length > 0) {
            this.ownName = `workspace-${hash(workspaceFile)}-${this.folderSet()}.json`;
        }
    }

    // Without bookmarks, there is nothing to carry over.
    public async save(text: string, isEmpty: boolean) {
        if (this.ownName === undefined) {
            return;
        }
        if (isEmpty) {
            await deleteFile(path.join(this.directory, this.ownName));
        } else {
            await writeWhole(path.join(this.directory, this.ownName), text);
        }

        // the same workspace with other folders
        let ownStart = this.ownName.substring(0, this.ownName.lastIndexOf('-') + 1);
        if (ownStart.startsWith('workspace-')) {
            await this.deleteCopies(name => name.startsWith(ownStart) && name !== this.ownName);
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
            let data = await this.read(name);
            if (data !== undefined) {
                offers.push({ from: 'untitled workspace', name: folders.map(folder => folder.name).join(', '), data });
                break;
            }
        }

        if (folders.length > 1) {
            for (let folder of folders) {
                let data = await this.read(this.folderCopy(folder));
                if (data !== undefined) {
                    offers.push({ from: 'folder', name: folder.name, data });
                }
            }
        }
        return offers;
    }

    // Opening a folder or workspace saves its copy again, so the date of the file shows when it was last open.
    public async deleteOld(now: number) {
        await this.deleteCopies((name, savedAt) => name !== this.ownName && now - savedAt > maxAge);
    }

    private async read(name: string): Promise<ListData | undefined> {
        let text: string;
        try {
            text = await fs.readFile(path.join(this.directory, name), 'utf8');
        } catch (error) {
            if (isNotFound(error)) {
                return undefined;
            }
            throw error;
        }
        let parsed = parseBookmarks(text);
        return parsed.result === 'ok' && parsed.data.bookmarks.length > 0 ? parsed.data : undefined;
    }

    private async deleteCopies(condition: (name: string, savedAt: number) => boolean) {
        for (let { name, savedAt } of await this.list()) {
            if (condition(name, savedAt)) {
                await deleteFile(path.join(this.directory, name));
            }
        }
    }

    private async list(): Promise<Array<{ name: string, savedAt: number }>> {
        let copies = new Array<{ name: string, savedAt: number }>();
        try {
            for (let name of await fs.readdir(this.directory)) {
                if (namePattern.test(name)) {
                    copies.push({ name, savedAt: (await fs.stat(path.join(this.directory, name))).mtimeMs });
                }
            }
        } catch (error) {
            // another window may delete copies at the same time
            if (!isNotFound(error)) {
                throw error;
            }
        }
        return copies;
    }

    private folderCopy(folder: OpenFolder): string {
        return `folder-${hash(this.comparable(folder.uri))}.json`;
    }

    private folderSet(): string {
        return hash(this.window.folders.map(folder => this.comparable(folder.uri)).sort().join('\n'));
    }

    private comparable(uri: string): string {
        return this.window.ignoreCase && /^file:/i.test(uri) ? uri.toLowerCase() : uri;
    }
}

function hash(text: string): string {
    return createHash('sha256').update(text).digest('hex').substring(0, 32);
}
