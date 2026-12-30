import { fileKey, FileRef, Folder, isSafeRelativePath, rebasePath } from './model';

// Which part of an export's folder corresponds to which folder of the workspace, or to which subfolder of one.
export interface FolderMapping {
    readonly from: string; // a subfolder of the export's folder, or empty for all of it
    readonly to: FileRef; // the path is empty for an open folder itself
}

export interface RatedMapping {
    readonly mapping: FolderMapping;
    readonly found: number; // how many of the sampled files are there
}

const maxDepth = 10;

// Undefined if the file is outside the part that is mapped.
export function mapPath({ from, to }: FolderMapping, path: string): FileRef | undefined {
    let result = rebasePath(path, from, to.path);
    return result !== undefined && isSafeRelativePath(result) ? { folder: to.folder, path: result } : undefined;
}

// Some of the files, spread over the whole list, as checking all of them could take long.
export function sampleFiles(paths: Iterable<string>, count: number): Array<string> {
    let all = [...new Set(paths)].sort();
    return all.length <= count
        ? all
        : Array.from({ length: count }, (_, i) => all[Math.floor(i * all.length / count)]);
}

// The open folder can be the export's folder, or any folder inside that has bookmarked files.
export function mappingsToFolder(paths: ReadonlyArray<string>, folder: string): Array<FolderMapping> {
    let parts = new Set(['']);
    for (let path of paths) {
        path.split('/').slice(0, -1).slice(0, maxDepth).reduce((parent, name) => {
            let part = parent === '' ? name : parent + '/' + name;
            parts.add(part);
            return part;
        }, '');
    }
    return [...parts].map(from => ({ from, to: { folder, path: '' } }));
}

// The export's folder can be a subfolder of an open one, if a bookmarked file was found deeper inside.
export function mappingToSubfolder(path: string, found: FileRef): FolderMapping | undefined {
    return found.path.endsWith('/' + path)
        ? { from: '', to: { folder: found.folder, path: found.path.slice(0, -path.length - 1) } }
        : undefined;
}

export async function rateMappings(
    mappings: ReadonlyArray<FolderMapping>, paths: ReadonlyArray<string>, exists: (file: FileRef) => Promise<boolean>
): Promise<Array<RatedMapping>> {
    let known = new Map<string, Promise<boolean>>();
    let isThere = (file: FileRef): Promise<boolean> => {
        let key = fileKey(file);
        let result = known.get(key) ?? exists(file);
        known.set(key, result);
        return result;
    };
    let rated = new Array<RatedMapping>();
    for (let mapping of mappings) {
        let files = paths.flatMap(path => mapPath(mapping, path) ?? []);
        rated.push({ mapping, found: (await Promise.all(files.map(isThere))).filter(result => result).length });
    }
    return rated;
}

// The best first. If the same number of files is there, a folder with the same name comes first, then whole folders.
export function sortMappings(
    rated: ReadonlyArray<RatedMapping>, name: string, folders: ReadonlyArray<Folder>
): Array<RatedMapping> {
    let hasOtherName = ({ mapping: { from, to } }: RatedMapping) =>
        Number(from !== '' || to.path !== '' || folders.find(({ id }) => id === to.folder)?.name !== name);
    let depth = ({ mapping: { from, to } }: RatedMapping) => (from + to.path).length;
    return [...rated].sort((a, b) =>
        b.found - a.found || hasOtherName(a) - hasOtherName(b) || depth(a) - depth(b)
    );
}

// Whether there is no need to ask: the only open folder with this name has most of the files.
export function isClearMapping(
    { mapping: { from, to }, found }: RatedMapping, sampled: number, name: string, folders: ReadonlyArray<Folder>
): boolean {
    let sameName = folders.filter(folder => folder.name === name);
    return from === '' && to.path === '' && sameName.length === 1 && sameName[0].id === to.folder && found * 2 > sampled;
}
