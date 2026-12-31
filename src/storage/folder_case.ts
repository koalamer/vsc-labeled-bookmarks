import { promises as fs } from 'fs';
import * as path from 'path';
import { isNotFound } from './safe_file';

const maxTime = 1000;

// Whether the disk of a folder takes names that differ only in upper and lower case for the same one. This depends
// on the disk and not only on the system, and on Windows even on the folder. It is found out by looking up something
// that is in the folder under its name with the case swapped. Nothing is ever written.
// Undefined if it can't be told, for example because the folder is empty, or can't be reached in time.
export async function findIgnoresCase(folder: string): Promise<boolean | undefined> {
    let timer: NodeJS.Timeout | undefined;
    let timeout = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), maxTime); });
    try {
        return await Promise.race([lookUpSwapped(folder), timeout]);
    } finally {
        clearTimeout(timer);
    }
}

async function lookUpSwapped(folder: string): Promise<boolean | undefined> {
    try {
        let names = new Set(await fs.readdir(folder));
        let name = [...names].find(name => swapCase(name) !== name);
        if (name === undefined) {
            return undefined;
        }
        let swapped = swapCase(name);
        if (names.has(swapped)) {
            return false;
        }
        let other = await lookUp(path.join(folder, swapped));
        let original = await lookUp(path.join(folder, name)); // afterwards, as it can be deleted at any time
        return original === undefined ? undefined : other === original;
    } catch {
        return undefined;
    }
}

// What tells files apart, or undefined if there is none. Links are not followed.
async function lookUp(file: string): Promise<string | undefined> {
    try {
        let { dev, ino } = await fs.lstat(file, { bigint: true });
        return `${dev} ${ino}`;
    } catch (error) {
        if (isNotFound(error)) {
            return undefined;
        }
        throw error;
    }
}

// Only ASCII, as disks treat other letters in different ways.
function swapCase(name: string): string {
    return name.replace(/[a-z]/gi, letter => letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase());
}
