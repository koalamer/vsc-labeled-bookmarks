import { promises as fs } from 'fs';
import * as path from 'path';
import { ParseResult } from '../core/data_format';

const maxDamaged = 3; // of the file, and of its spare copy

// Between two tries, in milliseconds. Together less than a second, as VS Code doesn't wait long when it closes.
const retryDelays = [20, 50, 100, 200, 250, 300];

export type ReadResult<T> =
    // damaged: this is the spare copy, as the file itself couldn't be read or had invalid entries
    { readonly result: 'ok', readonly data: T, readonly skipped: number, readonly damaged: boolean }
    | { readonly result: 'missing' }
    | { readonly result: 'damaged' } // the spare copy too
    | { readonly result: 'newer' };

// A file with a spare copy, which is written only after the file itself is safely on the disk. So at any time
// at least one of them is complete. The spare is as new as the file, so no deleted text stays behind in it.
export class SafeFile {
    private readonly sparePath: string;

    constructor(private readonly filePath: string) {
        this.sparePath = withEnding(filePath, 'spare');
    }

    // Files that can't be read are set aside, never overwritten. Fails if that isn't possible.
    // A file with invalid entries is used only if the spare copy isn't complete either.
    public async read<T>(parse: (text: string) => ParseResult<T>): Promise<ReadResult<T>> {
        let damaged = false;
        let incomplete: ReadResult<T> | undefined;
        for (let candidate of [this.filePath, this.sparePath]) {
            let text: string;
            try {
                text = await fs.readFile(candidate, 'utf8');
            } catch (error) {
                if (isNotFound(error)) {
                    continue;
                }
                throw error;
            }

            let parsed = parse(text);
            if (parsed.result === 'newer') {
                return parsed;
            }
            if (parsed.result === 'ok' && parsed.skipped === 0) {
                return { ...parsed, damaged: damaged || incomplete !== undefined };
            }
            if (parsed.result === 'ok') {
                await fs.copyFile(candidate, damagedPath(candidate));
                incomplete ??= { ...parsed, damaged };
            } else {
                await renameFile(candidate, damagedPath(candidate));
                damaged = true;
            }
            await this.deleteDamaged(maxDamaged).catch(() => { }); // too many of them are no reason to fail
        }
        return incomplete ?? { result: damaged ? 'damaged' : 'missing' };
    }

    public async write(text: string) {
        await writeWhole(this.filePath, text);
        await writeWhole(this.sparePath, text);
    }

    // Everything that is on the disk: the file, its spare copy, damaged ones, and what is left if saving was interrupted.
    public async readAll(): Promise<Array<{ isDamaged: boolean, text: string }>> {
        let directory = path.dirname(this.filePath);
        let start = path.basename(this.filePath).replace(/json$/, '');
        let files = new Array<{ isDamaged: boolean, text: string }>();
        for (let name of await fs.readdir(directory).catch(ignoreMissing) ?? []) {
            if (name.startsWith(start)) {
                let text = await fs.readFile(path.join(directory, name), 'utf8');
                files.push({ isDamaged: name.includes('.damaged.'), text });
            }
        }
        return files;
    }

    // They contain line text, so they have to go when that is no longer wanted.
    public async deleteDamaged(keep = 0) {
        let directory = path.dirname(this.filePath);
        for (let file of [this.filePath, this.sparePath]) {
            let start = path.basename(withEnding(file, 'damaged')).replace(/json$/, '');
            let names = (await fs.readdir(directory).catch(ignoreMissing) ?? [])
                .filter(name => name.startsWith(start) && name.endsWith('.json'));
            for (let name of names.sort().reverse().slice(keep)) {
                await deleteFile(path.join(directory, name));
            }
        }
    }
}

// Readers see either the old content or the new one, never a part of it.
export async function writeWhole(filePath: string, text: string) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    let temporary = filePath + '.tmp';
    try {
        let file = await fs.open(temporary, 'w');
        try {
            await file.writeFile(text, 'utf8');
            await file.sync().catch(ignoreUnsupported);
        } finally {
            await file.close();
        }
        await renameFile(temporary, filePath);
    } catch (error) {
        await deleteFile(temporary).catch(() => { }); // the first error is the one that matters
        throw error;
    }
}

// On Windows, virus scanners and other programs can block a file for a moment.
export async function renameFile(from: string, to: string) {
    for (let delay of process.platform === 'win32' ? retryDelays : []) {
        try {
            await fs.rename(from, to);
            return;
        } catch (error) {
            if (!hasCode(error, ['EPERM', 'EACCES', 'EBUSY'])) {
                throw error;
            }
        }
        await new Promise(resolve => setTimeout(resolve, delay));
    }
    await fs.rename(from, to);
}

export async function deleteFile(filePath: string) {
    try {
        await fs.unlink(filePath);
    } catch (error) {
        if (!isNotFound(error)) {
            throw error;
        }
    }
}

export function isNotFound(error: unknown): boolean {
    return hasCode(error, ['ENOENT']);
}

export function ignoreMissing(error: unknown): undefined {
    if (!isNotFound(error)) {
        throw error;
    }
}

function hasCode(error: unknown, codes: ReadonlyArray<string>): boolean {
    return codes.some(code => code === (error as { code?: unknown } | undefined)?.code);
}

// Some network and virtual disks can't tell when a file is safely on the disk. That's no reason not to save.
function ignoreUnsupported(error: unknown) {
    if (!hasCode(error, ['EINVAL', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'])) {
        throw error;
    }
}

// bookmarks.json -> bookmarks.damaged.2026-12-31T10-20-30-123Z.json, so that sorting by name sorts by time
function damagedPath(filePath: string): string {
    return withEnding(filePath, 'damaged.' + new Date().toISOString().replace(/[:.]/g, '-'));
}

// bookmarks.json -> bookmarks.spare.json
function withEnding(filePath: string, ending: string): string {
    return filePath.replace(/\.json$/, `.${ending}.json`);
}
