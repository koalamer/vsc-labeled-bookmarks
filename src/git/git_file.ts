import { describeInCommitted, findUncommittedLine, followLine, FoundLine, Hunk } from '../core/file_diff';
import { FileVersion, Placement, TrackedFile } from '../core/model';
import { placementsOf, SeenLine, SeenVersion } from '../core/placement_history';
import { Git } from './git';

// Paths are relative to the workspace folder here, but git counts them from the top of the repository.
export interface Repository {
    readonly root: string;
    toGit(path: string): string | undefined;
    fromGit(path: string): string | undefined;
}

type Origin = { readonly placement: Placement, readonly version: FileVersion };

// The repository a directory is in. The directory is also given relative to the workspace folder.
export async function openRepository(
    git: Git, directory: string, relative: string, signal: AbortSignal
): Promise<Repository | undefined> {
    let found = await git.findRepository(directory, signal);
    if (found === undefined) {
        return undefined;
    }
    let { root, prefix } = found;
    let inFolder = relative === '' ? '' : relative + '/';
    let replaceStart = (path: string, from: string, to: string) =>
        path.startsWith(from) ? to + path.substring(from.length) : undefined;

    // The repository can begin above the folder or inside it. A symbolic link can make the two paths unrelated.
    let above = prefix.endsWith(inFolder) ? prefix.substring(0, prefix.length - inFolder.length) : undefined;
    if (above !== undefined) {
        let start = above;
        return { root, toGit: path => start + path, fromGit: path => replaceStart(path, start, '') };
    }
    if (inFolder.endsWith(prefix)) {
        let start = inFolder.substring(0, inFolder.length - prefix.length);
        return { root, toGit: path => replaceStart(path, start, ''), fromGit: path => start + path };
    }
    return undefined;
}

// A file as it is now, seen through git.
export class GitFile {
    // What git answered so far, as the bookmarks of a file mostly need the same.
    private readonly answers = new Map<string, Promise<unknown>>();
    private readonly unanswered = new Set<string>();

    private constructor(
        private readonly git: Git,
        private readonly repository: Repository,
        private readonly gitPath: string,
        private readonly signal: AbortSignal,
        private readonly commit: string | undefined, // the one that is checked out
        public readonly isSaved: boolean, // only saved versions are worth remembering
        public readonly version: SeenVersion
    ) { }

    // The content has to be what is on the disk if isSaved is set.
    // Otherwise only versions that are known already can be recognised.
    public static async open(
        git: Git, repository: Repository, path: string, content: Uint8Array, isSaved: boolean, signal: AbortSignal
    ): Promise<GitFile | undefined> {
        let gitPath = repository.toGit(path);
        if (gitPath === undefined || await git.isFiltered(repository.root, gitPath, signal) !== false) {
            return undefined;
        }
        let [blob, commit] = await Promise.all([
            git.hash(repository.root, gitPath, content, signal), git.getHead(repository.root, signal)
        ]);
        if (blob === undefined) {
            return undefined;
        }
        let headBlob = commit === undefined ? undefined : await git.getBlob(repository.root, commit, gitPath, signal);
        let head = commit === undefined || headBlob === undefined ? undefined : { commit, blob: headBlob };
        return new GitFile(git, repository, gitPath, signal, commit, isSaved, { blob, path, head });
    }

    // Where a bookmark is now, according to its placement history. Undefined if that says nothing.
    public async place(file: TrackedFile, bookmark: string, lineText: string | undefined): Promise<FoundLine | undefined> {
        let history = placementsOf(file, bookmark);
        let same = history.find(({ version }) => version.blob === this.version.blob);
        if (same !== undefined) {
            return same.placement.line === null ? 'absent' : { line: same.placement.line, uncertain: false };
        }
        if (!this.isSaved) {
            return undefined;
        }

        let result = await this.placeFromHistory(file, bookmark, lineText, history);
        // what was stopped looks like something git doesn't have, so nothing concluded from that counts
        return this.signal.aborted ? undefined : result;
    }

    private async placeFromHistory(
        file: TrackedFile, bookmark: string, lineText: string | undefined, history: ReadonlyArray<Origin>
    ): Promise<FoundLine | undefined> {
        let result = await this.placeFromCommit(file, bookmark, lineText, history);
        if (isCertain(result)) {
            return result;
        }
        // its version may have been committed since without being noticed
        let uncommitted = history.find(({ version, placement }) => version.commit === undefined && placement.line !== null);
        let direct = uncommitted && await this.compare(uncommitted, lineText);
        // if it was the last one with the line, the commits can only tell that they never had it
        let isLast = uncommitted === history.find(({ placement }) => placement.line !== null);
        return isCertain(direct) || result === 'absent' && isLast ? direct ?? result : result ?? direct;
    }

    // Where the lines are in the commit that is checked out, if the file has changes since then.
    public async describeInHead(lines: ReadonlyArray<number>): Promise<ReadonlyArray<SeenLine['inHead']>> {
        let { head, blob } = this.version;
        let hunks = head === undefined || head.blob === blob || !this.isSaved ? undefined : await this.diffTo(head.blob);
        return lines.map(line => hunks && describeInCommitted(hunks, line));
    }

