import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { BookmarkList } from './core/bookmark_list';
import { IgnoresCase, OpenFolder, relativePath } from './core/locations';
import { FileRef, fileKey, Folder, isSafeRelativePath, isSameName } from './core/model';
import { findIgnoresCase } from './storage/folder_case';
import { checkLocalFile, LocalFileCheck } from './storage/links';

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

// 'outside' if a link leads out of the open folders, whether anything is there or not.
// 'unknown' if it can't be checked now, for example because a disk or a remote folder can't be reached.
export type FileCheck = LocalFileCheck;

// Turns locations into a folder with a relative path and back. Everything that needs a location uses this.
export class WorkspaceFolders {
    private subscription: vscode.Disposable;
    private isDisposed = false;

    constructor(
        private readonly list: BookmarkList,
        private readonly ignoresCaseInFiles: IgnoresCase = ignoresCase // can be replaced for tests
    ) {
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

    // Undefined for files outside every folder. If the disk ignores the case, a file with bookmarks is found by any
    // spelling of its name, as VS Code can go on using an earlier one.
    public locate(uri: vscode.Uri): FileRef | undefined {
        let file = this.locateNew(uri);
        return file !== undefined && this.ignoresCase(file) ? this.list.withKnownCase(file) : file;
    }

    // As locate, but with the name exactly as given. For a file that gets this name.
    public locateNew(uri: vscode.Uri): FileRef | undefined {
        return locate(uri, this.list.folders);
    }

    // The file with its name as it is on the disk now, which can have changed in upper and lower case only.
    // The same as given if that can't be told, or if there is a link on the way to it.
    public async withPresentCase(file: FileRef): Promise<FileRef> {
        let uri = this.getUri(file);
        if (uri === undefined || !this.ignoresCase(file)) {
            return file;
        }
        try {
            let folder = this.list.getFolder(file.folder) as Folder;
            let [target, start] = await Promise.all([uri, vscode.Uri.parse(folder.uri)].map(({ fsPath }) => fs.realpath(fsPath)));
            let present = path.relative(start, target).split(path.sep).join('/');
            return isSameName(present, file.path, true) ? { folder: file.folder, path: present } : file;
        } catch {
            return file;
        }
    }

    private ignoresCase({ folder }: FileRef): boolean {
        let uri = this.list.getFolder(folder)?.uri;
        return uri !== undefined && vscode.Uri.parse(uri).scheme === 'file' && this.ignoresCaseInFiles(uri);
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
    public checkFile(file: FileRef): Promise<FileCheck> {
        return fileChecker(this.list.folders)(file);
    }

    // For documents that are open already, as VS Code opens files behind links too. Faster than checkFile for virtual
    // folders, which have no links that could be followed.
    public async leadsOutside(file: FileRef): Promise<boolean> {
        return this.getUri(file)?.scheme === 'file' && await this.checkFile(file) === 'outside';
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
// a remote folder can't be reached, don't count, and neither do those behind a link that leads outside.
export async function findMissingFiles(
    files: ReadonlyArray<FileRef>, folders: ReadonlyArray<Folder>
): Promise<(file: FileRef) => boolean> {
    let check = fileChecker(folders);
    let missing = new Set<string>();
    await Promise.all([...new Map(files.map(file => [fileKey(file), file]))].map(async ([key, file]) => {
        if (await check(file) === 'missing') {
            missing.add(key);
        }
    }));
    return file => missing.has(fileKey(file));
}

// Looks at each folder only once, so the result is for files that are checked together.
function fileChecker(folders: ReadonlyArray<Folder>): (file: FileRef) => Promise<FileCheck> {
    let areThere = new Map<string, Promise<boolean>>();
    let isThere = (folder: Folder) => {
        let result = areThere.get(folder.id) ?? isFolderThere(folder);
        areThere.set(folder.id, result);
        return result;
    };
    let realPaths: Promise<ReadonlyMap<string, string>> | undefined;
    return async file => {
        let uri = getUri(file, folders);
        if (uri === undefined) {
            return 'outside';
        }
        if (uri.scheme !== 'file') {
            return findFile(uri, () => isThere(folders.find(({ id }) => id === file.folder) as Folder));
        }
        realPaths ??= findRealPaths(folders);
        let paths = await realPaths;
        let folder = paths.get(file.folder);
        return folder === undefined ? 'unknown' : checkLocalFile(folder, file.path, [...paths.values()]);
    };
}

// Of the local folders that can be reached, by id.
async function findRealPaths(folders: ReadonlyArray<Folder>): Promise<ReadonlyMap<string, string>> {
    let paths = await Promise.all(folders.map(async ({ id, uri }): Promise<Array<[string, string]>> => {
        let { scheme, fsPath } = vscode.Uri.parse(uri);
        let real = scheme === 'file' ? await fs.realpath(fsPath).catch(() => undefined) : undefined;
        return real === undefined ? [] : [[id, real]];
    }));
    return new Map(paths.flat());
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

function getUri(file: FileRef, folders: ReadonlyArray<Folder>): vscode.Uri | undefined {
    let folder = folders.find(({ id }) => id === file.folder);
    if (folder === undefined || !isSafeRelativePath(file.path)) {
        return undefined;
    }
    let uri = vscode.Uri.joinPath(vscode.Uri.parse(folder.uri), file.path);
    return relativePath(folder.uri, uri.toString(), ignoresCase(folder.uri)) === file.path ? uri : undefined;
}
