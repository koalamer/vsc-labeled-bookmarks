import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BookmarkList } from '../../core/bookmark_list';
import { parseImport, serializeExport } from '../../core/data_format';
import { FoundLine } from '../../core/file_diff';
import { planImport, runImport } from '../../core/import_export';
import { splitLines } from '../../core/line_edits';
import { normalizeLineText, TrackedFile } from '../../core/model';
import { recordPlacements } from '../../core/placement_history';
import { Git } from '../../git/git';
import { findRenamed, GitFile, openRepository } from '../../git/git_file';

const name = 'src/a é[1].txt';

// A repository with a bookmark on a line of one file, whose text is unique.
class TestRepository {
    public readonly directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-git-')));
    public readonly git = new Git('git');
    public tracked: TrackedFile = { folder: 'f', path: name, versions: [], placements: [] };
    private lineText: string | undefined;

    constructor() {
        this.run('init', '-q', '-b', 'main', '.');
        fs.mkdirSync(path.join(this.directory, 'src'));
    }

    public run(...args: Array<string>): string {
        return execFileSync('git', [
            '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args
        ], { cwd: this.directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    }

    public write(text: string, file: string = name) {
        fs.writeFileSync(path.join(this.directory, file), text);
    }

    public read(): string {
        return fs.readFileSync(path.join(this.directory, name), 'utf8');
    }

    public commit(text?: string) {
        if (text !== undefined) {
            this.write(text);
        }
        this.run('add', '-A');
        this.run('commit', '-q', '-m', 'x');
    }

    public async open(signal = AbortSignal.timeout(5000), text?: string): Promise<GitFile | undefined> {
        let repository = await openRepository(this.git, path.join(this.directory, 'src'), 'src', signal);
        let content = Buffer.from(text ?? this.read(), 'utf8');
        return repository && GitFile.open(this.git, repository, name, content, text === undefined, signal);
    }

    // As when the user adds the bookmark to the present version.
    public async bookmark(text: string) {
        await this.record(splitLines(this.read()).findIndex(line => line === text), true);
    }

    // The text of the line where the bookmark is now, with a question mark if this is uncertain.
    public async place(): Promise<string | undefined> {
        let found: FoundLine | undefined = await (await this.open())?.place(this.tracked, 'b', this.lineText);
        if (found === undefined || found === 'absent') {
            return found;
        }
        if (!found.uncertain) {
            await this.record(found.line, false);
        }
        return splitLines(this.read())[found.line] + (found.uncertain ? '?' : '');
    }

    public async record(line: number, confirmed: boolean) {
        let gitFile = await this.open() ?? assert.fail();
        let [inHead] = await gitFile.describeInHead([line]);
        this.lineText = normalizeLineText(splitLines(this.read())[line]);
        this.tracked = recordPlacements(this.tracked, gitFile.version, [{ bookmark: 'b', line, confirmed, inHead }]);
    }
}

function numbered(count: number): Array<string> {
    return [...Array(count).keys()].map(i => 'L' + i);
}

function text(lines: Array<string>): string {
    return lines.join('\n') + '\n';
}

function isGuess(found: FoundLine | undefined): boolean {
    return found !== undefined && found !== 'absent' && found.uncertain;
}

// Counts the git processes, and can let a command fail.
function countCommands(git: Git): { count: number, fail?: string, before?: (command: string) => void } {
    type Run = (directory: string, args: ReadonlyArray<string>, ...rest: Array<unknown>) => Promise<string | undefined>;
    let target = git as unknown as { run: Run };
    let run = target.run.bind(git);
    let state: ReturnType<typeof countCommands> = { count: 0 };
    target.run = async (directory, args, ...rest) => {
        state.count++;
        state.before?.(args[0]);
        return args[0] === state.fail ? undefined : run(directory, args, ...rest);
    };
    return state;
}

// Replaces some lines by others, or by nothing if the text is '-'.
function edited(lines: Array<string>, ...changes: Array<[line: number, text: string]>): string {
    let texts = new Map(changes);
    return text(lines.map((line, i) => texts.get(i) ?? line).filter(line => line !== '-'));
}

suite('Git', function () {
    this.timeout(30000);
    let repository: TestRepository;
    let lines = numbered(20);

    setup(() => { repository = new TestRepository(); });
    teardown(() => fs.rmSync(repository.directory, { recursive: true, force: true }));

    test('uneven changes, committed or not', async () => {
        repository.commit(text(lines));
        await repository.bookmark('L10');
        repository.write(edited(lines, [2, 'x\ny\nL2'], [15, '-'], [16, '-'], [17, '-']));
        assert.strictEqual(await repository.place(), 'L10');
        repository.commit(edited(lines, [2, '-'], [7, 'L7\nL7b'], [10, '  L10 edited']));
        assert.strictEqual(await repository.place(), '  L10 edited');
        repository.commit(edited(lines, [10, '-']));
        assert.strictEqual(await repository.place(), 'absent');
        repository.commit(text(['new', ...lines]));
        assert.strictEqual(await repository.place(), 'L10');
    });

    test('switching between branches, each with changes of its own', async () => {
        repository.commit(text(lines));
        repository.run('checkout', '-q', '-b', 'one');
        repository.commit(edited(lines, [10, 'L10 on one']));
        await repository.bookmark('L10 on one');
        repository.run('checkout', '-q', '-b', 'two', 'main');
        // the neighbours are edited, which only the common ancestor can tell from an edit of the line
        repository.commit(edited(lines, [9, 'nine\nand a half'], [11, 'eleven']));
        assert.strictEqual(await repository.place(), 'L10');
        repository.run('checkout', '-q', 'one');
        assert.strictEqual(await repository.place(), 'L10 on one');
        repository.run('checkout', '-q', 'two');
        assert.strictEqual(await repository.place(), 'L10');
    });

    test('a line that the common ancestor doesn\'t have', async () => {
        repository.commit(text(lines));
        repository.run('checkout', '-q', '-b', 'one');
        repository.commit(edited(lines, [10, 'L10\nadded']));
        await repository.bookmark('added');
        repository.run('checkout', '-q', '-b', 'two', 'main');
        assert.strictEqual(await repository.place(), 'absent');
        repository.commit(edited(lines, [3, 'L3\nx'], [10, 'L10\nadded']));
        assert.strictEqual(await repository.place(), 'added');
        repository.run('checkout', '-q', 'one');
        assert.strictEqual(await repository.place(), 'added');
    });

    test('rebase, with the old commits gone', async () => {
        repository.commit(text(lines));
        repository.run('checkout', '-q', '-b', 'one');
        repository.commit(edited(lines, [10, 'L10\nadded']));
        await repository.bookmark('added');
        repository.run('checkout', '-q', 'main');
        repository.commit(edited(lines, [1, 'x\ny\nL1'], [18, '-']));
        repository.run('rebase', '-q', 'main', 'one');
        assert.strictEqual(await repository.place(), 'added');
        repository.run('commit', '-q', '--amend', '-m', 'other');
        repository.run('reflog', 'expire', '--expire=now', '--all');
        repository.run('gc', '-q', '--prune=now');
        assert.strictEqual(await repository.place(), 'added');
    });

    test('uncommitted lines, stashed and brought back', async () => {
        repository.commit(text(lines));
        repository.write(edited(lines, [10, 'L10\n}\nadded\n}']));
        await repository.bookmark('added');
        // formatted by another program, with changes elsewhere
        repository.write(edited(lines, [1, 'x\nL1'], [10, 'L10\n}\n  added\n}']));
        assert.strictEqual(await repository.place(), '  added');
        repository.run('stash', '-q');
        assert.strictEqual(await repository.place(), 'absent');
        repository.run('stash', 'pop', '-q');
        assert.strictEqual(await repository.place(), '  added');
        // committed without being noticed, and followed by another commit
        repository.commit();
        repository.commit(edited(lines, [1, '-'], [10, 'L10\n}\n  added\n}']));
        assert.strictEqual(await repository.place(), '  added');
    });

    test('an uncommitted line that was committed and changed unnoticed is not taken for a removed one', async () => {
        repository.commit(text(lines));
        repository.write(edited(lines, [10, 'L10\nadded']));
        await repository.bookmark('added');
        repository.commit();
        repository.commit(edited(lines, [10, 'L10 changed\nadded, changed\nmore']));
        assert.strictEqual(await repository.place(), 'added, changed?');
    });

    test('an older uncommitted version doesn\'t bring back a line that a later commit removed', async () => {
        repository.commit(text(lines));
        repository.write(edited(lines, [11, 'L11 changed']));
        await repository.bookmark('L10');
        repository.run('stash', '-q');
        assert.strictEqual(await repository.place(), 'L10');
        repository.commit(edited(lines, [3, 'x\nL3']));
        assert.strictEqual(await repository.place(), 'L10');
        repository.commit(edited(lines, [3, 'x\nL3'], [10, '-']));
        // compared with the stashed version alone, it could still be there
        assert.strictEqual(await repository.place(), 'absent');
    });

    test('bookmarks of a file share what git answers', async () => {
        let ids = [...Array(20).keys()].map(i => 'b' + i);
        let long = numbered(60);
        let record = async (shift: number) => {
            let gitFile = await repository.open() ?? assert.fail();
            repository.tracked = recordPlacements(repository.tracked, gitFile.version, ids.map(
                (bookmark, i) => ({ bookmark, line: i + 20 + shift, confirmed: false })
            ));
        };
        repository.commit(text(long));
        repository.run('branch', 'other');
        for (let i = 0; i < 4; i++) {
            repository.commit(text([...Array(i + 1).fill('new'), ...long]));
            await record(i + 1);
        }
        repository.run('checkout', '-q', 'other');
        repository.commit(text(['x', 'y', ...long]));

        let run = countCommands(repository.git);
        let gitFile = await repository.open() ?? assert.fail();
        let opened = run.count;
        assert.deepStrictEqual(await gitFile.place(repository.tracked, ids[0], 'L20'), { line: 22, uncertain: false });
        let first = run.count - opened;
        for (let [i, id] of ids.entries()) {
            assert.deepStrictEqual(await gitFile.place(repository.tracked, id, 'L' + (i + 20)), { line: i + 22, uncertain: false });
        }
        assert.strictEqual(run.count - opened, first);
        assert.ok(first > 4 && first < 12, String(first));
    });

    test('a command that failed or was stopped doesn\'t mislead the other bookmarks', async () => {
        repository.commit(text(lines));
        repository.run('checkout', '-q', '-b', 'one');
        repository.commit(edited(lines, [10, 'L10 on one']));
        await repository.bookmark('L10 on one');
        repository.run('checkout', '-q', '-b', 'two', 'main');
        repository.commit(edited(lines, [9, 'nine\nand a half'], [11, 'eleven']));

        let run = countCommands(repository.git);
        let gitFile = await repository.open() ?? assert.fail();
        run.fail = 'merge-base';
        let place = () => gitFile.place(repository.tracked, 'b', 'L10 on one');
        // without the common ancestor, the line can only be guessed
        assert.ok(isGuess(await place()));
        run.fail = undefined;
        assert.deepStrictEqual(await place(), { line: 11, uncertain: false });

        let controller = new AbortController();
        gitFile = await repository.open(controller.signal) ?? assert.fail();
        run.fail = 'merge-base';
        assert.ok(isGuess(await place()));
        run.before = () => controller.abort();
        // the direct comparison is known by now, but it is not the one to use
        assert.strictEqual(await place(), undefined);
    });

    test('an import that replaces a moved bookmark puts it back, and the next check leaves it there', async () => {
        repository.commit(text(lines));
        await repository.bookmark('L3');
        let icon = { name: 'default', shape: 'bookmark', color: '00ddddff', unicodeMarker: '' } as const;
        let list = new BookmarkList({
            folders: [{ id: 'f', name: 'one', uri: 'file:///one' }], groups: [{ id: 'g', ...icon }], trackedFiles: [repository.tracked],
            bookmarks: [{
                id: 'b', group: 'g', folder: 'f', path: name, line: 3, column: 0, lineText: 'L3', state: 'placed', uncertain: false
            }],
        }, icon);
        let exported = parseImport(serializeExport(list.getData(), { includeLineText: true, savedAt: new Date() }));
        assert.ok(exported.result === 'ok');

        list.forgetPlacements(['b']);
        list.setPosition('b', { line: 12, lineText: 'L12' });
        repository.tracked = list.getTrackedFile(repository.tracked) ?? assert.fail();
        await repository.bookmark('L12');
        list.setTrackedFile(repository.tracked);

        runImport(list, planImport(exported.data, {
            groups: new Set(['g']), mappings: new Map([['f', { from: '', to: { folder: 'f', path: '' } }]]), existingGroups: 'replace'
        }, list), () => false);
        let [{ id, line, lineText }] = list.bookmarks;
        assert.strictEqual(line, 3);
        let place = await (await repository.open())?.place(list.getTrackedFile(repository.tracked) ?? assert.fail(), id, lineText);
        assert.deepStrictEqual(place, { line: 3, uncertain: false });
    });

    test('line endings changed by git', async () => {
        repository.commit(text(lines));
        await repository.bookmark('L10');
        repository.run('config', 'core.autocrlf', 'true');
        fs.unlinkSync(path.join(repository.directory, name));
        repository.run('checkout', '-q', '--', name);
        assert.ok(repository.read().includes('\r\n'));
        let gitFile = await repository.open();
        assert.strictEqual(gitFile?.version.blob, gitFile?.version.head?.blob);
        // committed with other line endings
        repository.run('config', 'core.autocrlf', 'false');
        repository.commit(text(['new', ...lines]).replace(/\n/g, '\r\n'));
        assert.strictEqual(await repository.place(), 'L10');
    });

    test('no commits yet, untracked files and unsaved text', async () => {
        repository.write(text(lines));
        await repository.bookmark('L10');
        repository.write(text(['new', ...lines]));
        assert.strictEqual(await repository.place(), undefined);
        repository.write(text(lines));
        assert.strictEqual(await repository.place(), 'L10');
        let unsaved = await repository.open(undefined, text(lines));
        assert.deepStrictEqual(await unsaved?.place(repository.tracked, 'b', 'L10'), { line: 10, uncertain: false });
        unsaved = await repository.open(undefined, text(['new', ...lines]));
        assert.strictEqual(await unsaved?.place(repository.tracked, 'b', 'L10'), undefined);
    });

    test('renamed files, also in a repository that begins above or below the folder', async () => {
        repository.commit(text(lines));
        await repository.bookmark('L10');
        repository.run('mv', name, 'moved.txt');
        repository.run('commit', '-q', '-m', 'x');
        let signal = AbortSignal.timeout(5000);
        let source = path.join(repository.directory, 'src');
        fs.mkdirSync(source, { recursive: true });
        let find = async (folderRelative: string, paths: (path: string) => string) => findRenamed(
            repository.git, await openRepository(repository.git, source, folderRelative, signal) ?? assert.fail(), {
                ...repository.tracked, versions: repository.tracked.versions.map(version => ({ ...version, path: paths(version.path) }))
            }, signal
        );
        assert.strictEqual(await find('src', path => path), 'moved.txt');
        assert.strictEqual(await find('repo/src', path => 'repo/' + path), 'repo/moved.txt');
        assert.strictEqual(await find('', path => path.replace('src/', '')), undefined); // it left the folder
        assert.strictEqual(await openRepository(repository.git, source, 'link', signal), undefined);
    });

    test('looking for a renamed file takes no longer for each of many bookmarks', async () => {
        repository.commit(text(lines));
        let head = repository.run('rev-parse', 'HEAD').trim();
        let signal = AbortSignal.timeout(5000);
        let reads = 0;
        let placements = [...Array(500).keys()].map(i => ({
            get bookmark() {
                reads++;
                return 'b' + i;
            },
            version: 1, line: 1, confirmed: false
        }));
        let opened = await openRepository(repository.git, path.join(repository.directory, 'src'), 'src', signal) ?? assert.fail();
        await findRenamed(repository.git, opened, {
            ...repository.tracked, versions: [{ id: 1, blob: head, commit: head, path: name }], placements
        }, signal);
        assert.ok(reads <= 1000, String(reads));
    });

    test('missing versions of a partial clone are not fetched, also by older versions of git', async function () {
        if (process.platform === 'win32') {
            this.skip(); // needs a shell script
        }
        repository.commit(text(lines));
        repository.commit(edited(lines, [10, '-']));
        let [from, to] = ['HEAD~1', 'HEAD'].map(commit => repository.run('rev-parse', `${commit}:${name}`).trim());
        repository.run('config', 'uploadpack.allowFilter', 'true');
        repository.run('config', 'uploadpack.allowAnySHA1InWant', 'true');
        let clone = path.join(repository.directory, 'clone');
        repository.run('clone', '-q', '--no-checkout', '--filter=blob:none', 'file://' + repository.directory, clone);
        // these don't know GIT_NO_LAZY_FETCH
        let old = path.join(repository.directory, 'old-git');
        fs.writeFileSync(old, '#!/bin/sh\nunset GIT_NO_LAZY_FETCH\nexec git "$@"\n', { mode: 0o755 });
        let signal = AbortSignal.timeout(5000);
        assert.strictEqual((await new Git(old).diffBlobs(repository.directory, from, to, signal))?.length, 1);
        assert.strictEqual(await new Git(old).diffBlobs(clone, from, to, signal), undefined);
    });

    test('files that are converted for git are left alone', async () => {
        repository.write('*.txt filter=other\n', '.gitattributes');
        repository.commit(text(lines));
        assert.strictEqual(await repository.open(), undefined);
    });

    test('no program of the repository is run, and nothing is written', async () => {
        repository.commit(text(lines));
        await repository.bookmark('L10');
        let trap = path.join(repository.directory, 'trap');
        for (let key of ['diff.external', 'diff.x.textconv', 'diff.x.command', 'core.fsmonitor', 'core.pager']) {
            repository.run('config', key, `touch '${trap}' #`);
        }
        repository.write('*.txt diff=x\n', '.gitattributes');
        repository.write(text(['new', ...lines]));
        let count = () => execFileSync('find', [path.join(repository.directory, '.git', 'objects'), '-type', 'f']).toString();
        let before = count();
        assert.strictEqual(await repository.place(), 'L10');
        assert.ok(!fs.existsSync(trap));
        assert.strictEqual(count(), before);
        await assert.rejects(repository.git.diffBlobs(repository.directory, '--output=' + trap, 'x', AbortSignal.timeout(5000)));
    });

    test('a file that changes in the meantime, a stopped or missing program, and no repository', async () => {
        repository.commit(text(lines));
        await repository.bookmark('L10');
        repository.write(text(['new', ...lines]));
        let gitFile = await repository.open() ?? assert.fail();
        repository.write(text(['new', 'newer', ...lines]));
        assert.strictEqual(await gitFile.place(repository.tracked, 'b', 'L10'), undefined);
        assert.strictEqual(await repository.open(AbortSignal.abort()), undefined);
        let signal = AbortSignal.timeout(5000);
        assert.strictEqual(await new Git('/no/such/git').findRepository(repository.directory, signal), undefined);
        assert.strictEqual(await repository.git.findRepository(os.tmpdir(), signal), undefined);
    });

    test('random changes on two branches', async () => {
        let random = 12345;
        let next = (limit: number) => {
            random = (random * 1103515245 + 12345) % 0x80000000;
            return Math.floor(random / 0x80000000 * limit);
        };
        let count = 0;
        let change = (content: Array<string>) => {
            for (let i = 0; i < 4; i++) {
                let at = next(content.length);
                if (next(2) === 0) {
                    content.splice(at, 0, ...Array.from({ length: 1 + next(3) }, () => 'N' + count++));
                } else if (!content.slice(at, at + 2).includes('L20')) {
                    content.splice(at, 2);
                }
            }
        };
        let branches: { [name: string]: Array<string> } = { main: numbered(40), other: numbered(40) };
        repository.commit(text(branches.main));
        repository.run('branch', 'other');
        await repository.bookmark('L20');
        for (let i = 0; i < 25; i++) {
            let branch = next(2) === 0 ? 'main' : 'other';
            repository.run('checkout', '-q', branch);
            change(branches[branch]);
            repository.commit(text(branches[branch]));
            let place = await repository.place();
            // a replaced block can leave it open where the line went, but it must not be wrong without saying so
            assert.ok(place === 'L20' || place?.endsWith('?'), `round ${i}: ${place}`);
        }
        repository.run('checkout', '-q', 'main');
        assert.strictEqual(await repository.place(), 'L20');
    });
});
