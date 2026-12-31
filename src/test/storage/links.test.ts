import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { checkLocalFile, isOnOtherShare } from '../../storage/links';

suite('links to files', () => {
    let base: string;
    let one: string;
    let two: string;
    let outside: string;

    setup(() => {
        // native, as the other one keeps short names on Windows, such as RUNNER~1
        base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-links-')));
        [one, two, outside] = ['one', 'two', 'outside'].map(name => path.join(base, name));
        [one, two, outside].forEach(folder => fs.mkdirSync(folder));
        fs.mkdirSync(path.join(one, 'src'));
        for (let file of [path.join(one, 'src', 'a.txt'), path.join(two, 'b.txt'), path.join(outside, 'x.txt')]) {
            fs.writeFileSync(file, '');
        }
    });

    teardown(() => fs.rmSync(base, { recursive: true, force: true }));

    let check = (file: string) => checkLocalFile(one, file, [one, two]);
    let link = (target: string, name: string, type: 'file' | 'dir' = 'file') =>
        fs.symlinkSync(target, path.join(one, name), type);

    test('without links', async () => {
        assert.strictEqual(await check('src/a.txt'), 'ok');
        assert.strictEqual(await check('src/none.txt'), 'missing');
        assert.strictEqual(await check('none/a.txt'), 'missing');
        assert.strictEqual(await check('src/a.txt/b'), 'missing');
        assert.strictEqual(await check('src'), 'missing', 'a directory is no file');
    });

    test('inside the folders', async () => {
        link('src', 'relative', 'dir');
        link(path.join(two, 'b.txt'), 'absolute');
        link(path.join('relative', '..', 'src', 'a.txt'), 'several');
        link(path.join('src', 'gone.txt'), 'gone');
        assert.strictEqual(await check('relative/a.txt'), 'ok');
        assert.strictEqual(await check('absolute'), 'ok');
        assert.strictEqual(await check('several'), 'ok');
        assert.strictEqual(await check('gone'), 'missing');
        assert.strictEqual(await check('relative/none.txt'), 'missing');
    });

    test('outside, nothing tells whether the target is there', async () => {
        link(outside, 'dir', 'dir');
        link(path.join('..', 'outside', 'x.txt'), 'there');
        link(path.join('..', 'outside', 'none.txt'), 'gone');
        link(path.join('..', 'none', 'none.txt'), 'nowhere');
        for (let file of ['dir/x.txt', 'dir/none.txt', 'dir/none/x.txt', 'dir/x.txt/y', 'there', 'gone', 'nowhere']) {
            assert.strictEqual(await check(file), 'outside', file);
        }
    });

    test('links in a circle', async () => {
        link('b', 'a');
        link('a', 'b');
        assert.strictEqual(await check('a'), 'unknown');
    });

    test('a named pipe', async function () {
        if (process.platform === 'win32') {
            this.skip();
        }
        execFileSync('mkfifo', [path.join(one, 'pipe')]);
        assert.strictEqual(await check('pipe'), 'missing');
    });

    test('network shares on Windows', () => {
        let isOther = (target: string, ...folders: Array<string>) => isOnOtherShare(target, folders, path.win32);
        for (let target of ['\\\\server\\share\\a.txt', '//server/share/a.txt', '\\\\?\\UNC\\server\\share\\a.txt']) {
            assert.ok(isOther(target, 'C:\\work'), target);
            assert.ok(isOther(target, '\\\\server\\other\\work'), target);
            assert.ok(!isOther(target, 'C:\\work', '\\\\SERVER\\share\\work'), target);
        }
        for (let target of ['D:\\a.txt', '\\\\?\\C:\\a.txt', '..\\a.txt', '\\a.txt', 'a.txt']) {
            assert.ok(!isOther(target, 'C:\\work'), target);
        }
        assert.ok(!isOnOtherShare('//server/share', ['/work'], path.posix));
    });
});
