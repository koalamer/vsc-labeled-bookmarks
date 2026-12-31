import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findIgnoresCase } from '../../storage/folder_case';

suite('case of file names', () => {
    let directory: string;
    let { lstat, readdir } = fs.promises;

    setup(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-case-'));
    });

    teardown(() => {
        Object.assign(fs.promises, { lstat, readdir });
        fs.rmSync(directory, { recursive: true, force: true });
    });

    let write = (name: string) => fs.writeFileSync(path.join(directory, name), '');

    test('the disk of this folder', async () => {
        assert.strictEqual(await findIgnoresCase(directory), undefined, 'empty');
        write('1.2');
        assert.strictEqual(await findIgnoresCase(directory), undefined, 'no letters');
        write('Read me.txt');
        assert.strictEqual(await findIgnoresCase(directory), fs.existsSync(path.join(directory, 'read me.txt')));
        assert.deepStrictEqual(fs.readdirSync(directory).sort(), ['1.2', 'Read me.txt'], 'nothing is written');
        assert.strictEqual(await findIgnoresCase(path.join(directory, 'gone')), undefined);
    });

    test('disks that differ from this one', async () => {
        let names = ['1', 'Ab'];
        let files = new Map([['Ab', 1n]]);
        let lookUp = (name: string) => files.get(name);
        Object.assign(fs.promises, {
            readdir: async () => names,
            lstat: async (file: string) => {
                let ino = lookUp(path.basename(file));
                if (ino === undefined) {
                    throw Object.assign(new Error(), { code: 'ENOENT' });
                }
                return { dev: 1n, ino };
            },
        });
        assert.strictEqual(await findIgnoresCase(directory), false);
        lookUp = name => name.toLowerCase() === 'ab' ? 1n : undefined;
        assert.strictEqual(await findIgnoresCase(directory), true);
        lookUp = name => name === 'Ab' ? 1n : 2n;
        assert.strictEqual(await findIgnoresCase(directory), false, 'another file, made in the meantime');
        lookUp = () => undefined;
        assert.strictEqual(await findIgnoresCase(directory), undefined, 'deleted in the meantime');
        names = ['Ab', 'aB'];
        lookUp = () => 1n;
        assert.strictEqual(await findIgnoresCase(directory), false, 'two names of one file');
    });

    test('a folder that doesn\'t answer', async () => {
        Object.assign(fs.promises, { readdir: () => new Promise(() => { }) });
        assert.strictEqual(await findIgnoresCase(directory), undefined);
    });
});
