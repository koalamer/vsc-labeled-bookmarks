# How VS Code and git behave

What the design relies on and the documentation doesn't say. Tested on 2026-12-30 on Linux in VS Code 1.97.0 and 1.151.1 with the same results, unless noted otherwise. Not tested: Windows, macOS, remote windows.

If one of these changes in a later version of VS Code, the tests may not notice.

## Workspace storage

Tried in 1.151.1, each case opened twice:

| Window | Second time |
|---|---|
| Plain folder, no workspace file | Data kept |
| Single file or empty window | Data gone. Each window gets a new storage, and `storageUri` is undefined. |
| Second folder added to a plain folder | Extensions restart in an untitled workspace with **empty** storage. The folder's own storage is used again when it is opened alone. |
| That second folder removed again | Still the untitled workspace, with its own storage |
| Untitled workspace saved to a file | **Empty** storage, both `workspaceState` and `storageUri` (also in 1.97.0) |

**Which storage a window gets:** read in the source of 1.97.0 and 1.151.1 (`main.js` and `mainImpl.js`, the same in both). The storage of a single local folder is named by an MD5 hash of its path, together with its inode on Linux, or its creation time on Windows and macOS. So a folder that is deleted and created again, for example by cloning it, gets new storage. This last part was also tried on Linux, in both versions, but nothing on Windows and macOS. For folders that aren't local, only the location counts.

- There is no warning before the restart, and the old storage can't be read.
- `onDidChangeWorkspaceFolders` isn't reliable when the first folder changes, as extensions restart. So the folders are also compared at every start.

## Saving at shutdown

| Saved | Result |
|---|---|
| `workspaceState.update`, 1.5 s before closing | Kept |
| `workspaceState.update` right before closing, not awaited | Lost |
| `workspaceState.update` in `deactivate()` | Rejected with "Canceled", lost |
| File in `storageUri`, written with Node's `fs` in `deactivate()`, even after 300 ms | Kept |

VS Code logs a warning if an extension's `workspaceState` exceeds 512 KB.

## Outside changes to open files

With a 100-line file open, changed by another program:

| Change on disk | What the extension gets |
|---|---|
| Lines 5 and 50 edited | **One** change replacing lines 5 to 50 |
| A line added at the top, or lines at the end | One insertion there |
| Every line changed | One change replacing the whole file |
| File deleted and created again at once | Like a normal change |
| File has unsaved edits in the editor | No event, the editor keeps its text |
| File over 50 MB | Extensions can't open it |

A change event has the new text, but of the old text only the range and length.

**Telling it from typing:** `isDirty` still has its old value when a change is reported. If the edit changes it, a second event without any changes follows.

| Action | `isDirty` with the change | `reason` | Event after it |
|---|---|---|---|
| First edit in a saved file | `false` | none | No changes, `isDirty` is `true` |
| Outside change, or reverting the file | `false` | none | None, or one with `isDirty` still `false` |
| Undo or redo | Old value | Undo or redo | Only if `isDirty` changes |

So a change with `isDirty` `false` and no `reason` is an outside change only if no event with `isDirty` `true` follows. That one came 0.3 to 1.1 ms later. `src/edit_events.ts` waits up to 50 ms, and then handles events that are already waiting first, as the process can be busy for longer.

## Move Line Up and Move Line Down

Read in the source of 1.97.0 and 1.151.1 (`MoveLinesCommand`, the same in both), not tried. Each is one edit with two changes, and the selected lines themselves are not touched:

| Action | Removed | Inserted |
|---|---|---|
| Down | From the end of the last selected line to the end of the line below | That line and a line break, at the start of the first selected line |
| Up | The line above with its line break | A line break and that line, at the end of the last selected line |
| A single empty line, up or down | The text of the neighbour, but not its line break | That text, in the empty line. If both are empty, nothing changes. |

- Moving down can change the indentation of the inserted line. In both directions, further changes can replace the indentation of the selected lines.
- With several cursors, there are such changes for each of them.
- A line with only spaces is not an empty one here.

## Checkout with git

With one file open, and git run outside VS Code:

- The file changed in the editor 78 to 87 ms after git had finished. The commit on disk was always the new one by then.
- The git extension reported the new commit 1.1 to 3.2 s later, and not within 6 s if the window had no focus.

So the file change is the signal to start, and the current commit has to come from git itself, not from the git extension. A rebase that takes long or stops at a conflict wasn't tested.

## Git

Checked with git 2.53:

- `git diff <blob> <blob>` compares two versions of a file without a commit. The blob id survives a rebase, the commit id doesn't.
- `git diff -M <commit> <commit>` reports renames, but only without a path.
- `git hash-object --path=<file> --stdin` gives the id of any text, applies the line ending rules, and stores nothing. With `-w` it would write to the repository.
- `git diff` can run a program named in the repository's settings (`diff.external`). `--no-ext-diff --no-textconv` prevents that.
- `git diff HEAD` shows uncommitted lines only as a block of added lines. That is why the distance from the last committed line is saved.
- **Comparing sibling branches:** if one changed the line and the other its neighbours, the direct comparison was ambiguous and the way through the common ancestor exact. If both added the same line, it was the other way round.
- The git extension's `diffBetween(A, B)` compares B with the common ancestor, not with A (1.151.1).

## Icons and the user interface

- `data:` URIs with SVG work for icons in the gutter, the tree view and popups, emoji included.
- One decoration type can have a different label for each range (`renderOptions`). Two decoration types on a line show only one gutter icon, but both labels.
- **Breakpoints:** a click on a gutter icon does nothing. F9 works there, and the right-click menu offers "Add Breakpoint".
- **Popup icons** are about 16 pixels wide, so a small "?" is unreadable without a disc behind it.
- **Notifications** turn `[text](target)` into a link if the target begins with `command:`, `file:`, `http://` or `https://`. Read in the source of 1.97.0 and 1.151.1 (`linkedText`), not tried.
- **Status bar:** icons only from a font (`contributes.icons`), and one color per item.
- **The Activity Bar** shows an SVG in the theme's color. The built-in icons have lines of 1.5 pixels at 24 pixels.
- Extensions can't read a theme's colors, only its kind, and `ThemeColor` doesn't work inside an SVG.
- An own shortcut wins over one of VS Code if the conditions are the same.

## Documents

- A file in an outer and an inner open folder is the same document. `getWorkspaceFolder` returns the inner folder.
- **Notebook cells** have URIs that depend on their order when the notebook was opened, so they can't be used to find a cell again.

## Marketplace

VS Code 1.97.0 installed the latest version of an extension that supports it, not the newest one. So users of older versions keep 1.x.

## Trying things out

For facts like these, a throwaway extension outside the repository works well: start VS Code from `.vscode-test/` with `--extensionDevelopmentPath`, and a temporary `--user-data-dir` and `--extensions-dir`. Unset the `VSCODE_*` and `ELECTRON_RUN_AS_NODE` environment variables first if you are in a VS Code terminal. Screenshots and key presses work through `--remote-debugging-port`. With `--extensionTestsPath`, modal dialogs are refused.
