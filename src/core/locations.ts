// Compares the locations of folders and files. All of them are given as text, in the form that
// the toString() of a vscode.Uri returns: special characters are escaped, slashes are not.

export interface OpenFolder {
    readonly name: string;
    readonly uri: string;
}

// The path of a file or folder relative to a folder. Empty if they are the same, undefined if it is not inside.
// ignoreCase is for the disks of Windows and macOS, and has no effect on other kinds of locations.
export function relativePath(folder: string, uri: string, ignoreCase: boolean): string | undefined {
    let [folderPath, folderRest] = splitUri(folder);
    let [path, rest] = splitUri(uri);
    if (folderRest !== rest) {
        return undefined;
    }

    let start = folderPath.replace(/\/$/, '') + '/';
    let isSame = ignoreCase && /^file:/i.test(folderPath)
        ? (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
        : (a: string, b: string) => a === b;
    if (isSame(path, start) || isSame(path + '/', start)) {
        return '';
    }
    if (!isSame(path.substring(0, start.length), start)) {
        return undefined;
    }
    try {
        return decodeURIComponent(path.substring(start.length)).replace(/\/$/, '');
    } catch {
        return undefined;
    }
}

export function isSameLocation(a: string, b: string, ignoreCase: boolean): boolean {
    return relativePath(a, b, ignoreCase) === '';
}

// Leaves out folders that lie inside another one, and repeated ones.
export function outermostFolders(folders: ReadonlyArray<OpenFolder>, ignoreCase: boolean): Array<OpenFolder> {
    return folders.filter((folder, i) => !folders.some((other, j) => {
        let path = relativePath(other.uri, folder.uri, ignoreCase);
        return path !== undefined && (path !== '' || j < i);
    }));
}

// The names to show for folders. Those with the same name get as much of their path as tells them apart, as in
// "src (client)".
export function distinctNames(folders: ReadonlyArray<OpenFolder>): Array<string> {
    let parents = folders.map(({ uri }) => splitUri(uri)[0].split('/').filter(part => part !== '').slice(1, -1).map(decode));
    return folders.map(({ name }, i) => {
        let others = folders.flatMap((other, j) => j !== i && other.name === name ? [parents[j]] : []);
        if (others.length === 0) {
            return name;
        }
        let end = (parts: ReadonlyArray<string>, length: number) => parts.slice(-length).join('/');
        let length = 1;
        while (length < parents[i].length && others.some(other => end(other, length) === end(parents[i], length))) {
            length++;
        }
        return parents[i].length === 0 ? name : `${name} (${end(parents[i], length)})`;
    });
}

function decode(part: string): string {
    try {
        return decodeURIComponent(part);
    } catch {
        return part;
    }
}

// The query and fragment are kept apart. Some virtual folders use them to tell versions apart.
function splitUri(uri: string): [string, string] {
    let end = uri.search(/[?#]/);
    return end === -1 ? [uri, ''] : [uri.substring(0, end), uri.substring(end)];
}
