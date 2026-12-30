import { promises as fs } from 'fs';
import * as path from 'path';
import { ParseResult } from '../core/data_format';

export type ReadResult<T> =
    // damaged: this is the spare copy, as the file itself couldn't be read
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
    public async read<T>(parse: (text: string) => ParseResult<T>): Promise<ReadResult<T>> {
        let damaged = false;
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
            if (parsed.result === 'ok') {
                if (parsed.skipped > 0) {
                    await fs.copyFile(candidate, withEnding(candidate, 'damaged'));
                }
                return { ...parsed, damaged };
            }
            await fs.rename(candidate, withEnding(candidate, 'damaged'));
            damaged = true;
        }
        return { result: damaged ? 'damaged' : 'missing' };
    }

    public async write(text: string) {
        await writeWhole(this.filePath, text);
        await writeWhole(this.sparePath, text);
    }

    // They contain line text, so they have to go when that is no longer wanted.
    public async deleteDamaged() {
        await deleteFile(withEnding(this.filePath, 'damaged'));
        await deleteFile(withEnding(this.sparePath, 'damaged'));
    }
}

// Readers see either the old content or the new one, never a part of it.
export async function writeWhole(filePath: string, text: string) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    let temporary = filePath + '.tmp';
    let file = await fs.open(temporary, 'w');
    try {
        await file.writeFile(text, 'utf8');
        await file.sync();
    } finally {
        await file.close();
    }
    await fs.rename(temporary, filePath);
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
    return (error as { code?: unknown } | undefined)?.code === 'ENOENT';
}

// bookmarks.json -> bookmarks.spare.json
function withEnding(filePath: string, ending: string): string {
    return filePath.replace(/\.json$/, `.${ending}.json`);
}
