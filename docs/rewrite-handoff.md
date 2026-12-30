# Rewrite handoff

State as of 2026-12-30. This is for whoever continues the work in a new session, with no access to the earlier conversation.

**Where to find what**
- This document: state, decisions in detail, plan and technical findings.
- [GLOSSARY.md](../GLOSSARY.md): the names to use in code, documents and the user interface.
- [docs/adr/](adr/): decisions that are hard to reverse, with their reasons. Add new ones there.

**Goal:** understand the extension, then rewrite it in steps with better structure, JSON export/import, smarter bookmark tracking and git awareness.

**Next action:** the owner confirmed the plan on 2026-12-30. Steps 2 to 6 of the [plan](#plan) are done, on the branch `rewrite/2.0.0`, and step 7 is prepared. What is left is for the owner: see [Publishing](#publishing).

## Where things stand

| Branch | Commit | State |
|---|---|---|
| `main` | `c11e393` | Released 1.1.11 |
| `release/1.1.12` | `f92c9a8` | Bug fixes and tests (`c1b2cca`), Node pin (`9644b48`), tooling upgrade (`f92c9a8`), committed locally. **Not pushed, merged or published, and it stays that way.** |
| `rewrite/2.0.0` | | The rewrite, made from `release/1.1.12`. Local only. |
| `origin/selectable-storage` | `a90865e` | Unreleased 2021-2022 experiment (calls itself 1.1.13). Source of ideas, not to be merged. |

This document is committed on `release/1.1.12`, after the commits listed above. It is not part of the extension package.

**1.1.12 stays unreleased,** and 1.x gets no more bug fixes (owner, 2026-12-30). 2.0.0 replaces the code it fixes.

## Decisions

### Recorded as ADRs
The reasons are in the ADRs. Later sections of this document hold the details.

| ADR | Decision | Details |
|---|---|---|
| [0001](adr/0001-release-the-rewrite-as-2.0.0-of-the-same-extension.md) | Release as 2.0.0 of the same extension, migrate and keep the 1.x data | [Releasing the rewrite](#releasing-the-rewrite) |
| [0002](adr/0002-bookmarks-belong-to-the-workspace.md) | Bookmarks belong to the workspace, no file storage | [Multi-folder workspaces](#multi-folder-workspaces) |
| [0003](adr/0003-carry-over-copy-in-global-storage.md) | Carry-over copy in global storage | [Adding a folder](#adding-a-folder) |
| [0004](adr/0004-translate-every-change-into-line-edits.md) | Every change becomes line edits | [Git awareness](#git-awareness) |
| [0005](adr/0005-placement-history-by-file-version.md) | Placement history by file version, common ancestor first | [Placement history](#placement-history) |
| [0006](adr/0006-keep-dormant-bookmarks.md) | Dormant bookmarks | [Placement history](#placement-history) |
| [0007](adr/0007-no-file-access-outside-the-workspace.md) | No file access outside the workspace folders | [Security and privacy](#security-and-privacy) |
| [0008](adr/0008-call-git-directly.md) | Call git directly | [Git CLI](#git-cli) |
| [0009](adr/0009-outermost-folder-owns-the-bookmark.md) | The outermost open folder owns a bookmark | [Bookmark list and workspace folders](#bookmark-list-and-workspace-folders) |
| [0010](adr/0010-save-to-files-in-the-extensions-private-folder.md) | Save to files in the extension's private folder | [Data format and storage](#data-format-and-storage) |

### Other decisions
- **Minimum VS Code version:** raise to 1.97. First decided for `DocumentPasteEditProvider`, which is no longer needed. Kept on 2026-12-30, because all checks in real windows were made there. Users of older versions stay on 1.1.x.
- **Single-letter labels:** remove the special handling (uniqueness, relocation), so that all labels are generic. The owner never used it. Existing ones become ordinary labels. Needs a changelog entry.
- **Letters on icons:** remove them from vector shapes. Unicode markers stay as they are; circled letters can replace the old look. The command to set a group's icon character is dropped from the adoption list.
- **Dormant bookmarks** are shown in a collapsed section of the tree view, and visually marked if possible. Navigation skips them.
- **Adoption list:** confirmed. Later ideas are treated as new features.
- **Multi-folder workspaces must be supported,** including two git worktrees of one repository on different branches. The original design didn't handle this.
- **No separate copy command** for worktrees or added folders: exports include the placement history, so export and import do it as well.
- **Missing folder prompt closed without an answer:** keep its bookmarks out of sight and ask again at the next start.
- **[Storage format](#storage-format):** accepted, then changed on 2026-12-30, see [Data format and storage](#data-format-and-storage).
- **Storing line text is optional:** a setting, on by default.
- **Bookmarking a file outside every folder:** show a message suggesting to open the folder.
- **Navigation within the current file:** two new scopes, the active group in the current file, and all groups in the current file. Separate commands and shortcuts for each, not a switchable mode. See [Navigation scopes](#navigation-scopes).
- **[Component list](#components)** and **[glossary](../GLOSSARY.md):** accepted.
- **Hiding is only visual** (2026-12-30): "hide all" and "hide inactive groups" affect icons, never navigation or other operations. "Hide all" exists because a bookmark icon on a line kept VS Code from placing a breakpoint there by mouse click. It also reduces clutter in the editor.
- **Shortcut prefix** (2026-12-30): change it from `ctrl+alt+b` to a fixed `shift+alt+b`. No setting for now, because this is simpler and has no clash. Needs a changelog entry.
- **Groups are never restricted or linked to branches** (owner, 2026-12-30). The placement history alone takes care of branches. Rejected, not postponed.
- **Shortcuts:** the new navigation shortcuts are accepted. `ctrl+alt+m`, `ctrl+alt+l`, `ctrl+alt+j` and `ctrl+alt+n` stay, despite their clashes. See [Keyboard shortcuts](#keyboard-shortcuts).

## Open decisions

None for the rewrite.

## Planning interview

Finished on 2026-12-30. The owner was interviewed about one component at a time, with the `grill-with-docs` skill (`/mattpocock-skills:grill-with-docs <component>`, which only the owner can start). Q1 to Q91 are answered.

**How it works**
- Questions come in rounds and are numbered through the whole interview. Each has a recommended answer that a "yes" accepts.
- Look facts up in the code, or test them in a real window, before asking.
- After each round, record the answers here, in the [glossary](../GLOSSARY.md) and in [ADRs](adr/). When a component is done, summarise it and get the owner's confirmation.
- Commit only when the owner agrees. So far this was after each component, on `release/1.1.12`.
- The owner doesn't want bookmarks or their data to be lost silently, prefers simple solutions, and accepts best effort for files outside git.

**Progress**

| Component | State |
|---|---|
| Bookmark list, workspace folders | Done |
| Data format, storage | Done |
| Change tracker, git access | Done |
| Navigation | Done |
| Import/export | Done |
| Icons | Done |
| User interface | Done |
| Tests, release | Done, see [Test plan](#test-plan) and [Releasing the rewrite](#releasing-the-rewrite) |
| Several cursors | Done, see [Toggling with several cursors](#toggling-with-several-cursors) |

### Testing facts in a real window
The checks so far used a throwaway extension outside the repository, started with `--extensionDevelopmentPath`, a temporary `--user-data-dir` and `--extensions-dir`, and `--disable-workspace-trust`. Clear the `VSCODE_*` and `ELECTRON_RUN_AS_NODE` environment variables first. Results were read from a file the extension wrote. Screenshots and key presses went through `--remote-debugging-port`. VS Code 1.151.1 is in `.vscode-test/`. Other versions can be downloaded with `downloadAndUnzipVSCode` from `@vscode/test-electron`. A window opens for a few seconds.

## Design of 1.1.x

Removed in step 4. The code is on `release/1.1.12`.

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
- Several cursors: `editorActionToggleBookmark` toggles once per cursor, so an even number of cursors on one line changes nothing. A labeled bookmark is only added at the main cursor.
- Only the `git` scheme is ignored. Read-only copies from other extensions may still move bookmarks.
- A labeled bookmark deleted while its icon is still being created leaks one decoration.
- The save in `deactivate()` has no effect, see [Saving at shutdown](#saving-at-shutdown). Also, the event listeners in `extension.ts` are not added to `context.subscriptions`.

## Components

Accepted by the owner on 2026-12-30. Listed in the suggested planning order; each one depends mostly on those above it.

| # | Component | Responsible for | Uses `vscode` |
|---|---|---|---|
| 1 | Bookmark list | Bookmarks, groups, known folders, placement history as data. Answers queries, is the only place that changes them, and reports each change with one event. | No |
| 2 | Workspace folders | Folder ids, turning folder plus relative path into a location and back, the "inside the workspace" check, noticing added and removed folders | Thin layer |
| 3 | Data format | The versioned JSON, and checking untrusted data. Shared by storage and import/export. | No |
| 4 | Storage | Loading, delayed saving, the carry-over copy, migration from 1.1.x, view settings | Yes |
| 5 | Change tracker | Turning every kind of change into line edits and applying them: typing, undo, cut/paste, file rename and delete, outside changes. Placement and dormant rules. | Core: no. Event sources: yes |
| 6 | Git access | Running git safely and read-only: blob ids, diffs, common ancestor | Only to find git and check trust |
| 7 | Navigation | Order of bookmarks, scopes, next and previous, expanding the selection, jumping | Core: no. Jumping: yes |
| 8 | Import/export | Choosing what to export, mapping folders, conflict options, preview, merging | Core: no. Dialogs: yes |
| 9 | Icons | Shape, colour and character to an SVG `data:` URI | No |
| 10 | User interface | Editor decorations, tree view, status bar, commands, pickers and prompts, settings | Yes |

Start-up code in `extension.ts` only creates these and connects them.

- **Placement history is split:** the list stores it, the tracker decides what to record and which entry to use.
- **The event replaces manual calls.** Today `Main` itself has to call saving, decorations, tree view and status bar after a change.
- **Groups no longer own decorations,** as `src/group.ts` does today. Decorations are made in the user interface from the group's shape and colour.
- **The tracker needs git, but not the other way round,** so the tracker can be tested without a repository.

## Bookmark list and workspace folders

Worked out with the owner on 2026-12-30. Final: the owner confirmed the summary.

**Decided**
- **Bookmarks sharing a line** are never dropped or merged silently, whether they meet through tracking, an import or anything else. The gutter shows a stacked icon for such a line, so the bookmark list must be able to tell which bookmarks share one. Removing with a toggle shortcut on such a line opens a popup to choose which to remove, usable by keyboard alone. Deleting from the tree view is unambiguous and needs no popup.
- **Toggling looks only at the active group:** with none of its bookmarks on the line, add one; with one, remove it; with several, open the popup. Different groups may always share a line, as they can stand for different reasons and have different labels.
- **Moving bookmarks** into a group that already has one on that line is allowed, and gives a stacked icon.
- **Importing** skips a bookmark only if the same group already has one on the same line with the same label. Bookmarks that meet through tracking are never merged, because they can separate again.
- **Removal popup:** a list with checkboxes showing the active group's bookmarks on the line, with nothing ticked at first.
- **Stacked icon:** always two shapes, also for three or more bookmarks. The front one is the active group's if it has a bookmark there, and the back one is the next bookmark's. Only bookmarks with visible icons count.
- **Next and previous** stop once per line, however many bookmarks it has. Lists show every bookmark.
- **Nested folders:** see [ADR 0009](adr/0009-outermost-folder-owns-the-bookmark.md).
- **Order:** folders as in the Explorer, then relative path, line and column.
- **Missing folder added again** at the same location: its bookmarks return without a prompt. Folders are recognised by location, not name.
- **File moved between open folders:** its bookmarks follow. Moved out of all of them, or deleted: they become dormant, see [Change tracker](#change-tracker).
- **What can be bookmarked:** any text file inside an open folder, including remote and virtual folders. Notebook cells, unsaved new files and the old side of a diff are refused with a short message.
- **Dormant bookmarks** don't count in the status bar, are deleted with their group, and can be deleted or relabeled from the tree view.
- **No undo** for bookmark operations in 2.0.0. Ask before deleting a group that has bookmarks, with their number, dormant ones included. Deleting one bookmark stays immediate.
- **Bookmarks of a missing folder** don't appear in the tree view, navigation, pickers or counts until the prompt is answered. Deleting their group deletes them too, so the confirmation gives their number separately.
- **Folder names:** use VS Code's name. If two are equal, add the parent folder, as in `src (client)`. With a single folder, show none.
- **Column:** set when the bookmark is added and never updated by edits, as in 1.1.x. *Possible later feature:* adjust it while typing.
- **Unchanged from 1.1.x:** group names have at most 40 characters, and the label dialog accepts `label@@group`.
- **Groups, as today:** names are unique and case-sensitive, there is always at least one group, empty groups are kept, and deleting the active group activates the first remaining one.

**Structure** (accepted)
- Only the bookmark list changes bookmarks and groups. Other components get read-only data and ask the list for changes.
- One change event per user action, however many bookmarks it affects.
- Bookmarks, groups and folders are referred to by id.
- The list has no `vscode` import, so it can be tested without a window.
- The workspace folders component alone knows real locations. It tells the list when folders appear, disappear, or need their paths rewritten.

**Checked in real windows** (Linux, 1.97.0 and 1.151.1)
- **Nested folders:** a file opened through the outer or the inner folder is the same document with the same URI, so nothing tells which tree was used. `getWorkspaceFolder` returns the inner folder.
- **Notebook cells:** each cell has its own URI, but its id follows the order of the cells when the notebook is opened. After inserting a cell and reopening, the old ids pointed to other cells. The column doesn't help either, as it only counts within a line of the cell.
- **Two decoration types on one line:** only one gutter icon is shown, but both labels. So in 1.1.x, bookmarks of two groups on one line look like one.
- **Stacked icon:** a second shape with a slight offset and a gap between the two is readable, also with two colours.

## Data format and storage

Worked out with the owner on 2026-12-30. All questions are answered.

**Decided**
- **Where:** JSON files in the extension's private workspace folder (`storageUri`), see [ADR 0010](adr/0010-save-to-files-in-the-extensions-private-folder.md).
- **Two files:** bookmarks and groups in one, tracking data in the other. An export is still a single file.
- **Compact placements:** list each file's versions (blob and commit) once, and let placements refer to them. Estimated for 200 bookmarks, five per file: about 170 KB instead of 762 KB.
- **When to save:** the user's own actions at once. Changes from typing and tracking are grouped and saved within one second. Anything pending is written in `deactivate()`.
- **Damaged data:** keep a spare copy and load it if the file can't be read, with a message. The spare is written right after the file itself is safely on the disk, so it is equally new (Claude, 2026-12-30): an older version would keep the text of deleted bookmarks. Set the damaged file aside. Skip single invalid entries and say how many. (An invalid import is still rejected as a whole.)
- **Data from a newer version:** never overwrite it. Show a message asking to update, and make bookmarks unavailable until then.
- **After migration:** one message per workspace that had bookmarks, with the number taken over, the number left out, and the new shortcut prefix. Bookmarks whose file no longer exists become dormant.
- **No line hashes** (owner, 2026-12-30): git supplies the old text, and without git a best-effort search for the line text is enough. See [ADR 0004](adr/0004-translate-every-change-into-line-edits.md).
- **Outside changes** are followed by the steps in [ADR 0004](adr/0004-translate-every-change-into-line-edits.md), without keeping old text in memory. If the line isn't found, the bookmark stays at the expected line as an *uncertain bookmark* (owner's idea).
- **Bookmarks on uncommitted lines** also save the last committed line above and the distance from it, updated when the bookmark is added and when the file is saved.
- **Remote windows:** a copy of the bookmark file, without tracking data, is also kept in `workspaceState`, and used only if the files are missing. Otherwise a rebuilt dev container would lose the bookmarks. Like the carry-over copy, it holds line text, so deleting bookmarks and turning off line text must update it too. That the private folder is on the remote machine was read in the 1.151.1 source, not tested.
- **View settings** (active group, the two hide switches) stay in `workspaceState`, saved at once.
- **[Storage format](#storage-format):** version 1 accepted.
- **Carry-over copies** are deleted when their folder or untitled workspace hasn't been opened for 90 days.

## Change tracker

Worked out with the owner on 2026-12-30. Final: the owner confirmed the summary. For outside changes, see [ADR 0004](adr/0004-translate-every-change-into-line-edits.md) and [ADR 0006](adr/0006-keep-dormant-bookmarks.md).

**Decided** (2026-12-30)
- **Uncertain bookmarks** work like any other, including next and previous. The tree view adds the word "uncertain", and the icon gets a disc with a question mark, see [Icons](#icons).
- **Becoming certain again:** by "Confirm position" in the tree view, when tracking later finds the line exactly, or when the bookmark is removed and added again. Jumping to it isn't enough.
- **Repeated line text:** if the text search finds several matches, take the nearest and mark the bookmark as uncertain. If the replaced block is known, only matches inside it count.
- **Copy and paste** never creates bookmarks. Of a cut line pasted twice, only the first paste gets the bookmark. So no clipboard hook is needed.
- **Joining two bookmarked lines** keeps both bookmarks, with a stacked icon. Typing deletes a bookmark only when the whole text of its line is deleted.
- **Deleting a file in VS Code,** or moving it out of all open folders, makes its bookmarks dormant.
- **Block replaced inside the editor** (formatter, refactoring, AI assistant, paste over a selection): search for the line text inside the new block. If not found, keep the bookmark at the expected line within the block, as uncertain. An edit within a single line only updates the line text, and the bookmark stays certain. A block replaced by nothing deletes its bookmarks, apart from undo and cut/paste.
- **Undo and redo** of text edits put bookmarks back exactly as they were, including deleted, joined and uncertain ones, for as long as the window is open. After a restart, undo is like any other edit.
- **Cut and paste:** the first insertion that matches a deleted block brings its bookmarks back, also in another file of the workspace, until the window closes. Indentation is ignored, and the latest matching block is used. VS Code doesn't tell cutting from deleting, so a deleted bookmark may occasionally reappear when an older copy of its line is pasted. Accepted.
- **Files that are not open** are checked at start-up, when opened, before jumping to a bookmark in them, and with the refresh command. No file watcher. If next or previous reaches a bookmark that turns out to be dormant, it goes on to the following one.
- **Files renamed outside VS Code:** follow renames that git reports between commits. Otherwise the bookmarks become dormant, and return if the file reappears at its old path or git later reports the rename.
- **Lines removed by an outside change without git:** dormant if VS Code reports that the block was replaced by nothing. They return by the cut and paste rules, or if git later finds the line.
- **File versions to remember:** committed ones, plus only the latest saved uncommitted one, replaced at each save. If that content is committed later, its entry becomes a committed one.
- **Without the git extension,** git isn't used, and we don't look for the program elsewhere.
- **"Move bookmark to cursor"** in the tree view moves any bookmark, dormant and uncertain ones included, to the cursor's line, keeping its label and group. The new position counts as confirmed. One bookmark at a time, no bulk version in 2.0.0. *Possible later feature* (owner's idea): the same as an editor action, choosing the bookmark from a popup list, perhaps with uncertain and dormant ones at the top.
- **Blank lines:** a deleted block in which all bookmarked lines are blank gets its bookmarks back only through undo. Otherwise pressing Enter could match it.
- **Git timing:** start git 0.5 s after the last outside change, and give up after 5 s, using the text search until the next check. Constants, not settings. Bookmarks in open files shift at once by what VS Code reports, and git then corrects them. Anything typed in between is kept and applied on top.

## Toggling with several cursors

Decided with the owner on 2026-12-30. Several cursors are reduced to a set of lines before anything else happens.

- **Each line counts once,** however many cursors are on it. A selection over several lines counts as its first line.
- **All lines are treated together,** for the active group. If any of them has no bookmark, add one to each of those and leave the others alone. Only if every line has one, remove them all. If some line has several, the removal popup appears once, listing the bookmarks of all the lines.
- **Labeled bookmarks** follow the same rule. The label is asked for once, and every new bookmark gets it. The suggestion is the text selected at the main cursor. With `label@@group`, the lines are checked against that group. **Once a label was typed, nothing is ever removed** (owner, 2026-12-30): if every line already has a bookmark of the group, the new ones are added beside them, except on lines where the group already has the same label.
- **All other commands** use only the main cursor. Expanding the selection leaves just that one selection.

## Import and export

Worked out with the owner on 2026-12-30. Final: the owner confirmed the summary. For the file, see [Storage format](#storage-format).

**Export**
- **Steps,** in VS Code's own popups: groups, then folders (each all ticked at first, and skipped if there is only one), then with or without line text, then the save dialog. The line text step notes that exports contain file names, labels and single lines of source code.
- **Contents:** uncertain and dormant bookmarks and the placement history are always included, without asking.
- **Save dialog:** starts in the last folder used for an export, at first in the home folder, so that exports aren't committed by accident. Suggested name: `my-project-bookmarks-2026-12-30.json`.

**Import**
- **Steps:** choose the file, then the groups if there are several, then the folder mapping and existing groups if needed, then the preview.
- **Folder mapping:** suggest the mapping under which most of the bookmarked files exist, checking only inside the open folders. No question if the names match and the files are there. Otherwise a popup shows the suggestion first, then the other open folders, "Choose a subfolder…" and "Skip this folder".
- **Groups that already exist** (same name): one choice for all of them.
  - *Merge* (default): add to the existing group, which keeps its own icon.
  - *Skip:* leave these groups out.
  - *Replace:* delete the existing group's bookmarks and take over the imported icon, after confirming with their number.
  - *Rename:* import as a new group, such as "default (2)". The preview shows the new names (owner, 2026-12-30).
- **Missing file:** import the bookmark as dormant. If only a subfolder of the exported folder is open, bookmarks outside it are left out, and the preview gives their number.
- **Preview:** one summary with the numbers of added, already present, dormant and left out bookmarks, with Import and Cancel. Nothing changes before Import is pressed.
- **Unchanged by an import:** the active group and the hide switches.
- **Limits:** more than 10 MB or 10,000 bookmarks is rejected with a message.

## Navigation scopes

Today next and previous go through the active group in all files, and wrap around at the end. Expanding the selection already stays in the current file.

| Scope | Files | Groups | Status |
|---|---|---|---|
| Active group | All | Active | Exists |
| Active group in file | Current | Active | Decided |
| All groups in file | Current | All | Decided |

Each scope has its own next and previous commands and shortcuts, and the existing commands don't change. The two hide switches have no effect on any scope.

**Decided** (2026-12-30)
- **Wrapping:** the in-file scopes wrap around within the file. No message when wrapping.
- **Nothing to go to:** a short status bar message that disappears after a few seconds, such as `No bookmarks of group "default" in this file`. It says so if only dormant bookmarks are left. No popup.
- **No open editor,** or a file outside every folder: in the scope covering all files, next goes to the first bookmark and previous to the last. The in-file scopes need an editor.
- **Tabs:** next and previous open files in VS Code's preview tab. Files already open stay as they are. Choosing from the popup list opens a permanent tab. Needs a changelog entry.
- **Expanding the selection** stays as it is: active group, current file, no wrapping, no version for all groups.
- **Popup lists** keep previewing while moving through the list, and Escape returns to where the user was. The folder name is shown when several folders are open. Previewing never changes a bookmark: if the file is missing, it becomes dormant only when chosen, or at another regular check.
- **Uncertain bookmarks in the popup** are shown by a distinctive icon instead of the word "uncertain" (owner's idea, 2026-12-30).
- **Details:** a saved column past the end of the line means the end of the line. With several cursors, the main one counts. The target line is centred. Remote and virtual files can be jumped to.

## Icons

Worked out with the owner on 2026-12-30. Final: the owner confirmed the summary.

- **One set of shapes** for all icons, drawn in memory as SVG. The only icon files shipped are the Activity Bar SVG, the status bar font and the extension's logo.
- **Disc on uncertain icons:** always `#0078D4`, with a white "?" and a thin white ring, whatever the theme.
- **Icon font:** made by a small script from the same shapes. Script and font are both in the repository, and the font tool is a development dependency only.
- **Dormant icon:** the group's icon, strongly faded, without a disc. Only in the tree view.
- **Stacked icon:** only in the editor. In lists, each bookmark has its own icon.
- **Shapes:** the bookmark gets the tighter corners everywhere, the other four stay as they are.
- **Overview ruler:** keeps the group's color.
- **Inactive group at the back of a stacked icon:** less faded than elsewhere, as it was easily missed (Claude, 2026-12-30).

### Own icons outside the editor

Wanted by the owner: the extension's own bookmark icon in the Activity Bar instead of VS Code's, bookmark icons in the navigation popup, and the active group's icon in the status bar.

Checked on 2026-12-30 with screenshots on Linux, in 1.97.0 and 1.151.1, same results in both:

| Place | What works | Limits |
|---|---|---|
| Activity Bar | An SVG file from the extension | Shown in the theme's color, not its own. Fixed in `package.json`, so it can't follow the active group. |
| Popup lists | `QuickPickItem.iconPath` with an SVG `data:` URI, in any color, emoji included | Shown at about 16 pixels: a small "?" in the corner was unreadable |
| Status bar | Icons from an icon font in the extension (`contributes.icons`), used as `$(name)`. Unicode markers work as plain text, and are shown that way. | No SVG. One color per status bar item, for icon and text together. |

**Decided** (2026-12-30)
- **Activity Bar icon:** an outline of the bookmark shape with the tighter corners and a letter B inside, with the line width of VS Code's own icons. It should stand apart by its shape, not by color or filling. It is in [resources/activity_bar.svg](../resources/activity_bar.svg), which the owner may still edit by hand. No such SVG exists in the storage branch or the history. The built-in bookmark icon's lines measure 1.5 pixels at the 24 pixels used there, in both versions.
- **Uncertain icon:** the group's icon with a "?" on a disc in the bottom right corner, for every shape, emoji included. The owner wanted the disc in VS Code's accent color, which can't be read (see below), so its color is fixed.
- **Stacked icon:** gets the disc if any bookmark on the line with a visible icon is uncertain.
- **Status bar:** one item with the group's icon and text, both in the normal text color. It opens the group selection. First built as two items, to show the icon in the group's color, but the gap between them looked strange (owner, 2026-12-30).
- **Popup lists:** every popup that lists bookmarks or groups shows the group's icon.

**Accent color:** an extension can't read a theme's colors. The API gives only the kind of theme (light, dark, high contrast), and `ThemeColor` can't be used inside an SVG. The number badges use `activityBarBadge.background`: `#0078D4` in Dark Modern, `#005FB8` in Light Modern, `#307E9F` in 2026 Dark and `#0069CC` in 2026 Light, with a white number in all four. A disc in `#0078D4` with a white "?" and a thin white ring was readable in the popup in both versions, also on a group icon of the same blue.

The status bar needs a font file with the five vector shapes, made at development time. Icon and text can have different colors only as two separate items beside each other, which leaves a gap between them.

## Keyboard shortcuts

### Clashes with VS Code
Checked on 2026-12-30 against the default lists for 1.151 in the `microsoft/vscode-docs` repository (`build/keybindings/`), for Linux, Windows and macOS. Other extensions and desktop shortcuts are not covered.

| Ours | VS Code default | Where |
|---|---|---|
| `ctrl+alt+b` (old prefix of 12 shortcuts) | Toggle Secondary Side Bar | Linux, Windows |
| `ctrl+alt+m` toggle bookmark | `sessions.compareModels` | Linux, Windows |
| `ctrl+alt+l` toggle labeled bookmark | `workbench.action.agentSessions.toggleDetails` | Linux, Windows |
| `ctrl+alt+j` previous bookmark | Notebook: join with next cell | macOS |
| `ctrl+alt+n` navigate to bookmark | `list.focusAnyDown`, when a list has focus | macOS |

- No clash: `ctrl+alt+k`, `shift+alt+j`, `shift+alt+k`. The Claude Code extension also uses `ctrl+alt+k` on Linux and Windows.
- The default build task shortcut is `ctrl+shift+b`, not `ctrl+alt+b`.
- With the same condition, an extension's shortcut wins over VS Code's. So ours work, but the side bar shortcut stops working. Confirmed in a real window.
- When the two agent commands (`compareModels`, `toggleDetails`) are active was not determined.
- **Windows:** Ctrl+Alt is the same as AltGr, which types characters on many layouts. VS Code avoids `ctrl+alt+letter` defaults there for this reason, according to its Keybinding Issues wiki page. Not tested with this extension.

### Prefix
Use `shift+alt+b` for all prefixed shortcuts. It is unused in all three default lists. Users who changed a shortcut themselves keep their own version.

**If a setting is ever needed:** VS Code has no API for changing shortcuts, but a shortcut's `when` condition can read a setting. `package.json` can list every prefixed shortcut once per offered prefix, each with a condition such as `config.labeledBookmarks.shortcutPrefix == 'shift+alt+b'`. This worked without a restart in a throwaway extension on Linux, in 1.97.0 and 1.151.1. Only a fixed list of prefixes is possible, not free text.

### Shortcuts for the new navigation commands
- Active group in file: `ctrl+shift+alt+j` and `ctrl+shift+alt+k`. Unused by default, except for a notebook command on `ctrl+shift+alt+j` on macOS.
- All groups in file: prefix, then `j` or `k`.

## Plan

Work on the branch `rewrite/2.0.0`, made from `release/1.1.12`, which has the tests and the upgraded tools. Each step ends with its tests passing.

1. **Safety net and tools.** Done.
2. **Core without `vscode`:** bookmark list, data format, navigation order, icons, and the change tracker for typing, undo, and cut and paste. With the random edit test. **Done,** in `src/core/`. The old extension doesn't use it yet.
3. **Folders and storage:** workspace folders, saving and loading, migration from 1.x, carry-over copy. Load data first, then create objects and register commands, so that no dummy classes are needed. **Done,** in `src/storage/`, `src/workspace_folders.ts` and `src/open_workspace.ts`. The old extension doesn't use it yet.
4. **User interface:** decorations, tree view, status bar, commands, popups, settings, shortcuts. One decoration type per icon, with labels set per range through `renderOptions`. Replaces the old code, which is then removed. From here on the extension can be used daily. **Done,** in `src/ui/`, `src/edit_events.ts` and `src/extension.ts`.
5. **Outside changes:** git access, placement history, text search as the fallback, uncertain and dormant bookmarks. **Done,** in `src/git/`, `src/git_access.ts`, `src/file_checks.ts`, `src/core/file_diff.ts` and `src/core/placement_history.ts`.
6. **Import and export.** **Done,** in `src/core/import_export.ts`, `src/core/folder_mapping.ts`, `src/ui/exporter.ts` and `src/ui/importer.ts`.
7. **Release:** prepared, except for publishing, see [Publishing](#publishing). README, changelog, a check of the marketplace's handling of older VS Code versions, then the pre-release and 2.0.0.

**For the changelog,** changes that users of 1.x will notice:
- Needs VS Code 1.97.
- The shortcut prefix is `shift+alt+b`.
- Files outside every open folder can't be bookmarked, and such bookmarks aren't migrated.
- One-character labels and letters on icons have no special role any more.
- Next and previous use the preview tab.
- Toggling with several cursors treats all lines together.
- Deleting a file keeps its bookmarks as dormant.
- Files reached through a symbolic link that leads out of the open folders can't be bookmarked.
- If a line has several bookmarks of the active group, all their labels are shown beside it.
- "Clear failed jump flags" is gone.

The development tools were upgraded before the rewrite (`f92c9a8`), and `npm audit` was clean on 2026-12-29. Held back on purpose:
- TypeScript 5.9: `typescript-eslint` 8.79 doesn't support TypeScript 7.
- `@vscode/test-electron` 3: version 4 needs Node 24.5.
- `@types/node` 20 and `@types/vscode` 1.97: catch APIs that the oldest supported VS Code (1.97, with Node 20) may lack. Raised in step 4.
- `overrides` in `package.json`: mocha 12 asks for vulnerable `glob` and `minimatch` versions. Remove once mocha updates.

### Notes for step 7
What the code offers after step 6 (2026-12-30):

**Where things are**
- `src/extension.ts` only creates the parts and connects them. If the data is newer or can't be loaded, every command just shows the reason.
- `src/edit_events.ts` passes edits, renames and deletions on. It holds back a change that may be an outside one for up to 50 ms, see [What an outside change looks like](#what-an-outside-change-looks-like). Every command calls `flush` first.
- `src/file_checks.ts` decides when a file is compared with its bookmarks, and applies the result. `check` returns when the bookmarks of a file are where they belong, `checkAll` runs at the start and with the refresh command.
- `src/git/git.ts` runs the program, `src/git/git_file.ts` places bookmarks by their history, `src/git_access.ts` finds the program and checks trust and the setting. Only the last one uses `vscode`.
- `src/core/file_diff.ts` reads diffs and follows lines through them. `src/core/placement_history.ts` records placements, and has the search by line text.
- `src/ui/navigator.ts` opens files, and has them checked first. `WorkspaceFolders.checkFile` has to be called before a file is read.

**How checking works**
- **Open files are followed:** after its first check, every edit moves the bookmarks along, so only the ones that an outside change touches are placed again. All others are compared by `contentId`.
- **A tracked file without `contentId`** counts as never checked. `BookmarkList.forgetContent` causes that on purpose, for files that went missing and for imported bookmarks.
- **Changes of the list have a third cause, `import`** (besides `user` and `tracking`): the positions come from elsewhere and have to be checked. The import uses it. Positions with the cause `user` are recorded as confirmed.

**Choices made in step 5** (Claude, 2026-12-30)
- Files that git converts (Git LFS and other filters, `working-tree-encoding`) are handled without git, as their committed versions say nothing about lines.
- Seeing a committed version doesn't remove the remembered uncommitted one, so that stashed changes are recognised when they come back.
- If git can't place a bookmark for certain, but the last uncommitted version has become part of the repository, that one is compared too.
- Moving a certain bookmark to another line by "Move Bookmark to Cursor" deletes its placement history, as that is about the earlier line. For an uncertain or dormant one the history is kept.
- Renames are followed only within the same open folder.
- Git may not fetch missing objects of a partial clone (`GIT_NO_LAZY_FETCH`), so that nothing uses the network.

**Limits**
- Turning git on or trusting the workspace records placements, but doesn't search again for bookmarks that became dormant or uncertain before. The next change of their file does.
- Not tried: Windows, macOS, remote windows, very large repositories.

**How import and export work**
- `src/core/data_format.ts` writes and checks the file. `parseImport` rejects it for a single invalid entry, `parseBookmarks` (for our own data) skips and counts them.
- `planImport` translates an export into the terms of the workspace, `runImport` applies it. The preview runs the same code on a copy of the list, so its numbers can't differ from the result.
- `src/core/folder_mapping.ts` rates the possible folder mappings by how many of up to 50 bookmarked files are there. `src/ui/importer.ts` also searches the open folders for subfolders that have some of the files.
- After an import, the files concerned are checked four at a time, like at the start. This follows renames that git knows about.

**Choices made in step 6** (Claude, 2026-12-30)
- The folder question is skipped if the only open folder with the export's folder name has more than half of the sampled files.
- Imported bookmarks whose file is behind a link that leads out of the open folders become dormant, like those of missing files. The preview doesn't tell the two apart, so that it says nothing about files outside.
- Bookmarks of skipped folders and skipped groups count as left out. Those of groups that weren't ticked don't count at all.
- If two exported folders are mapped to the same one, bookmarks that both have are added once.
- With `storeLineText` off, exports have no line text, and the question about it is skipped.
- An export is checked with the import's own code before it is written, as "Export and Delete" relies on it. If it is over the limits, the placement history is left out. If that isn't enough, nothing is written and a message says so.
- At most the latest 1000 versions per file are imported, so that a bad file can't freeze the editor.
- Exports of missing folders contain only the groups that have bookmarks there. The normal export leaves missing folders out.
- The carry-over copy now has the placement history too.

**Limit:** importing the same export again after its bookmarks have moved adds them a second time, as only the same line, group and label count as already present.

**Choices made in step 4** (Claude, 2026-12-30)
- Ticking bookmarks in a popup list and confirming deletes them without another question. Deleting groups with bookmarks, or several bookmarks of a file in the tree view, asks first.
- Next and previous also have their shortcut when no editor is open, but not while the terminal has the focus.
- Cancelling the question about deleting saved line text turns the setting on again.

**Tried in real windows** (Linux): adding a second folder with the carry-over question, and removing the first one with "Move to Another Folder…" (1.151.1). Icons, tree view, popups and status bar with screenshots (1.97.0 and 1.151.1). After step 6 also Light Modern, the export and import popups and the "…" menu, with screenshots (1.151.1). Not tried: saving an untitled workspace, remote windows, and the system's own dialogs for choosing the export file.

**Tests in 1.97:** `VSCODE_VERSION=1.97.0 npm test`. The Node in it can't `require()` ES modules, which Mocha 12 contains, so `src/test/suite/index.ts` loads Mocha's single-file browser bundle there. Going back to Mocha 11 was rejected, as `npm audit` reports three vulnerabilities with it.

**Working with the owner:** ask before each commit and before starting a step. The owner tries things out in a real window from step 4 on.

### Check in a real VS Code window first
- ~~Do gutter icons work from `data:` URIs?~~ **Yes,** so no icon files are needed. Checked on 2026-12-30 with screenshots on Linux, in 1.97.0 and 1.151.1: base64 and percent-encoded URIs, in the gutter and the tree view, including transparency and emoji. One decoration type with a different label per range (`renderOptions`) works too.
- ~~Does a bookmark icon still keep a breakpoint from being placed by mouse click?~~ **Yes,** checked on 2026-12-30 in 1.97.0 and 1.151.1 on Linux, with simulated clicks. A click on the icon does nothing, while the same line without the icon, and other lines, get a breakpoint. The command behind F9 works with the icon shown. Right-clicking the icon offers "Add Breakpoint" (seen in 1.151.1, not clicked). So the README note stays valid, and should mention F9 and the right-click menu.
- ~~Is `document.isDirty` a reliable sign of an outside change?~~ **Not by itself,** see [What an outside change looks like](#what-an-outside-change-looks-like).
- ~~In what order do file changes and git events arrive on checkout?~~ **The file change comes first,** see [Order of events on checkout](#order-of-events-on-checkout).

### Edit tracking design
Built in step 2, in `src/core/line_edits.ts` (where lines go) and `src/core/change_tracker.ts` (what happens to bookmarks).

- **Following a line:** it goes where the first remaining visible piece of its text goes. Only if nothing visible remains is it deleted or replaced.
- **The deleted text itself is not available:** a change event gives only its range and length (`rangeLength`), and [ADR 0004](adr/0004-translate-every-change-into-line-edits.md) rules out keeping old text. A cut block is recognised by its number of line breaks, and by each bookmark's line text at the same place in it, ignoring indentation. The 100 latest deleted blocks are remembered.
- **Undo and redo:** one undo can take back several edits, and VS Code doesn't say which. So the bookmarks of a file are remembered before each edit (500 states per file), and undo returns to the latest state that fits: same number of lines, same line text, untouched bookmarks in the right place. Labels and groups changed since are kept, and what the user moved or deleted is not brought back. If nothing fits, an undo is handled like any other edit.
- **An uncertain bookmark keeps the line text of its lost line,** so that a later search can still find it. The user interface should show the text of its present line instead.
- **Typing or outside change:** decided in `src/edit_events.ts`, which tells the tracker the kind of each edit.

## Git awareness

| Level | What it does | Difficulty |
|---|---|---|
| 1. Follow content | Compare old and new lines, move bookmarks to match | Moderate, no git needed |
| 2. Remember positions | Store positions per file version, so A → B → A restores exactly | Moderate, no git needed |
| 3. Link groups to branches | Checkout activates that branch's group | Rejected by the owner |
| 4. Separate sets per branch | Fully independent bookmarks | Hard, not recommended |

**Level 1:** dropped on 2026-12-30. It would have saved a hash of each line and compared them after an outside change. The [simulation](#simulation-results) below was done with it. The search for the line text replaces it where git can't help.

**Level 2:** now covered by [Placement history](#placement-history). Key saved positions by a fingerprint of the file's content, not by branch name. This avoids depending on when git events arrive.

### Using git diffs (owner's idea)
Compare the file at a commit where the bookmark's line is known with the current file, turn the differences into line edits, and pass them to the same function that handles typed edits. [Placement history](#placement-history) says which commit to compare with.

Tried in a throwaway repository with `git diff -M -U0`: exact hunks in both directions, a file rename was reported, and diffing a commit against the working file included uncommitted edits.

- A diff shows that a line was removed, but not that it will come back. Hence dormant bookmarks.
- Git can't supply the old text for lines never committed, untracked files, or stashed edits, and there may be no repository. Anchor commits can also disappear after a rebase. Those cases use the search for the line text.
- Git diffs and typed edits produce the same list of line edits, so the bookmark logic exists once.

### Placement history
Each bookmark keeps a limited list of placements: file version, path, line (or "absent"), and whether it was *confirmed* (the user added or moved the bookmark, or confirmed its position) or *derived* (calculated).

To place a bookmark after a checkout, use the first that applies:
1. A placement for exactly this version of the file. No comparison needed.
2. The nearest ancestor commit with a placement: compare it with the new version.
3. No such ancestor: find the common ancestor, derive the placement there, then compare that with the new version.
4. The line is absent from the common ancestor: compare the two branches directly.
5. No usable commit: search for the line text.
6. Nothing found: keep the expected line and mark the bookmark as uncertain. It becomes dormant only as described in [ADR 0006](adr/0006-keep-dormant-bookmarks.md).

Tried in a throwaway repository, bookmark on a line of one branch, switching to a sibling:

| Case | Direct comparison | Through the common ancestor |
|---|---|---|
| Line edited on one branch, its neighbours on the other | One block of 3 lines became 4: ambiguous | Exact |
| Same line added on both branches, absent from the ancestor | Exact | Line lost |

So the ancestor goes first, and the direct comparison is still needed as a fallback.

Refinements, all confirmed by the owner:
- **Identify versions by git blob id as well as commit.** Many commits share the same version of a file, so 20 entries reach much further. The blob id also stayed the same when a commit was rewritten, as a rebase does.
- **Derive from confirmed placements where possible,** so that small errors don't add up. When the list is full, drop derived entries first.
- **Limit of 20,** as a constant and not a setting.
- **Uncommitted lines:** record the last committed line above the bookmark and the distance from it. Search for the line text if that isn't enough.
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

For unsaved text, untrusted workspaces and projects without git, see [ADR 0004](adr/0004-translate-every-change-into-line-edits.md).

### Files that are not open
Store the content id of each bookmarked file as last seen. Compare it at start-up, when the file is opened and with the refresh command, then place the bookmarks if it differs. Before navigating to a bookmark, open its file and do the same check first. There is no file watcher, so the tree view can show old line numbers until the next check.

### Facts checked in the VS Code source (`main`, version 1.152.0)
- When an open file is reloaded from disk, `ModelService._computeEdits` sends **one** replacement from the first to the last changed line. So open files do get an event on checkout, but a very coarse one. Closed files get none.
- The git extension may wait until its window is focused and idle before refreshing its status (`updateWhenIdleAndWait`), so it can report a checkout after the files have changed.
- The git API has `repository.state.HEAD`, `state.onDidChange`, `onDidCheckout` and `diffBetween(ref1, ref2, path)`.
- `diffBetween(A, B)` runs `git diff A...B` (seen in the bundled git extension of 1.151.1). It compares B with the common ancestor of A and B, **not** with A. With a path it also can't report renames.
- The git extension doesn't run in untrusted workspaces, but this extension does. Git must stay optional.

### What an outside change looks like
Tested on 2026-12-30 in 1.97.0 and 1.151.1 on Linux, with a 100-line file open and changed by another program. Results were the same in both.

| Change on disk | What the extension gets |
|---|---|
| Lines 5 and 50 edited | One change replacing lines 5-50 with new text |
| One line added at the top | One insertion at line 1 |
| Lines appended (log) | One insertion at the end, also in a 12 MB file with 1,000,000 lines |
| Every line changed | One change replacing the whole file |
| File deleted and created again at once | Like a normal change, only the difference |
| File has unsaved edits in the editor | No event, the editor keeps its own text |
| File over 50 MB | Extensions can't open it: "Files above 50MB cannot be synchronized with extensions" |
| File not open | No event (known from the API, not part of this test) |

- The change carries the new text, but of the old text only its length. So lines outside the block are always exact, and inside it the old text is needed from elsewhere.
- `document.isDirty` alone doesn't tell an outside change from typing, see below.

**Telling outside changes from typing,** tested on 2026-12-30 in 1.97.0 and 1.151.1 on Linux, same results. `isDirty` still has its old value when a change is reported. If the edit changes it, a second event without any changes follows:

| Action | `isDirty` with the change | `reason` | Event after it |
|---|---|---|---|
| First edit in a saved file | `false` | none | No changes, `isDirty` is `true` |
| Outside change, or reverting the file | `false` | none | None, or one with `isDirty` still `false` |
| Undo or redo | Old value | Undo or redo | Only if `isDirty` changes |

So a change with `isDirty` `false` and no `reason` is an outside change only if no event with `isDirty` `true` follows. The tracker has to hold back that decision briefly, and must not make a bookmark dormant or delete it before. The event came 0.3 to 1.1 ms after the change (10 edits by command in a small file), so waiting about 50 ms is a cautious choice. After saving, events with `isDirty` `false` follow, which mean nothing here. Edits in an already unsaved file weren't recorded separately.

**`git diff HEAD` with uncommitted lines,** tried in a throwaway repository: a bookmark on a committed line was found exactly after an outside change, although the file had uncommitted lines before. Uncommitted lines only show up as a block of added lines, so git gives the place of the block but not which line in it was bookmarked.

### Order of events on checkout
Tested on 2026-12-30 in 1.97.0 and 1.151.1 on Linux, with one file open and git run outside VS Code: three checkouts and a small rebase.

| Moment | Time after git finished |
|---|---|
| The open file changes in the editor | 78 to 87 ms |
| VS Code's git extension reports the new commit, window focused (1.151.1) | 1.1 to 3.2 s |
| The same, window not focused (1.97.0) | Not within 6 s |

- **When the file changed, the commit on disk was already the new one** in all eight cases. The git extension still named the old one in seven of them. So ask git directly for the current commit, and never use the git extension's state for it.
- **The file change is the signal** to start, not git events. This fits the plan to wait 0.5 s after the last outside change.
- Each checkout and the rebase arrived as a single change to the file. A rebase that takes longer, or stops at a conflict, was not tested. It may cause several changes.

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
- Repeated lines such as `}`: take the nearest match and mark the bookmark as uncertain.
- Unsaved files: follow the editor content, not the disk.
- Stash, reset and formatters: no branch change, but content still moves.
- Line endings changed by git: ignore them when comparing and when calculating content ids.
- Several repositories, detached HEAD, no git extension: must not break anything.

## Multi-folder workspaces

**Today:** paths are absolute and nothing in `src/` looks at workspace folders, apart from shortened paths for display. Bookmarks do work in several folders at once, but break when a folder moves. The storage branch only used folders for exports, replacing them with `@FOLDER1`, `@FOLDER2`.

**Decided** (confirmed by the owner on 2026-12-30)
- A bookmark stores a folder reference and a path relative to it. For nested folders, use the outermost ([ADR 0009](adr/0009-outermost-folder-owns-the-bookmark.md)). Files outside every folder can't be bookmarked.
- Each folder gets a generated id, with its name and location stored beside it. Names alone aren't enough, as two folders can share one.
- Groups span all folders. The tree view and pickers show the folder name when there is more than one folder.
- **Worktrees:** `git rev-parse --git-common-dir` gave the same result in both worktrees, so they can be recognised as one repository. They also share blob ids and commits, so bookmarks imported from the other worktree can go through the normal placement steps.
- **Export:** a list of folders (id, name), and bookmarks that refer to those ids. No absolute paths for files inside folders, so that exports can be shared.
- **Export scope:** all folders or chosen ones.
- **Import:** match folders by name, or directly if there is one on each side. Ask when it's unclear, and allow skipping a folder. Two exported folders may be mapped to the same one.
- **Folder mapping on import** (wanted by the owner, 2026-12-30), see [Import and export](#import-and-export): must cover a folder to a subfolder and the reverse, one folder into a workspace with several, and several folders into a workspace with one.

### What VS Code stores where
Tried in VS Code 1.151.1 on Linux with a throwaway extension that counts in `workspaceState`, each case opened twice:

| Window | Second time |
|---|---|
| Plain folder, no workspace file | Data kept. A plain folder counts as a workspace. |
| Single file, no folder | Data gone. Each window got a new storage id, and `storageUri` is undefined. |
| Empty window | Same as a single file |
| Folder, then a second folder added | Extensions restart as an untitled workspace with **empty** storage. The folder's own storage stays, and is used when the folder is opened alone. |
| Second folder removed again | Still the untitled workspace, with its own storage. Does **not** go back to the first folder's storage. |
| Untitled workspace saved to a file | New storage id, and **empty** storage: both `workspaceState` and the files in `storageUri` are gone (1.97.0 and 1.151.1) |
| First folder opened alone afterwards | Its original data, without anything added in the untitled workspace |

When the first of two folders was removed, the change event did fire, and extensions were restarted right after. The typings say it doesn't fire, so don't rely on either: compare the folder list at every start as well.

Not tried: a window restored by VS Code after a restart.

### Adding a folder
Adding a second folder to a plain folder window moves it to a new workspace with empty storage. This already affects 1.1.x. Extensions are restarted, so **nothing in memory survives**, and the API can't read the earlier storage. Only a copy kept elsewhere can bring the bookmarks along.

**The carry-over copy**
- Kept in the extension's own global storage folder (`globalStorageUri`), in the normal storage format, one file per folder or untitled workspace.
- Only for windows with a plain folder, and for untitled workspaces (see the end of this section). Saved workspaces that already have their own storage kept it when a folder was removed. Adding a third folder is expected to work the same, but wasn't tried.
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

**Saving an untitled workspace to a file** empties the storage again, as if a new workspace had been opened. So untitled workspaces get a carry-over copy too. A new workspace with exactly the same folders and no data of its own offers to take it over, with the same prompt in adapted words. One difference: the untitled workspace can't be opened again, so after "Start empty" there is no other way to its bookmarks. The prompt has to say so.

### Removing a folder
The VS Code typings say that `onDidChangeWorkspaceFolders` reports a removal, but does **not** fire when the first folder is added, removed or changed: extensions are restarted instead. There is no event before a removal, so it can't be blocked.

- Save the list of known folders. Compare it with the current one on the event and at every start.
- When a folder is missing, keep its bookmarks out of sight and ask: **Move to another folder…**, **Export and delete**, or **Delete**. Export opens a save dialog, and deletes only after the file was written.
- Skip the question if the folder has no bookmarks.
- A renamed or moved folder looks like one removed and one added. **Move to another folder…** covers this: it accepts any open folder or subfolder. Bookmarks whose file isn't found there become dormant, and existing bookmarks are handled as in an import.

## Storage format

Accepted by the owner on 2026-12-30 as version 1. Bookmark file:

```json
{
  "format": "labeled-bookmarks",
  "version": 1,
  "savedAt": "2026-12-30T16:00:00Z",
  "folders": [{ "id": "f1", "name": "my-project", "uri": "file:///..." }],
  "groups": [{ "id": "g1", "name": "default", "color": "...", "shape": "bookmark", "unicodeMarker": "" }],
  "bookmarks": [{
    "id": "b1",
    "group": "g1",
    "folder": "f1",
    "path": "src/main.ts",
    "line": 41,
    "column": 4,
    "label": "save",
    "lineText": "public saveState() {",
    "state": "placed"
  }]
}
```

Tracking file:

```json
{
  "format": "labeled-bookmarks-tracking",
  "version": 1,
  "files": [{
    "folder": "f1",
    "path": "src/main.ts",
    "contentId": "...",
    "versions": [
      { "id": 1, "blob": "4f1acfe...", "commit": "f92c9a8...", "path": "src/main.ts" },
      { "id": 2, "blob": "823ee91...", "commit": "c1b2cca...", "path": "src/main.ts" }
    ],
    "placements": [
      { "bookmark": "b1", "version": 1, "line": 41, "confirmed": true },
      { "bookmark": "b1", "version": 2, "line": null, "confirmed": false }
    ]
  }]
}
```

- Lines and columns count from 0, as in the VS Code API. `line: null` in a placement, without `afterLine`, means absent in that version.
- An uncertain bookmark has `"uncertain": true` beside `"state": "placed"`.
- A placement with `"line": null, "afterLine": 19, "offset": 2` means that the bookmark is on an uncommitted line, the 2nd after committed line 19.
- `state` is `placed` or `dormant`. A dormant bookmark keeps its last known line.
- `placements` holds at most 20 entries per bookmark, newest first.
- A version without `commit` is the latest saved uncommitted one. There is at most one per file.
- `files` holds the last seen version of each bookmarked file. `contentId` is one id for the whole file, used only to notice that it changed.
- Real ids are random, so that imports don't collide. A group is recognised by name when importing.
- **View settings** (active group, the two hide switches) are stored separately and not exported.
- **Exports** are one file: the bookmark file plus the `files` list of the tracking file, without folder `uri` and `contentId`. The carry-over copy is the same, but with `uri`. They still contain file names, labels and single lines of source text, which matters when sharing one.
- **Import** checks the format and version, rejects invalid files with a message and changes nothing until the last step. It then places each bookmark with the normal placement steps, and uses `lineText` if no placement is usable.
- **A newer version than supported** is never overwritten: show a message instead.

### Saving at shutdown
Checked on 2026-12-30 in 1.97.0 and 1.151.1 on Linux, closing the window from a throwaway extension:

| Saved | Result |
|---|---|
| `workspaceState.update`, 1.5 s before closing | Kept |
| `workspaceState.update` right before closing, not awaited | Lost |
| `workspaceState.update` in `deactivate()` | Rejected with "Canceled", lost |
| File in `storageUri`, written with Node's `fs` in `deactivate()`, at once or after 300 ms | Kept |

So a delayed save to `workspaceState` can't be completed at shutdown.

VS Code also logs a warning when an extension's `workspaceState` exceeds 512 KB, and suggests files in `storageUri` instead. With the first draft of the format, which repeated the ids in every placement, and 20 placements per bookmark, that is reached at fewer than 200 bookmarks (762 KB for 200).

### Migrating from 1.1.x
- Runs once, when there is no bookmark file yet and the old `vscLabeledBookmarks.*` keys exist. Old keys are left alone, for rollback.
- Absolute paths become folder plus relative path. Bookmarks outside every open folder are not migrated: tell the user how many, and leave them in the old data.
- Old line numbers may already be wrong. When the file is first opened, trust the line only if its text matches the saved `lineText`; otherwise search for the text by the normal rules: a single match is certain, the nearest of several is uncertain, and without a match the old line is kept as uncertain. Record placements only from then on.
- Group icon letters on vector shapes are ignored.

## Commands and settings

Accepted by the owner on 2026-12-30.

**Keep,** with the same command ids and shortcuts (apart from the [prefix](#prefix)), so that users' own key bindings go on working: toggle bookmark, toggle labeled bookmark, navigate to bookmark (active group and any group), next and previous bookmark, expand selection to next and previous, delete bookmark, select / add / delete group, set group icon shape and color, move bookmarks, hide all, hide inactive groups, show tree view, refresh tree view, and the tree item actions.

**Change**
- Next, previous and the pickers skip dormant bookmarks.
- Toggling a labeled bookmark no longer treats one-character labels differently.
- Commands that need internal arguments (`jumpToBookmark` and the tree item actions) are hidden from the Command Palette.

**Add,** with shortcuts (see [Keyboard shortcuts](#keyboard-shortcuts))
- Next and previous bookmark of the active group in the current file
- Next and previous bookmark of all groups in the current file

**Add,** without default shortcuts
- Export bookmarks
- Import bookmarks
- Clear dormant bookmarks, after asking
- Import bookmarks from the old version (1.x data)
- Delete the old version's data, after asking

**Drop**
- Clear failed jump flags (`ctrl+alt+b f`): a bookmark that can't be placed becomes uncertain or dormant instead. Don't reuse the shortcut for a command that deletes something.

**Settings to keep:** `colors`, `unicodeMarkers`, `defaultShape`, `overviewRulerLane`, `lineEndLabelType`.

**Settings to add**
- `labeledBookmarks.storeLineText` (default `true`): save the text of bookmarked lines. List it under `restrictedConfigurations`, so that an untrusted workspace can't turn it back on.
- `labeledBookmarks.useGit` (default `true`): allow running git in trusted workspaces. Restricted in the same way.

## User interface

Worked out with the owner on 2026-12-30. Final: the owner confirmed the summary. For icons, see [Icons](#icons).

- **Tree view:** the three existing sections (Active Group, Inactive Groups, By File), plus a Dormant section.
- **Dormant section:** group, then file, then bookmark, with the last known line numbers, faded icons and the word "dormant". Starts collapsed, hidden while empty. A button in its title clears all dormant bookmarks, after asking.
- **Right-click menu** in the tree view with all actions. "Move bookmark to cursor" and "Confirm position" are only there, the latter only for uncertain bookmarks. The buttons on the rows stay as they are. Export and import are in the "…" menu at the top of the view.
- **Deleting a file's bookmarks** in the tree view asks first if there is more than one, with their number.
- **Hidden icons:** the status bar shows a small crossed-out eye beside the group's name while all icons, or those of inactive groups, are hidden. The tooltip says which.
- **Dialogs that need an answer** appear only before deleting several bookmarks at once, before deleting the 1.x data or stored line text, and for the import preview. Everything else is a normal notification, including the migration message and the missing folder question. "Nothing to go to" is a status bar message.

## Test plan

Decided with the owner on 2026-12-30.

- **Fast tests without a window** for everything that doesn't need `vscode`: bookmark list, tracking, navigation, data format, import.
- **Git tests** in temporary repositories: branches, renames, rebases, uncommitted lines.
- **A few tests in a real window,** in 1.97 and the latest version: start-up, saving on close, migration from 1.x, undo, cut and paste.
- **Random edits:** a fast test makes thousands of random edits and compares the result with a simple, slow model that follows each line. A failure prints its starting number, so that it can be repeated.
- **Run locally only.** No GitHub Actions (owner). So Windows and macOS stay untested unless someone tries them there. Riskiest on Windows: paths, line endings, finding git, Ctrl+Alt shortcuts.

## Releasing the rewrite

- **Where the data is:** VS Code keeps workspace storage in `state.vscdb`, an SQLite file in `workspaceStorage/<id>/` in its user data folder. All of an extension's data is under one key, its extension id. Seen on the owner's machine: `koalamer.labeled-bookmarks`.
- **A new extension can't read that key** through the VS Code API. Reading the database file directly would be fragile, and would break the rule about staying inside the workspace. It would only work if the old extension helped, through an API (`getExtension(...).exports`) or an export command, so users would need both installed.
- **A new major version keeps the id,** so it can read the old data directly. Name and publisher must not change.
- **Older VS Code** keeps getting 1.x. Checked on 2026-12-30: VS Code 1.97.0 installed the latest version of other extensions that still supports it, and not their newest one (1.151.1 did).
- **Trying it out:** first a complete pre-release for users who opt in, then 2.0.0 after about two weeks without serious problems. The owner builds the VSIX file locally and publishes it by hand, as always. No automated releases.
- **Repository:** the GitHub repository (`origin`) is a public archive, so nothing can be pushed to it. The owner will unarchive it once the new version works well.
- **Downgrading is possible,** with "Install Specific Version" in the Extensions view or a VSIX file. So old keys must survive. A downgraded version sees the bookmarks as they were at migration, without later changes.
- **Upgrading again** doesn't repeat the migration. Offer a command to import the old version's bookmarks.
- **Deleting old data:** only through a command. It holds text of bookmarked lines, so users need a way to remove it.

### Publishing
For the owner. Prepared by Claude on 2026-12-30.

- **Version numbers:** the marketplace accepts only `major.minor.patch`, and a pre-release needs another number than the release ([VS Code documentation](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#prerelease-extensions)). VS Code updates everyone to the highest number they may have. So pre-releases are 1.99.x, below 2.0.0, and 1.99.0 is set in `package.json`.
- **Pre-release:** `npx @vscode/vsce package --pre-release`. Without `--pre-release`, all users of 1.x would get it. The option has to be given when packaging, not only when publishing.
- **Release:** set the version to 2.0.0 (`npm version 2.0.0 --no-git-tag-version`) and the date in the changelog, then `npx @vscode/vsce package`.
- **Pictures in the README** are loaded from the GitHub repository. The new ones have the names of the old ones, so that the old ones are shown until the repository is unarchived and pushed, instead of nothing.
- **Try before publishing:** export and import with the system's file dialogs, saving an untitled workspace, remote windows, Windows and macOS if possible.
- **Upgrading was tried** (2026-12-30, Linux, 1.151.1): with the packaged 1.99.0 installed over the published 1.1.11, two bookmarks, a label, two groups and the active group were taken over, and the migration message was shown.

## Security and privacy

The stored data can be edited by any program running as the user, and an import file can come from anyone. Treat both as untrusted and check them with the same code. A program that can edit the storage can usually read the user's files already, so imports are the bigger risk.

**Trust:** the extension declares full support for untrusted workspaces (`untrustedWorkspaces.supported: true`), so VS Code does **not** require trust before running it. Change this to `limited`: bookmarks work, git is off until the workspace is trusted.

**Staying inside the workspace**
- One function turns folder plus relative path into a location, and everything uses it. It rejects absolute paths, `..`, drive letters, backslash tricks and network paths, then checks that the result is inside the folder.
- Before reading a file, resolve symbolic links and check again. A link inside the folder can point outside.
- Network paths matter on Windows: opening `\\server\share` can send the user's login hash to that server.
- Don't check whether rejected files exist, and don't say so in messages. The import preview must not reveal what is on the disk.
- Exceptions: the file the user picks in the export or import dialog, the extension's own saved data, the extension's own [carry-over copy](#adding-a-folder), and git reading its own repository data.

**Calling git** (also see [Git CLI](#git-cli))
- Blob and commit ids must match `^([0-9a-f]{40}|[0-9a-f]{64})$` before use. Confirmed: a value such as `--output=<file>` in that position makes `git diff` write to any file.
- Put paths after `--`.
- A blob id can name any content in the repository, including deleted secrets. Use fetched text only for comparing. Never show, save or export it.

**Other ways to leak or do harm**
- **Exports** contain file names, labels and text of bookmarked lines. Show a note before saving, and offer to leave out the line text.
- **Line text** may contain secrets. Cut it to a fixed length, such as 200 characters. A setting turns storing it off; lists then show only labels and line numbers, and outside changes are followed by git alone. While the window is open, line text is still kept in memory, as cut and paste needs it. Turning it off also removes text already stored, after asking.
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

**Adopt in steps 2 to 4 (confirmed):**
- folder name beside the file name in the tree view
- "vector" and "unicode" separators in the shape picker
- SVG generation separated from file writing
- all repeated whitespace collapsed in suggested labels

**Adopt in steps 3 and 6 (confirmed):**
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
- `npm run test:core`: fast tests of `src/core/`, `src/storage/` and `src/git/`, without VS Code. The git tests need git and make temporary repositories. 132 passing. If a random edit test fails, repeat it with the number in the message: `SEED=123 npm run test:core`. `ROUNDS=40000` runs it for longer.
- `npm run icon-font`: makes `resources/icons.ttf` from the shapes in `src/core/icons.ts`. Needed only after changing a shape.
- `npm test`: opens a real VS Code window with a separate profile; downloads VS Code the first time. 29 passing, in about 40 seconds. `TEST_FILE=file_checks` runs only the test files with this in their name; only `extension` and `edit_events` need the focus, so the others can run at the same time. Leave the window in front, as undo, cut and paste need the keyboard focus. `VSCODE_VERSION=1.97.0` chooses a version, but see [Notes for step 7](#notes-for-step-7) about 1.97. Run `extension` and `edit_events` alone, as a window that opens meanwhile can take the focus.
- `npm run lint`: clean.
- Not tested: Windows.
