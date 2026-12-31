import * as vscode from 'vscode';
import { ChangeTracker } from './core/change_tracker';
import { EditEvents } from './edit_events';
import { FileChecks } from './file_checks';
import { GitAccess } from './git_access';
import { OpenedWorkspace, openWorkspace } from './open_workspace';
import { commandPrefix, Commands } from './ui/commands';
import { EditorDecorations } from './ui/editor_decorations';
import { Exporter } from './ui/exporter';
import { Importer } from './ui/importer';
import { Navigator } from './ui/navigator';
import { Pickers } from './ui/pickers';
import { Prompts } from './ui/prompts';
import { Settings } from './ui/settings';
import { StatusBar } from './ui/status_bar';
import { BookmarkTreeView } from './ui/tree_view';
import { ViewState } from './ui/view_state';

let close = async () => { };

export async function activate(context: vscode.ExtensionContext) {
    let log = vscode.window.createOutputChannel('Labeled Bookmarks', { log: true });
    let settings = new Settings();
    context.subscriptions.push(log, settings);

    let isFailureShown = false;
    let opened = await openWorkspace(context, {
        defaultGroup: settings.defaultGroup,
        storeLineText: settings.values.storeLineText,
        onError: error => {
            log.error('Saving or cleaning up failed: ' + describeError(error));
        },
        // shown once, and again if it fails after it worked in the meantime
        onSaved: isSaved => {
            let isNew = !isSaved && !isFailureShown;
            isFailureShown = !isSaved;
            if (isNew) {
                void vscode.window.showErrorMessage(
                    'The bookmarks could not be saved. This is tried again with every change of a bookmark.'
                );
            }
        },
    });

    if (opened.result === 'ok') {
        connect(context, opened, settings);
        return;
    }

    let reason = 'The bookmarks could not be loaded. Nothing was changed. Reload the window to try again.';
    if (opened.result === 'newer') {
        reason = 'The bookmarks of this workspace were saved by a newer version of Labeled Bookmarks. Update the extension to use them.';
    } else {
        log.error('Loading failed: ' + describeError(opened.error));
    }
    let showReason = () => { void vscode.window.showErrorMessage(reason); };
    showReason();
    void vscode.commands.executeCommand('setContext', 'labeledBookmarks.unavailable', opened.result);
    for (let { command } of context.extension.packageJSON.contributes.commands as Array<{ command: string }>) {
        if (command.startsWith(commandPrefix)) {
            context.subscriptions.push(vscode.commands.registerCommand(command, showReason));
        }
    }
}

// VS Code waits for the last save.
export function deactivate(): Promise<void> {
    return close();
}

function connect(context: vscode.ExtensionContext, workspace: OpenedWorkspace, settings: Settings) {
    let { list, folders, storage } = workspace;
    let view = new ViewState(list, storage);
    let tracker = new ChangeTracker(list);
    let decorations = new EditorDecorations(list, folders, settings, view);
    let checks: FileChecks = new FileChecks(list, tracker, folders, new GitAccess(settings), () => edits.flush());
    let edits = new EditEvents(tracker, folders, checks, document => decorations.linesChanged(document));
    let navigator = new Navigator(list, folders, edits, checks);
    let pickers = new Pickers(list, navigator);
    let exporter = new Exporter(list, pickers, settings, context.globalState, () => edits.flush());
    let importer = new Importer(list, folders, pickers, context.globalState, () => edits.flush());
    let tree = new BookmarkTreeView(list, folders);
    let prompts = new Prompts(workspace, settings, exporter);
    let commands = new Commands({
        list, folders, tracker, edits, checks, navigator, pickers, settings, tree, view, state: context.workspaceState,
        exporter, importer
    });
    context.subscriptions.push(
        folders, view, tracker, decorations, edits, checks, new StatusBar(list, view), tree, prompts, commands.register()
    );
    close = () => {
        edits.flush();
        checks.dispose();
        return storage.close();
    };
    context.subscriptions.push(settings.onDidChange(({ useGit }) => {
        if (settings.values.useGit && !useGit) {
            void checks.checkAll();
        }
    }));
    prompts.start();
    void checks.checkAll();
}

// Messages can contain paths, which don't belong in a log.
function describeError(error: unknown): string {
    let { code, name } = error as { code?: unknown, name?: unknown } ?? {};
    return String(code ?? name ?? 'unknown error');
}