    private async placeFromCommit(
        file: TrackedFile, bookmark: string, lineText: string | undefined, history: ReadonlyArray<Origin>
    ): Promise<FoundLine | undefined> {
        let origins = history.filter(({ version, placement }) =>
            version.commit !== undefined && (placement.line !== null || placement.afterLine !== undefined)
        );
        let commit = this.commit;
        let compared = commit === undefined ? [] : (await Promise.all(origins.map(async origin => {
            let other = origin.version.commit as string;
            let relation = await this.ask(`relation ${other}`, () =>
                this.git.compareCommits(this.repository.root, commit, other, this.signal)
            );
            return relation === undefined ? [] : [{ ...origin, ...relation }];
        }))).flat().sort((a, b) => a.onlyInA + a.onlyInB - b.onlyInA - b.onlyInB);

        // small errors don't add up if a confirmed placement is used
        let ancestors = compared.filter(({ onlyInB }) => onlyInB === 0);
        let confirmed = ancestors.find(({ placement }) => placement.confirmed);
        if (confirmed !== undefined) {
            let result = await this.compare(confirmed, lineText);
            if (isCertain(result)) {
                return result;
            }
        }
        for (let ancestor of ancestors) {
            let result = await this.compare(ancestor, lineText);
            if (result !== undefined) {
                return result;
            }
        }

        for (let origin of compared.filter(({ onlyInB }) => onlyInB > 0)) {
            let result = await this.compareThroughAncestor(file, bookmark, origin, lineText)
                ?? await this.compare(origin, lineText);
            if (result !== undefined) {
                return result;
            }
        }

        // the commits may be gone after a rebase, while their versions of the file are still there
        for (let origin of origins) {
            let result = await this.compare(origin, lineText);
            if (result !== undefined) {
                return result;
            }
        }
        return undefined;
    }

    // Undefined if the common ancestor doesn't have the line for certain.
    private async compareThroughAncestor(
        file: TrackedFile, bookmark: string, { version, placement }: Origin, lineText: string | undefined
    ): Promise<FoundLine | undefined> {
        if (placement.line === null) {
            return undefined;
        }
        let { git, repository: { root }, signal } = this;
        let commit = version.commit as string;
        let ancestor = await this.ask(`ancestor ${commit}`, () =>
            git.getCommonAncestor(root, this.commit as string, commit, signal)
        );
        if (ancestor === undefined) {
            return undefined;
        }
        let oldPath = this.repository.toGit(version.path);
        let getBlob = (path: string) => this.ask(`blob ${ancestor} ${path}`, () => git.getBlob(root, ancestor, path, signal));
        let blob = await getBlob(this.gitPath) ?? (oldPath === undefined ? undefined : await getBlob(oldPath));
        if (blob === undefined) {
            return undefined;
        }

        let known = placementsOf(file, bookmark).find(origin => origin.version.blob === blob)?.placement;
        let hunks = known === undefined
            ? await this.ask(`diff ${version.blob} ${blob}`, () => git.diffBlobs(root, version.blob, blob, signal))
            : undefined;
        let inAncestor: FoundLine | undefined = known === undefined
            ? hunks && followLine(hunks, placement.line, lineText)
            : known.line === null ? 'absent' : { line: known.line, uncertain: false };
        if (!isCertain(inAncestor)) {
            return undefined;
        }
        let toNow = await this.diffTo(blob);
        return toNow && followLine(toNow, inAncestor.line, lineText);
    }

    private async compare({ version, placement }: Origin, lineText: string | undefined): Promise<FoundLine | undefined> {
        let hunks = await this.diffTo(version.blob);
        if (hunks === undefined) {
            return undefined;
        }
        let { line, afterLine, offset } = placement;
        if (line !== null) {
            return followLine(hunks, line, lineText);
        }
        return afterLine === undefined || offset === undefined
            ? undefined
            : findUncommittedLine(hunks, { afterLine, offset }, lineText);
    }

    private diffTo(blob: string): Promise<ReadonlyArray<Hunk> | undefined> {
        return this.ask(`diff ${blob}`, () =>
            this.git.diffFile(this.repository.root, blob, this.gitPath, this.version.blob, this.signal)
        );
    }

    // Runs a command only once. If there was no answer, it is tried a second time, as it may only have failed to start.
    private ask<T>(key: string, command: () => Promise<T | undefined>): Promise<T | undefined> {
        let known = this.answers.get(key) as Promise<T | undefined> | undefined;
        if (known !== undefined) {
            return known;
        }
        let answer = command().then(result => {
            if (result === undefined && !this.unanswered.has(key)) {
                this.unanswered.add(key);
                this.answers.delete(key);
            }
            return result;
        });
        this.answers.set(key, answer);
        return answer;
    }
}

// Where git says that a file went, comparing the commits it is known from with the one that is checked out.
export async function findRenamed(
    git: Git, repository: Repository, file: TrackedFile, signal: AbortSignal
): Promise<string | undefined> {
    let head = await git.getHead(repository.root, signal);
    let versions = new Map(file.versions.map(version => [version.id, version]));
    let seen = new Set<string>();
    // newest first
    for (let id of new Set(file.placements.map(({ version }) => version))) {
        let version = versions.get(id);
        let oldPath = version && repository.toGit(version.path);
        if (head === undefined || version?.commit === undefined || oldPath === undefined || seen.has(version.commit)) {
            continue;
        }
        seen.add(version.commit);
        let renamed = (await git.getRenames(repository.root, version.commit, head, signal))?.get(oldPath);
        let path = renamed === undefined ? undefined : repository.fromGit(renamed);
        if (path !== undefined || seen.size >= 5) {
            return path;
        }
    }
    return undefined;
}

function isCertain(found: FoundLine | undefined): found is { line: number, uncertain: false } {
    return found !== undefined && found !== 'absent' && !found.uncertain;
}
