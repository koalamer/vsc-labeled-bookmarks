import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BookmarkList } from '../../core/bookmark_list';
import { CarryOver, WindowInfo } from '../../storage/carry_over';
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

    setup(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-storage-'));
        state = new FakeState();
        errors = [];
    });

    teardown(() => {
        fs.rmdirSync(directory, { recursive: true });
    });

    let at = (name: string) => path.join(directory, name);
    let read = (name: string) => fs.readFileSync(at(name), 'utf8');
    let names = () => fs.readdirSync(directory).sort();
    let wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

    function open(values: Partial<StorageOptions> = {}): Storage {
        return new Storage({
            directory, state, carryOver: undefined, isRemote: false, storeLineText: true,
            onError: error => errors.push(error), ...values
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
            assert.strictEqual(read('bookmarks.damaged.json'), content);
        }
    });

    test('both copies damaged', async () => {
        await save();
        fs.writeFileSync(at('bookmarks.json'), 'x');
        fs.writeFileSync(at('bookmarks.spare.json'), 'y');
        assert.deepStrictEqual(await open().load(), { result: 'damaged' });
        assert.strictEqual(read('bookmarks.damaged.json'), 'x');
        assert.strictEqual(read('bookmarks.spare.damaged.json'), 'y');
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
        assert.strictEqual((await load()).skipped, 1);
        assert.strictEqual(read('bookmarks.damaged.json'), JSON.stringify(content));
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
        fs.unlinkSync(blocked);
        await storage.close();
        assert.strictEqual((await load({ directory: blocked })).data.bookmarks.length, 1);
    });

    test('no text of deleted bookmarks stays behind, nor any text once that is turned off', async () => {
        let { list, storage } = await save();
        add(list, 3, { lineText: 'secret' });
        await storage.flush();
        list.deleteBookmarks([list.bookmarks[2].id]);
        await storage.flush();
        names().forEach(name => assert.ok(!read(name).includes('secret'), name));

        fs.writeFileSync(at('bookmarks.damaged.json'), 'lineText');
        await storage.setStoreLineText(false);
        names().forEach(name => assert.ok(!read(name).includes('lineText'), name));
        assert.strictEqual((await load()).data.bookmarks.length, 2);
    });

    test('remote windows keep a copy for when the files are gone', async () => {
        let { list } = await save({ isRemote: true });
        names().forEach(name => fs.unlinkSync(at(name)));
        let { data } = await load({ isRemote: true });
        assert.deepStrictEqual(data.bookmarks, list.getData().bookmarks);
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
            let days = (count: number) => Date.now() + count * 24 * 60 * 60 * 1000;
            await carryOver({ folders: [two] }).deleteOld(days(89));
            await carryOver({}).deleteOld(days(91));
            assert.strictEqual(copies().length, 2);
            await carryOver({ folders: [two] }).deleteOld(days(91));
            assert.deepStrictEqual(copies(), ['other.json']);
        });
    });
});
