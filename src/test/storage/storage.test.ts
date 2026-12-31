import * as assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BookmarkList } from '../../core/bookmark_list';
import { CarryOver, WindowInfo } from '../../storage/carry_over';
import { writeWhole } from '../../storage/safe_file';
import { KeyValueStore, Storage, StorageOptions } from '../../storage/storage';
import { add, file, firstGroup, makeList } from '../core/helpers';

class FakeState implements KeyValueStore {
    public values = new Map<string, unknown>();
    public get(key: string): unknown {
        return this.values.get(key);
    }
    public async update(key: string, value: unknown) {
        this.values.set(key, value);
    }
}

suite('storage', () => {
    let directory: string;
    let state: FakeState;
    let errors: Array<unknown>;
    let saved: Array<boolean>; // whether each attempt to save succeeded

    setup(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-storage-'));
        state = new FakeState();
        errors = [];
        saved = [];
    });

    teardown(() => {
        fs.rmdirSync(directory, { recursive: true });
    });

    let at = (name: string) => path.join(directory, name);
    let read = (name: string) => fs.readFileSync(at(name), 'utf8');
    let names = () => fs.readdirSync(directory).sort();
    let damagedNames = (start: string) => names().filter(name => name.startsWith(start + '.damaged.'));
    let readDamaged = (start: string) => damagedNames(start).map(read);
    let wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

    function open(values: Partial<StorageOptions> = {}): Storage {
        return new Storage({
            directory, state, carryOver: undefined, isRemote: false,
            onError: error => errors.push(error), onSaved: isSaved => saved.push(isSaved), ...values
        });
    }

    // A list that is saved with two bookmarks.
    async function save(values: Partial<StorageOptions> = {}): Promise<{ list: BookmarkList, storage: Storage }> {
        let storage = open(values);
        let list = makeList();
        storage.attach(list);
        add(list, 1);
        let bookmark = add(list, 2);
        list.setTrackedFile({
            ...file, contentId: undefined, versions: [{ id: 1, blob: 'a'.repeat(40), commit: undefined, path: file.path }],
            placements: [{ bookmark: bookmark.id, version: 1, line: 2, confirmed: true }],
        });
        await storage.flush();
        assert.deepStrictEqual(errors, []);
        return { list, storage };
    }

    async function load(values: Partial<StorageOptions> = {}) {
        let loaded = await open(values).load();
        assert.ok(loaded.result === 'ok', loaded.result);
        return loaded;
    }

    test('nothing saved yet', async () => {
        assert.deepStrictEqual(await open().load(), { result: 'missing' });
        assert.deepStrictEqual(await open({ directory: undefined }).load(), { result: 'missing' });
        assert.deepStrictEqual(names(), []);
    });

    test('everything is there after loading', async () => {
        let { list } = await save();
        let loaded = await load();
        assert.deepStrictEqual(loaded.data, list.getData());
        assert.strictEqual(loaded.damaged, false);
        assert.deepStrictEqual(names(), [
            'bookmarks.json', 'bookmarks.spare.json', 'tracking.json', 'tracking.spare.json'
        ]);
    });

    test('actions of the user are saved at once, tracking within a second, closing saves the rest', async () => {
        let { list, storage } = await save();
        let [first] = list.bookmarks;
        let savedLine = async () => (await load()).data.bookmarks[0].line;

        list.setPosition(first.id, { line: 10 });
        await wait(200);
        assert.strictEqual(await savedLine(), 10);

        list.change('tracking', () => list.setPosition(first.id, { line: 11 }));
        await wait(200);
        assert.strictEqual(await savedLine(), 10);
        await wait(1100);
        assert.strictEqual(await savedLine(), 11);

        list.change('tracking', () => list.setPosition(first.id, { line: 12 }));
        await storage.close();
        assert.strictEqual(await savedLine(), 12);
    });

    test('a damaged file is replaced by the spare copy and set aside', async () => {
        let { list } = await save();
        for (let content of ['', '{"format":', 'null']) {
            fs.writeFileSync(at('bookmarks.json'), content);
            let loaded = await load();
            assert.strictEqual(loaded.damaged, true);
            assert.deepStrictEqual(loaded.data, list.getData());
            assert.strictEqual(readDamaged('bookmarks').pop(), content);
        }
    });

    test('the latest three damaged files are kept', async () => {
        await save();
        for (let content of ['a', 'b', 'c', 'd', 'e']) {
            fs.writeFileSync(at('bookmarks.json'), content);
            await load();
            await wait(2);
        }
        assert.deepStrictEqual(readDamaged('bookmarks'), ['c', 'd', 'e']);
    });

    test('both copies damaged', async () => {
        await save();
        fs.writeFileSync(at('bookmarks.json'), 'x');
        fs.writeFileSync(at('bookmarks.spare.json'), 'y');
        assert.deepStrictEqual(await open().load(), { result: 'damaged' });
        assert.deepStrictEqual(readDamaged('bookmarks'), ['x']);
        assert.deepStrictEqual(readDamaged('bookmarks.spare'), ['y']);
    });

    test('after damage without any copy, the next start finds an empty list', async () => {
        await save();
        fs.writeFileSync(at('bookmarks.json'), 'x');
        fs.writeFileSync(at('bookmarks.spare.json'), 'y');
        let storage = open();
        assert.strictEqual((await storage.load()).result, 'damaged');
        storage.attach(makeList());
        await storage.close();
        assert.strictEqual((await load()).data.bookmarks.length, 0);
    });

    test('damaged tracking data costs no bookmark', async () => {
        await save();
        fs.writeFileSync(at('tracking.json'), 'x');
        fs.unlinkSync(at('tracking.spare.json'));
        let { data, damaged } = await load();
        assert.deepStrictEqual([data.bookmarks.length, data.trackedFiles?.length, damaged], [2, 0, false]);
    });

    test('a file with invalid entries is kept aside', async () => {
        await save();
        let content = JSON.parse(read('bookmarks.json'));
        content.bookmarks[0].line = 'x';
        fs.writeFileSync(at('bookmarks.json'), JSON.stringify(content));
        fs.writeFileSync(at('bookmarks.spare.json'), JSON.stringify(content));
        let storage = open();
        let loaded = await storage.load();
        assert.ok(loaded.result === 'ok');
        assert.deepStrictEqual([loaded.skipped, loaded.damaged, loaded.data.bookmarks.length], [1, false, 1]);
        assert.deepStrictEqual(readDamaged('bookmarks'), [JSON.stringify(content)]);

        // saved without them, so that they are reported and set aside only once
        storage.attach(new BookmarkList(loaded.data, firstGroup));
        await storage.close();
        assert.strictEqual((await load()).skipped, 0);
    });

    test('a complete spare copy is used instead of a file with invalid entries', async () => {
        let { list } = await save();
        let content = JSON.parse(read('bookmarks.json'));
        content.bookmarks[0].line = 'x';
        fs.writeFileSync(at('bookmarks.json'), JSON.stringify(content));
        let loaded = await load();
        assert.deepStrictEqual([loaded.skipped, loaded.damaged], [0, true]);
        assert.deepStrictEqual(loaded.data, list.getData());
        assert.deepStrictEqual(readDamaged('bookmarks'), [JSON.stringify(content)]);
    });

    test('data of a newer version is left alone', async () => {
        for (let name of ['tracking.json', 'bookmarks.json']) {
            await save();
            let content = JSON.stringify({ ...JSON.parse(read(name)), version: 2 });
            fs.writeFileSync(at(name), content);
            assert.deepStrictEqual(await open().load(), { result: 'newer' });
            assert.strictEqual(read(name), content);
        }
    });

    test('a file that cannot be read is an error, not a missing one', async () => {
        fs.mkdirSync(at('bookmarks.json'));
        await assert.rejects(open().load());
    });

    test('after an error, saving is tried again with everything that is unsaved', async () => {
        let blocked = path.join(directory, 'blocked');
        fs.writeFileSync(blocked, '');
        let storage = open({ directory: blocked });
        let list = makeList();
        storage.attach(list);
        add(list, 1);
        await storage.flush();
        assert.ok(errors.length > 0);
        assert.ok(saved.length > 0 && !saved.includes(true));
        fs.unlinkSync(blocked);
        await storage.close();
        assert.strictEqual(saved.pop(), true);
        assert.strictEqual((await load({ directory: blocked })).data.bookmarks.length, 1);
    });

    test('no text of deleted bookmarks stays behind', async () => {
        let { list, storage } = await save();
        add(list, 3, { lineText: 'secret' });
        await storage.flush();
        list.deleteBookmarks([list.bookmarks[2].id]);
        await storage.flush();
        names().forEach(name => assert.ok(!read(name).includes('secret'), name));
    });

    suite('saved line text', () => {
        let hasText = (name: string) => read(name).includes('"lineText"');
        let damagedText = '{"bookmarks":[{"lineText":"L1","la';

        test('is still saved after turning that off, until the user decides', async () => {
            let { list, storage } = await save();
            assert.deepStrictEqual(await storage.stopSavingLineText(), { damaged: 0 });
            add(list, 3);
            await storage.close();

            let next = open();
            let loaded = await next.load();
            assert.ok(loaded.result === 'ok');
            assert.deepStrictEqual(await next.stopSavingLineText(), { damaged: 0 });
            next.attach(new BookmarkList(loaded.data, firstGroup));
            await next.close();
            assert.deepStrictEqual((await load()).data.bookmarks.map(({ lineText }) => lineText), ['L1', 'L2', 'L3']);
        });

        test('is not started if there is none', async () => {
            let storage = open();
            assert.strictEqual(await storage.stopSavingLineText(), undefined);
            assert.deepStrictEqual(names(), []);
            let list = makeList();
            storage.attach(list);
            add(list, 1, { label: '"lineText":"x"' });
            add(list, 2, { lineText: '' });
            await storage.flush();
            assert.ok(!hasText('bookmarks.json'));
            assert.strictEqual(await storage.stopSavingLineText(), undefined);

            await storage.startSavingLineText();
            assert.ok(hasText('bookmarks.json') && hasText('bookmarks.spare.json'));
            await storage.close();
        });

        test('is deleted everywhere in the storage of the window', async () => {
            let { storage } = await save({ isRemote: true });
            for (let name of [
                'bookmarks.damaged.json', // the name in earlier versions
                'bookmarks.damaged.2026-12-31T10-00-00-000Z.json',
                'bookmarks.spare.damaged.2026-12-31T10-00-00-000Z.json',
                'bookmarks.spare.json.tmp',
            ]) {
                fs.writeFileSync(at(name), damagedText);
            }
            assert.deepStrictEqual(await storage.stopSavingLineText(), { damaged: 3 });
            assert.strictEqual(damagedNames('bookmarks').length, 2, 'nothing is deleted before the answer');

            assert.strictEqual(await storage.deleteSavedText(), true);
            assert.deepStrictEqual(names().filter(hasText), []);
            assert.ok(!String(state.get('labeledBookmarks.copy')).includes('lineText'));
            assert.deepStrictEqual([...damagedNames('bookmarks'), ...damagedNames('bookmarks.spare')], []);
            assert.strictEqual((await load()).data.bookmarks.length, 2);
            assert.strictEqual(await storage.stopSavingLineText(), undefined);
        });

        test('is found in each place alone', async () => {
            let places: { [name: string]: () => void } = {
                spare: () => fs.writeFileSync(at('bookmarks.spare.json'), '{"lineText": "x"}'),
                damaged: () => fs.writeFileSync(at('bookmarks.damaged.2026-12-31T10-00-00-000Z.json'), damagedText),
                copy: () => state.values.set('labeledBookmarks.copy', '{"bookmarks":[{"lineText":"x"}]}'),
            };
            for (let [name, put] of Object.entries(places)) {
                assert.strictEqual(await open().stopSavingLineText(), undefined, name);
                put();
                assert.ok(await open().stopSavingLineText() !== undefined, name);
                names().forEach(name => fs.unlinkSync(at(name)));
                state = new FakeState();
            }
        });

        test('is reported if it could not be deleted', async () => {
            let { storage } = await save();
            let { rename } = fs.promises;
            fs.promises.rename = async () => { throw new Error(); };
            try {
                assert.strictEqual(await storage.deleteSavedText(), false);
            } finally {
                fs.promises.rename = rename;
            }
            assert.ok(hasText('bookmarks.json'));
            assert.strictEqual(await storage.deleteSavedText(), true);
        });
    });

    test('remote windows keep a copy for when the files are gone', async () => {
        let { list } = await save({ isRemote: true });
        names().forEach(name => fs.unlinkSync(at(name)));
        let { data } = await load({ isRemote: true });
        assert.deepStrictEqual(data.bookmarks, list.getData().bookmarks);
    });

    test('a refused copy of a remote window costs nothing else', async () => {
        let { list, storage } = await save({ isRemote: true, carryOver: undefined });
        saved = [];
        state.update = async () => { throw new Error('Canceled'); };
        list.change('user', () => {
            list.setPosition(list.bookmarks[0].id, { line: 20 });
            list.deleteTrackedFile(file);
        });
        await storage.close();
        let { data } = await load();
        assert.deepStrictEqual([data.bookmarks[0].line, data.trackedFiles], [20, []]);
        assert.strictEqual(errors.length, 1);
        assert.deepStrictEqual([...new Set(saved)], [true]);
    });

    suite('writing', () => {
        let original = { ...fs.promises };
        let platform = process.platform;
        let setPlatform = (value: string) => Object.defineProperty(process, 'platform', { value });
        let failure = (code: string) => Object.assign(new Error(code), { code });

        teardown(() => {
            Object.assign(fs.promises, { rename: original.rename, open: original.open });
            setPlatform(platform);
        });

        // Renaming fails this many times. Returns how often it was tried.
        function blockRename(times: number, code: string): () => number {
            let tries = 0;
            fs.promises.rename = async (from, to) => {
                if (++tries <= times) {
                    throw failure(code);
                }
                return original.rename(from, to);
            };
            return () => tries;
        }

        function failSync(code: string) {
            fs.promises.open = async (...args) => {
                let handle = await original.open(...args);
                handle.sync = async () => { throw failure(code); };
                return handle;
            };
        }

        test('a file that another program uses is tried again on Windows', async () => {
            setPlatform('win32');
            for (let code of ['EPERM', 'EACCES', 'EBUSY']) {
                let tries = blockRename(3, code);
                await writeWhole(at('x.json'), code);
                assert.strictEqual(tries(), 4);
                assert.strictEqual(read('x.json'), code);
            }
        });

        test('but not for longer than a second, for other errors, or on other systems', async () => {
            setPlatform('win32');
            blockRename(Infinity, 'EBUSY');
            let start = Date.now();
            await assert.rejects(writeWhole(at('x.json'), 'x'), { code: 'EBUSY' });
            let time = Date.now() - start;
            assert.ok(time > 500 && time < 1500, String(time));

            let tries = blockRename(1, 'ENOSPC');
            await assert.rejects(writeWhole(at('x.json'), 'x'), { code: 'ENOSPC' });
            assert.strictEqual(tries(), 1);

            setPlatform('linux');
            tries = blockRename(1, 'EPERM');
            await assert.rejects(writeWhole(at('x.json'), 'x'), { code: 'EPERM' });
            assert.strictEqual(tries(), 1);
            assert.deepStrictEqual(names(), [], 'no temporary file stays behind');
        });

        test('disks without fsync', async () => {
            for (let code of ['EINVAL', 'ENOSYS', 'ENOTSUP']) {
                failSync(code);
                await writeWhole(at('x.json'), code);
                assert.strictEqual(read('x.json'), code);
            }
            failSync('ENOSPC');
            await assert.rejects(writeWhole(at('x.json'), 'x'), { code: 'ENOSPC' });
            assert.deepStrictEqual([names(), read('x.json')], [['x.json'], 'ENOTSUP']);
        });
    });

    test('view settings', async () => {
        let { list, storage } = await save();
        assert.deepStrictEqual(storage.loadView(), { activeGroup: undefined, hideAll: false, hideInactiveGroups: false });
        storage.saveView({ hideAll: true });
        list.setActiveGroup('g2');
        assert.deepStrictEqual(open().loadView(), { activeGroup: 'g2', hideAll: true, hideInactiveGroups: false });
        state.values.set('labeledBookmarks.view', null);
        assert.strictEqual(open().loadView().hideAll, false);
    });

    suite('carry-over copy', () => {
        const one = { name: 'one', uri: 'file:///one' };
        const two = { name: 'two', uri: 'file:///two' };

        function carryOver(values: Partial<WindowInfo>): CarryOver {
            return new CarryOver(at('carry-over'), {
                folders: [one], workspaceFile: undefined, isUntitled: false, ignoreCase: false, ...values
            });
        }

        let untitled = { workspaceFile: 'untitled:1', isUntitled: true };
        let copies = () => fs.existsSync(at('carry-over')) ? fs.readdirSync(at('carry-over')) : [];
        let offers = async (values: Partial<WindowInfo>) =>
            (await carryOver(values).findOffers()).map(offer => `${offer.from}: ${offer.name} ${offer.data.bookmarks.length}`);

        test('from a folder to a workspace with several', async () => {
            let { list, storage } = await save({ carryOver: carryOver({}) });
            assert.strictEqual(copies().length, 1);
            assert.deepStrictEqual(await offers({ ...untitled, folders: [one, two] }), ['folder: one 2']);
            let [{ data }] = await carryOver({ ...untitled, folders: [one, two] }).findOffers();
            assert.deepStrictEqual(data.trackedFiles, list.trackedFiles, 'with the placement history');
            assert.deepStrictEqual(await offers({ ...untitled, folders: [two] }), []);
            assert.deepStrictEqual(await offers({}), []);

            list.deleteBookmarks(list.bookmarks.map(bookmark => bookmark.id));
            await storage.flush();
            assert.deepStrictEqual(copies(), []);
        });

        test('from an untitled workspace to a saved one with the same folders', async () => {
            let folders = [one, two];
            await save({ carryOver: carryOver({ ...untitled, folders }) });
            let saved = { workspaceFile: 'file:///x.code-workspace' };
            assert.deepStrictEqual(await offers({ ...saved, folders: [two, one] }), ['untitled workspace: two, one 2']);
            assert.deepStrictEqual(await offers({ ...saved, folders: [one] }), []);
            assert.deepStrictEqual(await offers({ ...untitled, folders }), [], 'its own copy');

            // with other folders, the copy is replaced
            await save({ carryOver: carryOver({ ...untitled, folders: [two] }) });
            assert.strictEqual(copies().length, 1);
            assert.deepStrictEqual(await offers({ ...saved, folders: [two] }), ['untitled workspace: two 2']);
        });

        test('folders added while an untitled workspace is open', async () => {
            let three = { name: 'three', uri: 'file:///three' };
            let info = { ...untitled, folders: [one, two] };
            let { list, storage } = await save({
                carryOver: new CarryOver(at('carry-over'), { ignoreCase: false, ...info, get folders() { return info.folders; } })
            });
            info.folders = [one, two, three];
            add(list, 5);
            await storage.flush();
            assert.strictEqual(copies().length, 1);
            let saved = { workspaceFile: 'file:///x.code-workspace' };
            assert.deepStrictEqual(await offers({ ...saved, folders: info.folders }), ['untitled workspace: one, two, three 3']);
            // adding a folder inside another one doesn't change the list, so nothing is saved
            let inner = { name: 'inner', uri: 'file:///one/inner' };
            assert.strictEqual((await offers({ ...saved, folders: [...info.folders, inner] })).length, 1);
        });

        test('folder names whose case the system ignores', async () => {
            let hash = (text: string) => createHash('sha256').update(text).digest('hex').substring(0, 32);
            let work = { name: 'Work É', uri: 'file:///c%3A/Work%20%C3%89' };
            await save({ carryOver: carryOver({ folders: [work], ignoreCase: true }) });
            // the escapes are in lower case, as in the names of earlier copies
            assert.deepStrictEqual(copies(), [`folder-${hash('file:///c%3a/work%20%c3%a9')}.json`]);
            let folders = [{ ...work, uri: 'file:///c%3A/wORK%20%C3%A9' }, two];
            assert.deepStrictEqual(await offers({ ...untitled, folders, ignoreCase: true }), ['folder: Work É 2']);
            assert.deepStrictEqual(await offers({ ...untitled, folders }), []);
        });

        test('one that is gone doesn\'t hide the others', async () => {
            await save({ carryOver: carryOver({ ...untitled, folders: [one, two] }) });
            let { readdir } = fs.promises;
            fs.promises.readdir = (async () => [`folder-${'0'.repeat(32)}.json`, ...copies()]) as unknown as typeof readdir;
            try {
                assert.strictEqual((await offers({ workspaceFile: 'file:///x.code-workspace', folders: [one, two] })).length, 1);
            } finally {
                fs.promises.readdir = readdir;
            }
        });

        // -- the window's own copy --

        let bookmarkCounts = async (storage: Storage) => (await storage.findOwnCopies()).map(({ data }) => data.bookmarks.length);

        // As at the start of a window with the folder.
        async function start(values: Partial<StorageOptions> = {}) {
            let storage = open({ carryOver: carryOver({}), ...values });
            let loaded = await storage.load();
            let list = new BookmarkList(loaded.result === 'ok' ? loaded.data : { folders: [], groups: [], bookmarks: [] }, firstGroup);
            list.updateFolders([one], () => false);
            storage.attach(list);
            await storage.deleteOldCopies();
            return { storage, list, loaded };
        }

        let addTo = (list: BookmarkList, line: number, lineText?: string) => list.addBookmark({
            group: list.activeGroup.id, folder: list.folders[0].id, path: 'a.ts', line, column: 0,
            label: undefined, lineText
        });

        // VS Code gives a folder that was deleted and created again new storage.
        function loseStorage() {
            names().filter(name => name.endsWith('.json')).forEach(name => fs.unlinkSync(at(name)));
            state = new FakeState();
        }

        test('used if both files are damaged', async () => {
            let { list, storage } = await start();
            addTo(list, 1);
            await storage.close();
            fs.writeFileSync(at('bookmarks.json'), 'x');
            fs.writeFileSync(at('bookmarks.spare.json'), 'y');

            let second = await start();
            assert.ok(second.loaded.result === 'ok');
            assert.deepStrictEqual([second.loaded.damaged, second.list.bookmarks.length], [true, 1]);
            await second.storage.close();

            let third = await start();
            assert.ok(third.loaded.result === 'ok' && !third.loaded.damaged);
            assert.deepStrictEqual([third.list.bookmarks.length, await bookmarkCounts(third.storage)], [1, []]);
        });

        test('offered if there are no files, until answered', async () => {
            let first = await start();
            addTo(first.list, 1);
            addTo(first.list, 2);
            await first.storage.close();
            loseStorage();

            // closed without an answer
            let second = await start();
            assert.strictEqual(second.loaded.result, 'missing');
            assert.deepStrictEqual(await bookmarkCounts(second.storage), [2]);
            await second.storage.close();

            // bookmarks are added and deleted before the answer
            let third = await start();
            assert.deepStrictEqual(await bookmarkCounts(third.storage), [2]);
            let added = addTo(third.list, 3);
            await third.storage.close();
            let fourth = await start();
            assert.strictEqual(fourth.loaded.result, 'ok');
            assert.deepStrictEqual(await bookmarkCounts(fourth.storage), [2]);
            fourth.list.deleteBookmarks([added.id]);
            await fourth.storage.close();

            let fifth = await start();
            let found = await fifth.storage.findOwnCopies();
            fifth.list.merge(found[0].data, () => false);
            await fifth.storage.ownCopiesAnswered(found);
            assert.strictEqual(copies().length, 1);
            let sixth = await start();
            assert.deepStrictEqual([sixth.list.bookmarks.length, await bookmarkCounts(sixth.storage)], [2, []]);
            assert.deepStrictEqual(errors, []);
        });

        test('kept if the restored bookmarks could not be saved', async () => {
            let first = await start();
            addTo(first.list, 1);
            await first.storage.close();
            loseStorage();
            fs.writeFileSync(at('blocked'), '');
            let values = { directory: path.join(at('blocked'), 'x') };
            let second = open({ carryOver: carryOver({}) });
            await second.load();
            let list = makeList();
            let failing = open({ ...values, carryOver: carryOver({}) });
            failing.attach(list);
            let found = await failing.findOwnCopies();
            list.merge(found[0].data, () => false);
            await failing.ownCopiesAnswered(found);
            assert.deepStrictEqual(await bookmarkCounts(open({ carryOver: carryOver({}) })), [1]);
        });

        test('each one is offered if the storage is lost again before the answer', async () => {
            let first = await start();
            addTo(first.list, 1);
            await first.storage.close();
            loseStorage();
            let second = await start();
            addTo(second.list, 2);
            addTo(second.list, 3);
            await second.storage.close();
            loseStorage();
            await wait(2); // the names of the copies contain the time
            assert.deepStrictEqual(await bookmarkCounts((await start()).storage), [1, 2]);
        });

        test('not offered if the user deleted all bookmarks', async () => {
            let { list, storage } = await start();
            let { id } = addTo(list, 1);
            await storage.flush();
            list.deleteBookmarks([id]);
            await storage.close();
            let next = await start();
            assert.strictEqual(next.loaded.result, 'ok');
            assert.deepStrictEqual(await bookmarkCounts(next.storage), []);
        });

        test('an unreadable one is no obstacle, one of a newer version is left alone', async () => {
            let { list, storage } = await start();
            addTo(list, 1);
            await storage.close();
            let [name] = copies();
            let newer = JSON.stringify({ ...JSON.parse(read('carry-over/' + name)), version: 2 });
            for (let damaged of [false, true]) {
                loseStorage();
                if (damaged) {
                    fs.writeFileSync(at('bookmarks.json'), 'x');
                }
                fs.writeFileSync(at('carry-over/' + name), newer);
                assert.deepStrictEqual(await open({ carryOver: carryOver({}) }).load(), { result: 'newer' });
                assert.strictEqual(read('carry-over/' + name), newer);
            }
            loseStorage();
            fs.writeFileSync(at('carry-over/' + name), 'x');
            let next = await start();
            assert.strictEqual(next.loaded.result, 'missing');
            assert.deepStrictEqual(await bookmarkCounts(next.storage), []);
        });

        test('without storage of its own, a window still gets its copy', async () => {
            let first = await start({ directory: undefined });
            addTo(first.list, 1);
            await first.storage.close();
            assert.deepStrictEqual(await bookmarkCounts((await start({ directory: undefined })).storage), [1]);
        });

        test('an unanswered one is also offered to a workspace with several folders', async () => {
            let first = await start();
            addTo(first.list, 1);
            await first.storage.close();
            loseStorage();
            await (await start()).storage.close();
            assert.deepStrictEqual(await offers({ ...untitled, folders: [one, two] }), ['folder: one 1']);
        });

        test('an unanswered one stays as long as its folder is opened', async () => {
            let first = await start();
            addTo(first.list, 1);
            await first.storage.close();
            loseStorage();
            await (await start()).storage.close();
            let [name] = copies();
            let day = 24 * 60 * 60 * 1000;
            let old = new Date(Date.now() - 91 * day);
            fs.utimesSync(at('carry-over/' + name), old, old);
            await carryOver({}).deleteOld(Date.now());
            assert.strictEqual(copies().length, 1);
            await carryOver({}).findOwn();
            await carryOver({ folders: [two] }).deleteOld(Date.now());
            assert.strictEqual(copies().length, 1);
            await carryOver({ folders: [two] }).deleteOld(Date.now() + 91 * day);
            assert.strictEqual(copies().length, 0);
        });

        test('line text is deleted from all of its own copies, and the bookmarks are kept', async () => {
            let first = await start();
            addTo(first.list, 1, 'secret');
            await first.storage.close();
            await save({ carryOver: carryOver({ folders: [two] }) });
            loseStorage();

            // only the unanswered copy has text
            let second = await start();
            assert.deepStrictEqual(await second.storage.stopSavingLineText(), { damaged: 0 });
            let unreadable = copies().find(name => name.startsWith('unanswered-'))?.replace(/-\d+-/, '-1-') ?? assert.fail();
            fs.writeFileSync(at('carry-over/' + unreadable), '{"bookmarks":[{"lineText":"secret"');
            assert.deepStrictEqual(await second.storage.stopSavingLineText(), { damaged: 1 });
            assert.strictEqual(copies().length, 3);

            assert.strictEqual(await second.storage.deleteSavedText(), true);
            assert.deepStrictEqual(copies().filter(name => read('carry-over/' + name).includes('secret')), []);
            assert.strictEqual(copies().length, 2);
            assert.ok(copies().some(name => read('carry-over/' + name).includes('"lineText":"L1"')), 'that of another folder');
            assert.ok(!names().includes('bookmarks.json'), 'a workspace without bookmarks needs no file');
            await second.storage.close();

            let third = await start();
            let [{ data }] = await third.storage.findOwnCopies();
            assert.deepStrictEqual(data.bookmarks.map(({ line, lineText }) => [line, lineText]), [[1, undefined]]);
            assert.deepStrictEqual(errors, []);
        });

        test('line text in the copy of an untitled workspace whose folders were all removed', async () => {
            await save({ carryOver: carryOver({ ...untitled, folders: [one, two] }) });
            loseStorage();
            let storage = open({ carryOver: carryOver({ ...untitled, folders: [] }) });
            assert.deepStrictEqual(await storage.stopSavingLineText(), { damaged: 0 });
            assert.strictEqual(await storage.deleteSavedText(), true);
            assert.deepStrictEqual(copies().map(name => read('carry-over/' + name).includes('lineText')), [false]);
        });

        test('saved workspaces have no copy', async () => {
            await save({ carryOver: carryOver({ workspaceFile: 'file:///x.code-workspace' }) });
            assert.deepStrictEqual(copies(), []);
        });

        test('offered until answered, but not to a workspace that had its own bookmarks', async () => {
            await save({ carryOver: carryOver({}) });
            let next = () => open({ carryOver: carryOver({ ...untitled, folders: [one, two] }) });
            state = new FakeState();
            assert.strictEqual((await next().findCarryOver(true)).length, 0);
            assert.strictEqual((await next().findCarryOver(false)).length, 1);
            assert.strictEqual((await next().findCarryOver(true)).length, 1, 'asked again');
            next().carryOverAnswered();
            assert.strictEqual((await next().findCarryOver(true)).length, 0);
        });

        test('deleted after 90 days, unless it is open', async () => {
            await save({ carryOver: carryOver({}) });
            fs.writeFileSync(at('carry-over/other.json'), '');
            fs.writeFileSync(at(`carry-over/folder-${'0'.repeat(32)}.json.tmp`), '');
            let days = (count: number) => Date.now() + count * 24 * 60 * 60 * 1000;
            await carryOver({ folders: [two] }).deleteOld(days(89));
            await carryOver({}).deleteOld(days(89));
            assert.strictEqual(copies().length, 3);
            await carryOver({}).deleteOld(days(91));
            assert.strictEqual(copies().length, 2, 'only its own one is left, besides a file that is not a copy');
            await carryOver({ folders: [two] }).deleteOld(days(91));
            assert.deepStrictEqual(copies(), ['other.json']);
        });
    });
});
