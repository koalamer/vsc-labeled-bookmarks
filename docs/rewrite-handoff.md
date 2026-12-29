# Rewrite handoff

State as of 2026-12-29. This is for whoever continues the work in a new session, with no access to the earlier conversation.

**Goal:** understand the extension, then rewrite it in steps with better structure, JSON export/import, smarter bookmark tracking and git awareness.

**Next action:** go through the [open decisions](#open-decisions) with the owner, starting with the [commands and settings](#commands-and-settings-proposal) proposal, which the owner has not seen yet. Then detail the module structure and the test plan. **Do not start implementing:** the owner wants all details of the rewrite worked out first (2026-12-29).

## Where things stand

| Branch | Commit | State |
|---|---|---|
| `main` | `c11e393` | Released 1.1.11 |
| `release/1.1.12` | `f92c9a8` | Bug fixes and tests (`c1b2cca`), Node pin (`9644b48`), tooling upgrade (`f92c9a8`), committed locally. **Not pushed, merged or published.** |
| `origin/selectable-storage` | `a90865e` | Unreleased 2021-2022 experiment (calls itself 1.1.13). Source of ideas, not to be merged. |

This document is committed on `release/1.1.12`, after the commits listed above. It is not part of the extension package.

Left for the owner to release 1.1.12: try the extension (F5), especially renaming and deleting a folder that has bookmarks in it; push; merge; publish. The changelog date is 2026-12-29.

## Decisions

Discussed with the owner on 2026-12-29.

**Decided**
- **Minimum VS Code version:** raise to 1.97. Checked in the published typings: `DocumentPasteEditProvider` is in 1.97.0 and not in 1.96.0.
- **Git diffs:** the owner wants outside changes to a file read from git and handled like normal edits. See [Git awareness](#git-awareness).
- **Single-letter labels:** remove the special handling (uniqueness, relocation), so that all labels are generic. The owner never used it. Existing ones become ordinary labels. Needs a changelog entry.
- **Lost lines:** when git removes a bookmarked line, keep the bookmark as *dormant* and restore it if the line comes back through another git operation.
- **Letters on icons:** remove them from vector icons. Unicode character icons stay as they are; circled letters can replace the old look. The command to set a group's icon character is dropped from the adoption list.
- **Placement history:** the owner proposed keeping a limited history (10 or 20) of where each bookmark was on different commits, and preferring comparison with a parent or common ancestor over comparing sibling branches. See [Placement history](#placement-history).
- **File versions:** identify them by git's stable content id (the blob id), as well as the commit.
- **Git CLI:** use it for more precise comparisons. See [Git CLI](#git-cli).
- **Dormant bookmarks:** shown in a collapsed section of the tree view, and visually marked if possible. *Proposed by Claude, no objection:* navigation skips them, they never expire, and a command clears them.
- **Every outside change is tracked the same way,** whether made by VS Code, git or another editor. For a file that isn't open, noticing the change when the file is next opened is acceptable. Deleting a line by hand in VS Code still deletes the bookmark, apart from undo and cut/paste.
- **Adoption list:** confirmed. Later ideas are treated as new features.
- **Multi-folder workspaces must be supported,** including two git worktrees of one repository on different branches. The original design didn't handle this.
- **Worktrees:** separate bookmarks in each. No separate copy command: exports include the placement history, so export and import do it as well.
- **Bookmarks belong to the workspace,** not to the folder. One of the owner's concerns: a bookmark file inside a folder could be committed and confuse other users.
- **Folder removed from the workspace:** delete its bookmarks, after offering to export them. See [Removing a folder](#removing-a-folder).
- **No file storage** for live bookmarks. Only workspace storage, plus export and import. The "switch" and "move" storage actions and the status bar storage location are dropped with it.
- **Folder removal prompt closed without an answer:** keep the bookmarks hidden and ask again at the next start.
- **[Storage format](#storage-format):** accepted.
- **Stay inside the workspace:** the extension must not do file operations outside the workspace folders, even if its stored data was tampered with. See [Security and privacy](#security-and-privacy).
- **Old bookmarks must be migrated** into the rewritten extension.
- **Release as version 2.0.0 of the same extension.** Keep the old data after migration, and add a command to delete it. See [Releasing the rewrite](#releasing-the-rewrite).
- **Storing line text is optional:** a setting, on by default.
- **Adding a second folder:** keep an extra copy of the bookmarks, warn that the storage changed, and ask whether to save the earlier bookmarks to the new storage. No separate copy command; export and import cover the rest. See [Adding a folder](#adding-a-folder).
- **Bookmarks only in files inside an open folder.** Elsewhere, show a message suggesting to open the folder.

## Open decisions

The recommendations are Claude's, not the owner's.

1. **[Commands and settings](#commands-and-settings-proposal):** is the proposal right?
2. **Groups linked to branches** (step 6 of the plan, git level 3): still wanted? It was Claude's idea and the owner was never asked directly. *Recommended: leave it out of 2.0.0,* and treat it as a later feature.

Still to be detailed: module structure, test plan.

## Current design

- `src/main.ts` holds nearly everything: state, edit tracking, commands, dialogs, decorations, settings and saving.
- A bookmark is `fsPath`, line, column, optional label, trimmed line text and group. Paths are absolute.
- All data is in `workspaceState`, under the `vscLabeledBookmarks.*` keys, rewritten on every change.
- `onEditorDocumentChanged` compares line counts before and after each edit, then shifts or deletes bookmarks.
- Async start-up on `main` comes from writing SVG icon files. The storage branch added file reading, hence its dummy storage class.
- Each labeled bookmark creates its own decoration type.

### Fixed in 1.1.12
Leftover bookmarks after file or folder deletion; folder rename affecting similarly named folders; navigation order after renames; multi-cursor edits; change events from `git:` documents; undisposed decorations; centering with `TextEditorRevealType.InCenter`.

### Still wrong in 1.1.12
- Bookmarks drift after git operations and other outside changes. See [Git awareness](#git-awareness).
- `Uri.file(fsPath)` is used for navigation, so bookmarks in untitled or virtual files can't be jumped to.
- Only the `git` scheme is ignored. Read-only copies from other extensions may still move bookmarks.
- A labeled bookmark deleted while its icon is still being created leaks one decoration.
- `deactivate()` doesn't wait for the final save, and the event listeners in `extension.ts` are not added to `context.subscriptions`.

## Plan

1. **Safety net and 1.1.12.** Done.
2. **New core.** A bookmark store and edit tracker that don't import `vscode`, plus thin layers for decorations, commands, tree and storage. Load data first, then build objects and register commands, so no dummy classes are needed. Use in-memory icons and one decoration type per group, with labels set per range through `renderOptions`. Migrate the existing data and keep the old keys for rollback. Include the small UI items from the adoption list.
3. **Storage.** Versioned JSON export/import. Include bookmark IDs, folder-relative paths, dormant bookmarks and placement history in the format from the start.
4. **Edit tracking.** Undo, cut/paste and copy/paste.
5. **Outside changes.** Git comparison with placement history, and line hashes as the fallback (levels 1 and 2).
6. **Branch-linked groups.** Git level 3. Not confirmed, see [open decisions](#open-decisions).

The development tools were upgraded before the rewrite (`f92c9a8`), and `npm audit` was clean on 2026-12-29. Held back on purpose:
- TypeScript 5.9: `typescript-eslint` 8.79 doesn't support TypeScript 7.
- `@vscode/test-electron` 3: version 4 needs Node 24.5.
- `@types/node` 12: catches Node APIs that the oldest supported VS Code may lack. This needs `skipLibCheck`. Revisit when the minimum VS Code version changes.
- `overrides` in `package.json`: mocha 12 asks for vulnerable `glob` and `minimatch` versions. Remove once mocha updates.

### Check in a real VS Code window first
- Before step 2: do gutter icons work from `data:` URIs? The API type allows any `Uri`; this is untested.
- Before step 4: does the copy-side paste hook work as described below?
- Before step 5: in what order do file changes and git events arrive on checkout?

### Edit tracking design
- **Undo and cut/paste:** keep recently removed bookmarks with their deleted text and offset. Restore them when that text is inserted again. `event.reason` tells undo and redo apart from other edits.
- **Copy/paste:** register a `DocumentPasteEditProvider` with only `prepareDocumentPaste`, to record the copied ranges and text. Match the recorded text against later insertions. Not implementing the paste side leaves normal pasting alone.
- The hook runs on both copy and cut, but only when `editor.pasteAs.enabled` is on.

## Git awareness

| Level | What it does | Difficulty |
|---|---|---|
| 1. Follow content | Compare old and new lines, move bookmarks to match | Moderate, no git needed |
| 2. Remember positions | Store positions per file version, so A → B → A restores exactly | Moderate, no git needed |
| 3. Link groups to branches | Checkout activates that branch's group | Easy, uses the git extension |
| 4. Separate sets per branch | Fully independent bookmarks | Hard, not recommended |

**Level 1:** store a hash of each line for bookmarked files, not source text. When a file changes from outside, diff the old and new hashes and remap. For when this runs, see [Files that are not open](#files-that-are-not-open).

**Level 2:** now covered by [Placement history](#placement-history). Key saved positions by a fingerprint of the file's content, not by branch name. This avoids depending on when git events arrive.

### Using git diffs (owner's idea)
Compare the file at a commit where the bookmark's line is known with the current file, turn the differences into line edits, and pass them to the same function that handles typed edits. [Placement history](#placement-history) says which commit to compare with.

Tried in a throwaway repository with `git diff -M -U0`: exact hunks in both directions, a file rename was reported, and diffing a commit against the working file included uncommitted edits.

- A diff shows that a line was removed, but not that it will come back. Hence dormant bookmarks.
- Git can't supply the old text for lines never committed, untracked files, or stashed edits, and there may be no repository. Anchor commits can also disappear after a rebase. Those cases need the level 1 line hashes.
- Both sources should produce the same list of line edits, so the bookmark logic exists once. Build the hash source first, as it works everywhere, then add git.

### Placement history
Each bookmark keeps a limited list of placements: file version, path, line (or "absent"), and whether it was *confirmed* (placed or edited by the user) or *derived* (calculated).

To place a bookmark after a checkout, use the first that applies:
1. A placement for exactly this version of the file. No comparison needed.
2. The nearest ancestor commit with a placement: compare it with the new version.
3. No such ancestor: find the common ancestor, derive the placement there, then compare that with the new version.
4. The line is absent from the common ancestor: compare the two branches directly.
5. No usable commit: line hashes.
6. Nothing found: dormant.

Tried in a throwaway repository, bookmark on a line of one branch, switching to a sibling:

| Case | Direct comparison | Through the common ancestor |
|---|---|---|
| Line edited on one branch, its neighbours on the other | One block of 3 lines became 4: ambiguous | Exact |
| Same line added on both branches, absent from the ancestor | Exact | Line lost |

So the ancestor goes first, and the direct comparison is still needed as a fallback.

Refinements (the first is decided, the others are proposals the owner hasn't objected to):
- **Identify versions by git blob id as well as commit.** Many commits share the same version of a file, so 20 entries reach much further. The blob id also stayed the same when a commit was rewritten, as a rebase does.
- **Derive from confirmed placements where possible,** so that small errors don't add up. When the list is full, drop derived entries first.
- **Limit of 20,** as a constant and not a setting.
- **Uncommitted lines:** record a placement only when the file matches a commit. Until then use the current position and line hashes.
- **Deleting a bookmark** deletes it with its whole history, on every branch.

### Git CLI
Extensions may start other programs, so git can be called directly. The git extension's API gives the path of the git it found (`git.path`). Checked with git 2.53 in a throwaway repository:

- `git diff <blob> <blob>` compares two file versions by id, without needing a commit.
- `git diff -M <commit> <commit>` reports renames, if no path is given.
- `git hash-object --path=<file> --stdin` gives the id of any text, unsaved text included, and stores nothing. With `--path` it applies git's line ending rules, so a CRLF checkout gives the committed id. Never use `-w`, which writes to the user's repository.

Rules:
- **Only in trusted workspaces.** A repository's own config can make `git diff` run a program; confirmed with `diff.external`. Also always pass `--no-ext-diff --no-textconv`. Untrusted workspaces use the fallback.
- Pass arguments as a list, never through a shell. Use a timeout, and set `GIT_OPTIONAL_LOCKS=0` so background calls don't get in the way of the user's git commands.
- Read-only commands only.

Our own line comparison is still needed for unsaved text, line hashes, untrusted workspaces and projects without git. Both produce the same list of line edits.

### Files that are not open
Store the content id or hash of each bookmarked file as last seen. Compare it when the file is opened and at start-up for files already open, then place the bookmarks if it differs. Before navigating to a bookmark, open its file and do the same check first. A file watcher for closed files is optional; without one, the tree view can show old line numbers until the file is opened.

### Facts checked in the VS Code source (`main`, version 1.152.0)
- When an open file is reloaded from disk, `ModelService._computeEdits` sends **one** replacement from the first to the last changed line. So open files do get an event on checkout, but a very coarse one. Closed files get none.
- The git extension may wait until its window is focused and idle before refreshing its status (`updateWhenIdleAndWait`), so it can report a checkout after the files have changed.
- The git API has `repository.state.HEAD`, `state.onDidChange`, `onDidCheckout` and `diffBetween(ref1, ref2, path)`.
- `diffBetween(A, B)` runs `git diff A...B` (seen in the bundled git extension of 1.151.1). It compares B with the common ancestor of A and B, **not** with A. With a path it also can't report renames.
- The git extension doesn't run in untrusted workspaces, but this extension does. Git must stay optional.

### Simulation results
Three bookmarks in one open file, using the real 1.1.11 code with a mocked API and a small longest-common-subsequence prototype for level 1:

| Change | Expected lines | 1.1.11 | Level 1 prototype |
|---|---|---|---|
| Edit at top, 3 lines added below all bookmarks | 3, 7, 11 | 5, 9, 13 | 3, 7, 11 |
| Edit at top, 3 lines removed at the bottom | 3, 7, 11 | 4, 8 (one lost) | 3, 7, 11 |
| 2 lines added at top, 2 removed at bottom | 5, 9, 13 | 3, 7, 11 | 5, 9, 13 |

Changes with the same shift everywhere already work by luck, so tests need uneven ones like these. The prototype was throwaway code and is not in the repository.

### Edge cases to cover
- Line or file missing on the other branch: keep as dormant.
- Rebase and bisect: wait until files settle.
- Repeated lines such as `}`: use surrounding lines to choose the match.
- Unsaved files: follow the editor content, not the disk.
- Stash, reset and formatters: no branch change, but content still moves.
- Line endings changed by git: ignore them when hashing.
- Several repositories, detached HEAD, no git extension: only level 3 is affected.

## Multi-folder workspaces

**Today:** paths are absolute and nothing in `src/` looks at workspace folders, apart from shortened paths for display. Bookmarks do work in several folders at once, but break when a folder moves. The storage branch only used folders for exports, replacing them with `@FOLDER1`, `@FOLDER2`.

**Proposal** (the owner has not objected)
- A bookmark stores a folder reference and a path relative to it. For nested folders, use the innermost. Files outside every folder can't be bookmarked.
- Each folder gets a generated id, with its name and location stored beside it. Names alone aren't enough, as two folders can share one.
- Groups span all folders. The tree view and pickers show the folder name when there is more than one folder.
- **Worktrees:** `git rev-parse --git-common-dir` gave the same result in both worktrees, so they can be recognised as one repository. They also share blob ids and commits, so bookmarks imported from the other worktree can go through the normal placement steps.
- **Export:** a list of folders (id, name), and bookmarks that refer to those ids. No absolute paths for files inside folders, so that exports can be shared.
- **Export scope:** all folders or chosen ones.
- **Import:** match folders by name, or directly if there is one on each side. Ask when it's unclear, and allow skipping a folder. Two exported folders may be mapped to the same one.

### What VS Code stores where
Tried in VS Code 1.151.1 on Linux with a throwaway extension that counts in `workspaceState`, each case opened twice:

| Window | Second time |
|---|---|
| Plain folder, no workspace file | Data kept. A plain folder counts as a workspace. |
| Single file, no folder | Data gone. Each window got a new storage id, and `storageUri` is undefined. |
| Empty window | Same as a single file |
| Folder, then a second folder added | Extensions restart as an untitled workspace with **empty** storage. The folder's own storage stays, and is used when the folder is opened alone. |
| Second folder removed again | Still the untitled workspace, with its own storage. Does **not** go back to the first folder's storage. |
| First folder opened alone afterwards | Its original data, without anything added in the untitled workspace |

When the first of two folders was removed, the change event did fire, and extensions were restarted right after. The typings say it doesn't fire, so don't rely on either: compare the folder list at every start as well.

Not tried: a window restored by VS Code after a restart, and saving an untitled workspace to a file.

### Adding a folder
Adding a second folder to a plain folder window moves it to a new workspace with empty storage. This already affects 1.1.x. Extensions are restarted, so **nothing in memory survives**, and the API can't read the earlier storage. Only a copy kept elsewhere can bring the bookmarks along.

**The extra copy**
- Kept in the extension's own global storage folder (`globalStorageUri`), in the normal storage format, one file per folder.
- Only for windows with a plain folder. Workspaces that already have their own storage kept it when a folder was removed. Adding a third folder is expected to work the same, but wasn't tried.
- Updated with every save, as there is no warning before the restart.
- A second place on disk that holds line text. Deleting bookmarks, turning off line text and deleting old data must all update it, and the README must mention it.
- A file operation outside the workspace folders, limited to the extension's own folder and to file names it generates. Its content is checked like an import.

**The warning,** shown at start when the workspace has more than one folder, no data of its own, and a non-empty copy exists for one of its folders:

> Adding a folder made VS Code switch to a new workspace with separate bookmark storage. Copy your N bookmarks from "my-project" into it? The two sets are independent from then on. Opening "my-project" alone always shows the original set.

- **Copy bookmarks:** save them to the new storage, merging with any made since the start.
- **Start empty:** leave the new storage as it is, and don't ask again. To get the bookmarks later, open the folder alone, export, and import here. Say so in a follow-up message.
- **Closed without an answer:** ask again at the next start.
- If several folders have a copy, list them and let the user choose.

**Storage writes are not suspended** while waiting for the answer. The new workspace has its own storage and its own bookmarks, so writing there can't damage the earlier set. Keeping things in memory only would lose new bookmarks at the next restart, which adding or removing a folder can cause. Only the answer decides whether the earlier bookmarks are copied. The copy of the first folder is never written from the new workspace.

To check: saving an untitled workspace to a file may change the storage again.

### Removing a folder
The VS Code typings say that `onDidChangeWorkspaceFolders` reports a removal, but does **not** fire when the first folder is added, removed or changed: extensions are restarted instead. There is no event before a removal, so it can't be blocked.

- Save the list of known folders. Compare it with the current one on the event and at every start.
- When a folder is missing, hide its bookmarks and ask: **Export and delete**, or **Delete**. Export opens a save dialog, and deletes only after the file was written.
- Skip the question if the folder has no bookmarks.
- A renamed or moved folder looks like one removed and one added. If both happen together, also offer **Move to the new folder**.

## Storage format

One versioned object, used for both workspace storage and exports:

```json
{
  "format": "labeled-bookmarks",
  "version": 1,
  "savedAt": "2026-12-29T16:00:00Z",
  "folders": [{ "id": "f1", "name": "my-project", "uri": "file:///..." }],
  "groups": [{ "id": "g1", "name": "default", "color": "...", "shape": "bookmark", "iconText": "" }],
  "bookmarks": [{
    "id": "b1",
    "group": "g1",
    "folder": "f1",
    "path": "src/main.ts",
    "line": 41,
    "column": 4,
    "label": "save",
    "lineText": "public saveState() {",
    "state": "active",
    "placements": [
      { "blob": "4f1acfe...", "commit": "f92c9a8...", "path": "src/main.ts", "line": 41, "confirmed": true },
      { "blob": "823ee91...", "commit": "c1b2cca...", "path": "src/main.ts", "line": null, "confirmed": false }
    ]
  }],
  "files": [{ "folder": "f1", "path": "src/main.ts", "contentId": "...", "lineHashes": ["..."] }]
}
```

- Lines and columns count from 0, as in the VS Code API. `line: null` in a placement means absent in that version.
- `state` is `active` or `dormant`. A dormant bookmark keeps its last known line.
- `placements` holds at most 20 entries, newest first.
- `files` holds the last seen version of each bookmarked file. Check the size of `lineHashes` for very long files.
- Real ids are random, so that imports don't collide. A group is recognised by name when importing.
- **View settings** (active group, hidden groups) are stored separately and not exported.
- **Exports** leave out folder `uri` and `files`. They still contain file names, labels and single lines of source text, which matters when sharing one.
- **Import** checks the format and version, rejects invalid files with a message and changes nothing until the last step. It then places each bookmark with the normal placement steps, and uses `lineText` if no placement is usable.
- **A newer version than supported** is never overwritten: show a message instead.

### Migrating from 1.1.x
- Runs once, when the new storage key is missing and the old `vscLabeledBookmarks.*` keys exist. Old keys are left alone, for rollback.
- Absolute paths become folder plus relative path. Bookmarks outside every open folder are not migrated: tell the user how many, and leave them in the old data.
- Old line numbers may already be wrong. When the file is first opened, trust the line only if its text matches the saved `lineText`; otherwise look for the nearest line with that text, and keep the old line if there is none. Record placements only from then on.
- Group icon letters on vector shapes are ignored.

## Commands and settings (proposal)

Not yet seen by the owner.

**Keep,** with the same command ids and shortcuts, so that users' own key bindings go on working: toggle bookmark, toggle labeled bookmark, navigate to bookmark (active group and any group), next and previous bookmark, expand selection to next and previous, delete bookmark, select / add / delete group, set group icon shape and color, move bookmarks, hide all, hide inactive groups, show tree view, refresh tree view, and the tree item actions.

**Change**
- Next, previous and the pickers skip dormant bookmarks.
- Toggling a labeled bookmark no longer treats one-character labels differently.
- Commands that need internal arguments (`jumpToBookmark` and the tree item actions) are hidden from the Command Palette.

**Add,** without default shortcuts
- Export bookmarks
- Import bookmarks
- Clear dormant bookmarks, after asking
- Import bookmarks from the old version (1.x data)
- Delete the old version's data, after asking

**Drop**
- Clear failed jump flags (`ctrl+alt+b f`): a bookmark that can't be placed becomes dormant instead. Don't reuse the shortcut for a command that deletes something.

**Settings to keep:** `colors`, `unicodeMarkers`, `defaultShape`, `overviewRulerLane`, `lineEndLabelType`.

**Settings to add**
- `labeledBookmarks.storeLineText` (default `true`): save the text of bookmarked lines. List it under `restrictedConfigurations`, so that an untrusted workspace can't turn it back on.
- `labeledBookmarks.useGit` (default `true`): allow running git in trusted workspaces. Restricted in the same way.

**Tree view:** the three existing sections (Active Group, Inactive Groups, By File), plus a collapsed Dormant section, with a dimmed icon and the word "dormant".

## Releasing the rewrite

- **Where the data is:** VS Code keeps workspace storage in `state.vscdb`, an SQLite file in `workspaceStorage/<id>/` in its user data folder. All of an extension's data is under one key, its extension id. Seen on the owner's machine: `koalamer.labeled-bookmarks`.
- **A new extension can't read that key** through the VS Code API. Reading the database file directly would be fragile, and would break the rule about staying inside the workspace. It would only work if the old extension helped, through an API (`getExtension(...).exports`) or an export command, so users would need both installed.
- **A new major version keeps the id,** so it can read the old data directly. Name and publisher must not change.
- **Older VS Code:** the marketplace should keep offering 1.x to versions below 1.97. From memory, to be checked.
- **Trying it out:** publish a pre-release version first.
- **Downgrading is possible,** with "Install Specific Version" in the Extensions view or a VSIX file. So old keys must survive. A downgraded version sees the bookmarks as they were at migration, without later changes.
- **Upgrading again** doesn't repeat the migration. Offer a command to import the old version's bookmarks.
- **Deleting old data:** only through a command. It holds text of bookmarked lines, so users need a way to remove it.

## Security and privacy

The stored data can be edited by any program running as the user, and an import file can come from anyone. Treat both as untrusted and check them with the same code. A program that can edit the storage can usually read the user's files already, so imports are the bigger risk.

**Trust:** the extension declares full support for untrusted workspaces (`untrustedWorkspaces.supported: true`), so VS Code does **not** require trust before running it. Change this to `limited`: bookmarks work, git is off until the workspace is trusted.

**Staying inside the workspace**
- One function turns folder plus relative path into a location, and everything uses it. It rejects absolute paths, `..`, drive letters, backslash tricks and network paths, then checks that the result is inside the folder.
- Before reading a file, resolve symbolic links and check again. A link inside the folder can point outside.
- Network paths matter on Windows: opening `\\server\share` can send the user's login hash to that server.
- Don't check whether rejected files exist, and don't say so in messages. The import preview must not reveal what is on the disk.
- Exceptions: the file the user picks in the export or import dialog, the extension's own [extra copy](#adding-a-folder), and git reading its own repository data.

**Calling git** (also see [Git CLI](#git-cli))
- Blob and commit ids must match `^([0-9a-f]{40}|[0-9a-f]{64})$` before use. Confirmed: a value such as `--output=<file>` in that position makes `git diff` write to any file.
- Put paths after `--`.
- A blob id can name any content in the repository, including deleted secrets. Use fetched text only for comparing. Never show, save or export it.

**Other ways to leak or do harm**
- **Exports** contain file names, labels and text of bookmarked lines. Show a note before saving, and offer to leave out the line text.
- **Line text** may contain secrets. Cut it to a fixed length, such as 200 characters. A setting turns storing it off; lists then show only labels and line numbers, and tracking relies on hashes and git. Turning it off also removes text already stored, after asking.
- **Line hashes** can reveal short or guessable lines. Use a random key per workspace, and never export hashes.
- **Deleted bookmarks** must take their line text and history with them.
- **Hover texts and labels:** plain text only, no trusted Markdown. Otherwise an imported label could contain links that run commands, or load remote images.
- **Icons:** the colour and icon character are put into SVG. Keep the present checks on both, and apply them to imports as well.
- **Logs:** no line text, labels or full paths.
- **Network:** no requests and no telemetry.
- **Size limits** on imports (file size, number of bookmarks, text length), so that a bad file can't freeze the editor.
- **Dependencies:** keep the published extension free of them.

**README note:** the present one still applies. Line text is saved to disk, unencrypted. Extend it with: exports contain it too, old data stays after migration until deleted, git is only used in trusted workspaces, and nothing is sent over the network.

## What to take from `selectable-storage`

**Carry over as is (confirmed by the owner):** the bookmark icon with tighter corners. Keep these in sync:
- both bookmark templates in `src/decoration_factory.ts` (`svgBookmark`, `svgBookmarkWithText`)
- `resources/gutter_icon_bm.svg` and `resources/gutter_icon_bmt.svg`
- `resources/vsc-labeled-bookmarks-logo.png`

Once letters on vector icons are gone, the `WithText` template and `gutter_icon_bmt.svg` are no longer needed.

**Adopt in step 2 (confirmed):**
- folder name beside the file name in the tree view
- "vector" and "unicode" separators in the shape picker
- SVG generation separated from file writing
- all repeated whitespace collapsed in suggested labels

**Adopt in step 3 (confirmed):**
- view settings stored separately from bookmarks
- delayed, grouped saving, with one fixed delay instead of three settings
- format version, timestamp and workspace folders in the JSON
- folder placeholders in exports, now ids and names instead of `@FOLDER1` (see [Multi-folder workspaces](#multi-folder-workspaces))
- export and import actions, using VS Code's own pickers
- import steps: choose groups, map folders, preview which files exist
- import conflict options: skip, merge (default), replace, rename

**Leave behind:** the dummy storage, the centering workaround and its settings, the webview, the dev test command, and the empty "Arrange" and "Export as Document" pages.

**Bugs there, not to be copied:**
- Import replaces existing bookmarks instead of adding to them.
- File storage corrupts non-Latin text, because it writes character codes as single bytes.
- `readStorage()` accepts invalid files: `Promise.reject()` is called without `return` or `throw`.
- `"/@/g"` is a string, not a pattern, so `@` is never escaped in suggested labels.
- Single-letter uniqueness is per group when adding, but per file when renaming.

## Working on it

- Node 22 is installed through nvm and pinned in `.nvmrc`. If a shell can't find `node`, run `. ~/.nvm/nvm.sh` first. Node 22 support ends in April 2027.
- `npm ci` installs the dependencies.
- `npm run test:unit`: fast tests with a mocked API (`src/test/unit/`). 18 passing.
- `npm test`: opens a real VS Code window with a separate profile; downloads VS Code the first time. 2 passing.
- `npm run lint`: clean.
- Not tested: Windows, and git checkouts in a real window.
