import { promises as fs } from 'fs';
import * as path from 'path';

const maxLinks = 40; // on the way to one file, as links can lead in a circle

// 'missing' also if there is something else than a file, such as a directory or a named pipe. Reading from
// a pipe would wait forever. 'unknown' if it can't be told now.
export type LocalFileCheck = 'ok' | 'missing' | 'outside' | 'unknown';

// Where a path leads if links are followed, also if there is nothing.
type Walk =
    | { readonly result: 'there' }
    // nearest: the last directory on the way that is there. rest: what would come after it.
    | { readonly result: 'stopped', readonly isMissing: boolean, readonly nearest: string, readonly rest: ReadonlyArray<string> }
    | { readonly result: 'other share' };

// Checks a file on a local disk without reading it. The folders are the real paths of all open ones, and the file is
// relative to one of them. Whether anything exists outside of them is not revealed, as that is always 'outside'.
export async function checkLocalFile(
    folder: string, relative: string, folders: ReadonlyArray<string>
): Promise<LocalFileCheck> {
    let isInOne = (target: string) => folders.some(folder => isInside(target, folder));
    try {
        let walk = await followLinks(folder, relative.split('/'), folders);
        if (walk.result === 'other share') {
            return 'outside';
        }
        // the system is asked too, as it knows other names for the same place, for example in other case
        if (walk.result === 'stopped') {
            let target = path.join(await fs.realpath(walk.nearest), ...walk.rest);
            return !isInOne(target) ? 'outside' : walk.isMissing ? 'missing' : 'unknown';
        }
        let target = await fs.realpath(path.join(folder, relative));
        if (!isInOne(target)) {
            return 'outside';
        }
        return (await fs.stat(target)).isFile() ? 'ok' : 'missing';
    } catch {
        return 'unknown';
    }
}

// Follows one link after the other, so that each target is known before anything is looked up there.
async function followLinks(folder: string, parts: ReadonlyArray<string>, folders: ReadonlyArray<string>): Promise<Walk> {
    let current = folder; // never contains a link
    let waiting = [...parts];
    let links = 0;
    while (waiting.length > 0) {
        let part = waiting.shift() as string;
        if (part === '' || part === '.') {
            continue;
        }
        if (part === '..') {
            current = path.dirname(current);
            continue;
        }
        let next = path.join(current, part);
        let target: string | undefined;
        try {
            target = (await fs.lstat(next)).isSymbolicLink() ? await fs.readlink(next) : undefined;
        } catch (error) {
            let isMissing = ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
            return { result: 'stopped', isMissing, nearest: current, rest: [part, ...waiting] };
        }
        if (target === undefined) {
            current = next;
            continue;
        }
        if (++links > maxLinks) {
            return { result: 'stopped', isMissing: false, nearest: current, rest: [part] };
        }
        if (isOnOtherShare(target, folders)) {
            return { result: 'other share' };
        }
        if (path.isAbsolute(target)) {
            let { root } = path.parse(target);
            current = path.resolve(current, root);
            target = target.substring(root.length);
        }
        waiting.unshift(...target.split(path.sep === '\\' ? /[\\/]/ : '/'));
    }
    return { result: 'there' };
}

// Whether the target of a link is on a network share that no open folder is on. On Windows, looking up anything
// there can send the user's login hash to that server.
export function isOnOtherShare(
    target: string, folders: ReadonlyArray<string>, paths: Pick<typeof path, 'parse' | 'sep'> = path
): boolean {
    if (paths.sep !== '\\') {
        return false;
    }
    let share = (location: string) => paths.parse(
        location.replace(/\//g, '\\').replace(/^\\\\[?.]\\UNC\\/i, '\\\\').replace(/^\\\\[?.]\\(?=[a-z]:)/i, '')
    ).root.toLowerCase().replace(/\\$/, '');
    let targetShare = share(target);
    return targetShare.startsWith('\\\\') && !folders.some(folder => share(folder) === targetShare);
}

function isInside(target: string, folder: string): boolean {
    let relative = path.relative(folder, target);
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
