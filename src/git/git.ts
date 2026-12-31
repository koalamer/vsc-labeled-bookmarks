import { execFile } from 'child_process';
import { isGitId } from '../core/data_format';
import { Hunk, parseDiff } from '../core/file_diff';

const maxOutput = 64 * 1024 * 1024;

// Without external programs, and with what the user's settings could change.
const diffOptions = ['--no-ext-diff', '--no-textconv', '--no-color'];

export interface HeadFile {
    readonly commit: string;
    readonly blob: string | undefined; // undefined if the commit doesn't have the file
}

// Runs the git program, and only commands that change nothing.
// Every method returns undefined if git can't answer, or if it was stopped by the signal.
export class Git {
    constructor(private readonly program: string) { }

    // The directory must exist. Returns the top of its repository, and its path below that.
    public async findRepository(
        directory: string, signal: AbortSignal
    ): Promise<{ root: string, prefix: string } | undefined> {
        let output = await this.run(directory, ['rev-parse', '--show-toplevel', '--show-prefix'], signal);
        let [root, prefix] = output?.split('\n') ?? [];
        return root ? { root, prefix: prefix ?? '' } : undefined;
    }

    // Whether files are changed by a program or converted before they are committed, for example by Git LFS.
    // Their committed versions say nothing about their lines.
    public async isFiltered(root: string, path: string, signal: AbortSignal): Promise<boolean | undefined> {
        let output = await this.run(
            root, ['check-attr', '-z', 'filter', 'working-tree-encoding', '--', path], signal
        );
        let fields = output?.split('\0');
        return fields && [fields[2], fields[5]].some(value => value !== 'unspecified' && value !== 'unset');
    }

    // The id that git would give to a content of the file. Nothing is stored.
    public async hash(root: string, path: string, content: Uint8Array, signal: AbortSignal): Promise<string | undefined> {
        return readId(await this.run(root, ['hash-object', '--stdin', '--path=' + path], signal, content));
    }

    public async getHead(root: string, signal: AbortSignal): Promise<string | undefined> {
        return readId(await this.run(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], signal));
    }

    // The version of a file in a commit.
    public async getBlob(root: string, commit: string, path: string, signal: AbortSignal): Promise<string | undefined> {
        requireId(commit);
        let output = await this.run(root, ['ls-tree', '-z', commit, '--', path], signal);
        // links are files too, but their content is a path
        return readId(/^100\d{3} blob ([0-9a-f]+)\t/.exec(output ?? '')?.[1]);
    }

    // How many commits each of two commits has that the other one doesn't.
    public async compareCommits(
        root: string, a: string, b: string, signal: AbortSignal
    ): Promise<{ onlyInA: number, onlyInB: number } | undefined> {
        requireId(a, b);
        let output = await this.run(root, ['rev-list', '--left-right', '--count', `${a}...${b}`, '--'], signal);
        let counts = /^(\d+)\s+(\d+)/.exec(output ?? '');
        return counts === null ? undefined : { onlyInA: Number(counts[1]), onlyInB: Number(counts[2]) };
    }

    public async getCommonAncestor(root: string, a: string, b: string, signal: AbortSignal): Promise<string | undefined> {
        requireId(a, b);
        return readId((await this.run(root, ['merge-base', a, b], signal))?.split('\n')[0]);
    }

    public async diffBlobs(root: string, from: string, to: string, signal: AbortSignal): Promise<ReadonlyArray<Hunk> | undefined> {
        requireId(from, to);
        return from === to ? [] : this.diff(root, [from, to, '--'], to, signal);
    }

    // Compares with the file on the disk, which has to be the version with the given id.
    public async diffFile(
        root: string, from: string, path: string, expected: string, signal: AbortSignal
    ): Promise<ReadonlyArray<Hunk> | undefined> {
        requireId(from, expected);
        return from === expected ? [] : this.diff(root, [from, '--', path], expected, signal);
    }

    // The files that have another path in the second commit, as pairs of the old and the new path.
    public async getRenames(
        root: string, from: string, to: string, signal: AbortSignal
    ): Promise<ReadonlyMap<string, string> | undefined> {
        requireId(from, to);
        let output = await this.run(
            root, ['diff', ...diffOptions, '--name-status', '-z', '-M', '--diff-filter=R', from, to, '--'], signal
        );
        let fields = output?.split('\0');
        if (fields === undefined) {
            return undefined;
        }
        let renames = new Map<string, string>();
        for (let i = 0; i + 2 < fields.length; i += 3) {
            renames.set(fields[i + 1], fields[i + 2]);
        }
        return renames;
    }

    private async diff(
        root: string, what: ReadonlyArray<string>, expected: string, signal: AbortSignal
    ): Promise<ReadonlyArray<Hunk> | undefined> {
        let output = await this.run(root, [
            'diff', ...diffOptions, '--text', '--full-index', '--ignore-cr-at-eol', '-U0', '--inter-hunk-context=0', ...what
        ], signal);
        let diff = output === undefined ? undefined : parseDiff(output);
        // the file may have changed since the caller read it
        let isExpected = diff?.newBlob === expected || diff?.newBlob === undefined && diff?.hunks.length === 0;
        return isExpected ? diff?.hunks : undefined;
    }

    // Arguments go to the program as they are, not through a shell. Undefined if it fails.
    private run(
        directory: string, args: ReadonlyArray<string>, signal: AbortSignal, input?: Uint8Array
    ): Promise<string | undefined> {
        return new Promise(resolve => {
            try {
                let child = execFile(this.program, ['--no-pager', '-c', 'core.fsmonitor=false', ...args], {
                    cwd: directory, env: getEnvironment(), signal, maxBuffer: maxOutput, windowsHide: true, encoding: 'utf8',
                }, (error, stdout) => resolve(error === null ? stdout : undefined));
                // it may end without reading everything
                child.stdin?.on('error', () => { });
                child.stdin?.end(input);
            } catch {
                resolve(undefined);
            }
        });
    }
}

function getEnvironment(): NodeJS.ProcessEnv {
    let environment = { ...process.env };
    // set if VS Code was started by git, and would make it look at another repository
    for (let name of Object.keys(environment)) {
        if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR|NAMESPACE|OBJECT_DIRECTORY|EXTERNAL_DIFF|DIFF_OPTS)$/i.test(name)) {
            delete environment[name];
        }
    }
    /* eslint-disable @typescript-eslint/naming-convention */
    return Object.assign(environment, {
        'LC_ALL': 'C',
        'GIT_OPTIONAL_LOCKS': '0', // don't get in the way of the user's git commands
        'GIT_LITERAL_PATHSPECS': '1', // file names can contain * and [
        'GIT_NO_LAZY_FETCH': '1', // no network
        'GIT_ALLOW_PROTOCOL': 'none', // the same for versions of git that don't know the one above
        'GIT_TERMINAL_PROMPT': '0',
    });
    /* eslint-enable @typescript-eslint/naming-convention */
}

function readId(text: string | undefined): string | undefined {
    let id = text?.trim();
    return isGitId(id) ? id : undefined;
}

// Anything else could be taken for an option, and some of those write files.
function requireId(...ids: Array<string>) {
    if (!ids.every(isGitId)) {
        throw new Error('Not a git id');
    }
}
