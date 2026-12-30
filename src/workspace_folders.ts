import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { BookmarkList } from './core/bookmark_list';
import { OpenFolder, relativePath } from './core/locations';
import { FileRef, fileKey, Folder, isSafeRelativePath } from './core/model';

// Disks on Windows and macOS usually don't tell upper and lower case apart. This is the system
// the files are on, as the extension runs there in remote windows too.
export const ignoreCase = process.platform === 'win32' || process.platform === 'darwin';

const checksAtOnce = 16;

export function getOpenFolders(): Array<OpenFolder> {
    return (vscode.workspace.workspaceFolders ?? []).map(({ name, uri }) => ({ name, uri: uri.toString() }));
}

// 'unknown' if it can't be checked now, for example because a disk or a remote folder can't be reached.
export type FileCheck = 'ok' | 'missing' | 'outside' | 'unknown';

// Turns locations into a folder with a relative path and back. Everything that needs a location uses this.
export class WorkspaceFolders {
    private subscription: vscode.Disposable;

    constructor(private readonly list: BookmarkList) {
        let update = () => this.list.updateFolders(getOpenFolders(), ignoreCase);
        this.subscription = vscode.workspace.onDidChangeWorkspaceFolders(update);
        update(); // they may have changed while the bookmarks were loaded
    }

    public dispose() {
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
        let folder = this.list.folders.find(folder => relativePath(folder.uri, uri.toString(), ignoreCase) === '');
        return folder === undefined ? this.locate(uri) : { folder: folder.id, path: '' };
    }

    // To be called before a file is read. Symbolic links inside a folder can lead out of it.
    public async checkFile(file: FileRef): Promise<FileCheck> {
        let uri = this.getUri(file);
        if (uri === undefined) {
            return 'outside';
        }
        if (uri.scheme !== 'file') {
            return (await findMissingFiles([file], this.list.folders))(file) ? 'missing' : 'ok';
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
    // Returns how many were left out, because the same bookmark was there already.
    public async moveMissingFolder(id: string, to: FileRef): Promise<number> {
        let moved = this.list.getData().bookmarks
            .filter(bookmark => bookmark.folder === id && bookmark.state === 'placed')
            .map(bookmark => ({
                id: bookmark.id,
                folder: to.folder,
                path: to.path === '' ? bookmark.path : to.path + '/' + bookmark.path,
            }));
        let missing = await findMissingFiles(moved, this.list.folders);

        return this.list.change('import', () => {
            let leftOut = this.list.moveMissingFolder(id, to);
            for (let bookmark of moved) {
                if (missing(bookmark) && this.list.getBookmark(bookmark.id) !== undefined) {
                    this.list.setPosition(bookmark.id, { state: 'dormant', uncertain: false });
                }
            }
            return leftOut;
        });
    }
}

export function locate(uri: vscode.Uri, folders: ReadonlyArray<Folder>): FileRef | undefined {
    for (let folder of folders) {
        let path = relativePath(folder.uri, uri.toString(), ignoreCase);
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
    let uris = new Map<string, vscode.Uri>();
    for (let file of files) {
        let uri = getUri(file, folders);
        if (uri !== undefined) {
            uris.set(fileKey(file), uri);
        }
    }

    let missing = new Set<string>();
    await Promise.all([...uris].map(async ([key, uri]) => {
        try {
            await vscode.workspace.fs.stat(uri);
        } catch (error) {
            if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
                missing.add(key);
            }
        }
    }));
    return file => missing.has(fileKey(file));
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
    return relativePath(folder.uri, uri.toString(), ignoreCase) === file.path ? uri : undefined;
}
