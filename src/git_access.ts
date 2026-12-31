import * as vscode from 'vscode';
import { Git } from './git/git';
import { Settings } from './ui/settings';

// The part of the git extension's interface that is needed here.
interface GitExtension {
    getAPI(version: 1): { readonly git: { readonly path: string } };
}

// Finds the git program, and decides whether it may be used.
export class GitAccess {
    private git: { readonly path: string, readonly git: Git } | undefined;

    constructor(private readonly settings: Settings) { }

    // A repository's own settings can make git run other programs, so the workspace has to be trusted.
    // Without the git extension git isn't used, as looking for the program ourselves could find one in the workspace.
    public async getGit(): Promise<Git | undefined> {
        if (!this.isAllowed()) {
            return undefined;
        }
        let path: string;
        try {
            let extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
            if (extension === undefined) {
                return undefined;
            }
            path = (await extension.activate()).getAPI(1).git.path;
        } catch {
            return undefined; // it is turned off, or found no git
        }
        if (!path || !this.isAllowed()) {
            return undefined;
        }
        if (this.git?.path !== path) {
            this.git = { path, git: new Git(path) };
        }
        return this.git.git;
    }

    private isAllowed(): boolean {
        return this.settings.values.useGit && vscode.workspace.isTrusted;
    }
}
