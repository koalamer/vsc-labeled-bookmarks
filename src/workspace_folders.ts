import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { BookmarkList } from './core/bookmark_list';
import { OpenFolder, relativePath } from './core/locations';
import { FileRef, fileKey, Folder, isSafeRelativePath } from './core/model';
import { findIgnoresCase } from './storage/folder_case';

// Disks on Windows and macOS usually don't tell upper and lower case apart. This is the system
// the files are on, as the extension runs there in remote windows too.
export const systemIgnoresCase = process.platform === 'win32' || process.platform === 'darwin';

const foundCases = new Map<string, boolean>(); // by location in lower case
const caseKey = (folder: string) => folder.toLowerCase();

const checksAtOnce = 16;

export function getOpenFolders(): Array<OpenFolder> {
    return (vscode.workspace.workspaceFolders ?? []).map(({ name, uri }) => ({ name, uri: uri.toString() }));
}

// Of the disk that a folder is on. Goes by the system if that isn't known.
export function ignoresCase(folder: string): boolean {
    return foundCases.get(caseKey(folder)) ?? systemIgnoresCase;
}

// Finds out what ignoresCase tells about the open folders. To be called before they are compared with others.
// Each folder is looked at once, so that the answer stays the same while the window is open.
export async function learnCase() {
    for (; ;) {
        let folders = getOpenFolders()
            .map(({ uri }) => uri)
            .filter(uri => vscode.Uri.parse(uri).scheme === 'file' && !foundCases.has(caseKey(uri)));
        if (folders.length === 0) {
            return;
        }
        await Promise.all(folders.map(async uri => {
            foundCases.set(caseKey(uri), await findIgnoresCase(vscode.Uri.parse(uri).fsPath) ?? systemIgnoresCase);
        }));
    }
}

// 'unknown' if it can't be checked now, for example because a disk or a remote folder can't be reached.
export type FileCheck = 'ok' | 'missing' | 'outside' | 'unknown';

// Turns locations into a folder with a relative path and back. Everything that needs a location uses this.
export class WorkspaceFolders {
    private subscription: vscode.Disposable;
    private isDisposed = false;

    constructor(private readonly list: BookmarkList) {
        let update = () => this.list.updateFolders(getOpenFolders(), ignoresCase);
        this.subscription = vscode.workspace.onDidChangeWorkspaceFolders(async () => {
            await learnCase();
            if (!this.isDisposed) {
                update();
            }
        });
        update(); // they may have changed while the bookmarks were loaded
    }

    public dispose() {
        this.isDisposed = true;
        this.subscription.dispose();
    }

    // Undefined for files outside every folder.
    public locate(uri: vscode.Uri): FileRef | undefined {
        return locate(uri, this.list.folders);
    }

    // Undefined if the folder is missing or the path leads out of it.
    // Symbolic links are not resolved, see checkFile.
    public getUri(file: FileRef): vscode.Uri | undefined {
        return getUri(file, this.list.folders);
    }

    // As locate, but the path is empty for an open folder itself.
    public locateFolder(uri: vscode.Uri): FileRef | undefined {
        let folder = this.list.folders.find(folder => relativePath(folder.uri, uri.toString(), ignoresCase(folder.uri)) === '');
        return folder === undefined ? this.locate(uri) : { folder: folder.id, path: '' };
    }

    // To be called before a file is read. Symbolic links inside a folder can lead out of it.
    public async checkFile(file: FileRef): Promise<FileCheck> {
        let uri = this.getUri(file);
        if (uri === undefined) {
            return 'outside';
        }
        if (uri.scheme !== 'file') {
            let folder = this.list.getFolder(file.folder) as Folder;
            return findFile(uri, () => isFolderThere(folder));
        }

        let realPaths = new Map(await Promise.all(
            this.list.folders.filter(folder => vscode.Uri.parse(folder.uri).scheme === 'file').map(async ({ id, uri }) =>
                [id, await fs.realpath(vscode.Uri.parse(uri).fsPath).catch(() => undefined)] as const
            )
        ));
        try {
            let target = await fs.realpath(uri.fsPath);
            return [...realPaths.values()].some(folder => folder !== undefined && isInside(target, folder)) ? 'ok' : 'outside';
        } catch (error) {
            let isGone = ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
            return isGone && realPaths.get(file.folder) !== undefined ? 'missing' : 'unknown';
        }
    }

    // The files, by fileKey, that are missing or behind a link that leads out of the open folders. The two are not told
    // apart, as nothing outside may be found out. Those that can't be checked now don't count.
    public async findUnavailable(files: ReadonlyArray<FileRef>): Promise<ReadonlySet<string>> {
        let waiting = [...files];
        let unavailable = new Set<string>();
        let next = async () => {
            for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
                if (['missing', 'outside'].includes(await this.checkFile(file))) {
                    unavailable.add(fileKey(file));
                }
            }
        };
        await Promise.all(Array.from({ length: checksAtOnce }, next));
        return unavailable;
    }

    // As for bookmarks of a missing folder that was renamed or moved. Those whose file isn't there become dormant.
    // Bookmarks are left out if the same one was there already. Undefined if one of the folders was opened or closed
    // in the meantime, so that nothing could be moved.
    public async moveMissingFolder(id: string, to: FileRef): Promise<{ moved: number, leftOut: number } | undefined> {
        let bookmarks = () => this.list.getData().bookmarks.filter(({ folder }) => folder === id);
        let moved = bookmarks()
            .filter(({ state }) => state === 'placed')
            .map(bookmark => ({
                id: bookmark.id,
                folder: to.folder,
                path: to.path === '' ? bookmark.path : to.path + '/' + bookmark.path,
            }));
        let missing = await findMissingFiles(moved, this.list.folders);
        let isIn = (folders: ReadonlyArray<Folder>, id: string) => folders.some(folder => folder.id === id);
        if (!isIn(this.list.missingFolders, id) || !isIn(this.list.folders, to.folder)) {
            return undefined;
        }

        return this.list.change('import', () => {
            let count = bookmarks().length;
            let leftOut = this.list.moveMissingFolder(id, to);
            for (let bookmark of moved) {
                if (missing(bookmark) && this.list.getBookmark(bookmark.id) !== undefined) {
                    this.list.setPosition(bookmark.id, { state: 'dormant', uncertain: false });
                }
            }
            return { moved: count - leftOut, leftOut };
        });
    }
}

export function locate(uri: vscode.Uri, folders: ReadonlyArray<Folder>): FileRef | undefined {
    for (let folder of folders) {
        let path = relativePath(folder.uri, uri.toString(), ignoresCase(folder.uri));
        if (path !== undefined && isSafeRelativePath(path)) {
            return { folder: folder.id, path };
        }
    }
    return undefined;
}

// Version 1.x saved only the path of a file, without saying what kind of folder it was in.
export function locatePath(fsPath: string, folders: ReadonlyArray<Folder>): FileRef | undefined {
    let uri = vscode.Uri.file(fsPath);
    for (let folder of folders) {
        let folderUri = vscode.Uri.parse(folder.uri);
        let file = locate(folderUri.scheme === 'file' ? uri : folderUri.with({ path: uri.path }), [folder]);
        if (file !== undefined) {
            return file;
        }
    }
    return undefined;
}

// Tells which of the files are certainly gone. Those that can't be checked now, for example because
// a remote folder can't be reached, don't count.
export async function findMissingFiles(
    files: ReadonlyArray<FileRef>, folders: ReadonlyArray<Folder>
): Promise<(file: FileRef) => boolean> {
    let uris = new Map<string, { uri: vscode.Uri, folder: string }>();
    for (let file of files) {
        let uri = getUri(file, folders);
        if (uri !== undefined) {
            uris.set(fileKey(file), { uri, folder: file.folder });
        }
    }

    let checks = new Map<string, Promise<boolean>>(); // each folder only once
    let isThere = (id: string) => {
        let folder = folders.find(folder => folder.id === id) as Folder;
        let check = checks.get(id) ?? isFolderThere(folder);
        checks.set(id, check);
        return check;
    };
    let missing = new Set<string>();
    await Promise.all([...uris].map(async ([key, { uri, folder }]) => {
        if (await findFile(uri, () => isThere(folder)) === 'missing') {
            missing.add(key);
        }
    }));
    return file => missing.has(fileKey(file));
}

// A file is only missing if its folder can be reached. If a disk isn't connected, nothing is found on it either.
async function findFile(uri: vscode.Uri, isFolderThere: () => Promise<boolean>): Promise<'ok' | 'missing' | 'unknown'> {
    try {
        await vscode.workspace.fs.stat(uri);
        return 'ok';
    } catch (error) {
        let isGone = error instanceof vscode.FileSystemError && error.code === 'FileNotFound';
        return isGone && await isFolderThere() ? 'missing' : 'unknown';
    }
}

async function isFolderThere({ uri }: Folder): Promise<boolean> {
    try {
        await vscode.workspace.fs.stat(vscode.Uri.parse(uri));
        return true;
    } catch {
        return false;
    }
}

function isInside(target: string, folder: string): boolean {
    let relative = path.relative(folder, target);
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function getUri(file: FileRef, folders: ReadonlyArray<Folder>): vscode.Uri | undefined {
    let folder = folders.find(({ id }) => id === file.folder);
    if (folder === undefined || !isSafeRelativePath(file.path)) {
        return undefined;
    }
    let uri = vscode.Uri.joinPath(vscode.Uri.parse(folder.uri), file.path);
    return relativePath(folder.uri, uri.toString(), ignoresCase(folder.uri)) === file.path ? uri : undefined;
}
