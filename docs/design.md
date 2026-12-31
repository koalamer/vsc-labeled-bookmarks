# Design

How the extension behaves, and why. The basic decisions are in [adr/](adr/), the terms in [GLOSSARY.md](../GLOSSARY.md), and what VS Code and git do in [vscode-behavior.md](vscode-behavior.md). Most of this was decided with the owner in December 2026.

The guiding ideas: bookmarks and their data are never lost silently, simple solutions are preferred, and best effort is enough for files outside git.

## Structure

- **Bookmark list** (`src/core/bookmark_list.ts`): all bookmarks, groups, folders and placement histories. It is the only place that changes them, and reports each user action as one event, which the other parts react to. Everything is referred to by id.
- **Workspace folders** (`src/workspace_folders.ts`): the only part that knows real locations. It turns folder and relative path into a location and back.
- **Data format** (`src/core/data_format.ts`): the JSON, and all checks of untrusted data.
- **Storage** (`src/storage/`, `src/open_workspace.ts`): everything is loaded first, and the other objects are created afterwards. If the data can't be loaded or is from a newer version, every command only shows the reason, and nothing is saved.
- **Change tracker** (`src/core/change_tracker.ts`): what edits do to bookmarks. `src/edit_events.ts` tells it which kind each edit is.
- **File checks** (`src/file_checks.ts`): compares files with their bookmarks after outside changes, with the help of `src/git/` and `src/core/placement_history.ts`.
- **User interface** (`src/ui/`): decorations belong here, not to the groups.

## Bookmarks and groups

- **Toggling looks only at the active group.** Without one of its bookmarks on the line, one is added. With one, it is removed. With several, a popup asks which.
- **Several cursors** are reduced to a set of lines first, and a selection counts as its first line. If any line has no bookmark, those lines get one and the others are left alone. Only if all have one, all are removed.
- **Labels:** the same rule decides whether a label is asked for. Once a label was typed, nothing is ever removed: if all lines have a bookmark by then, new ones are added beside them, except where the group has the same label.
- **While the label is typed or the file is checked,** the file can change. A line that still has its text is used, or else the only line with this text. Otherwise the bookmark is added where the line was, or on the last line, as uncertain and with the text it was meant for. If the file is gone, only a message is shown.
- **Bookmarks sharing a line** are never merged or dropped, as they can separate again. They can come together by editing, moving between groups, or an import.
- **Next and previous** stop once per line. Lists show every bookmark.
- **Order:** folders as in the Explorer, then path, line and column.
- **The column** is set when adding, and doesn't follow edits.
- **Groups:** names are unique and case-sensitive, with at most 40 characters. There is always at least one. Deleting the active one activates the first of the rest.
- **No undo** for bookmark operations. Deleting several at once asks first. Ticking them in a popup counts as the answer.
- **Adding many at once:** with several cursors, a question comes first if there would be more new bookmarks than the setting `confirmAddingMoreThan` says (20, or 0 for never). It is there because many can be added by accident, and there is no undo (owner).
- **Limits:** a workspace can have 5000 bookmarks and 500 groups (owner). Dormant bookmarks and those of missing folders count too. The limits only apply to adding bookmarks, creating groups and importing, and an action that would exceed one is refused as a whole. Loading, undo, pasting, moving, the migration and the carry-over copies are never refused, as that would lose bookmarks.
- **What can be bookmarked:** text files inside an open folder, remote and virtual ones included. Not notebook cells, unsaved new files, the old side of a diff, or files behind a link that leads out of the folders. That is checked each time a bookmark is added or moved, as a file can be replaced by a link. Removing is always possible.

## Following lines

All changes become [line edits](adr/0004-translate-every-change-into-line-edits.md).

**Typing**
- A line goes where the first remaining visible piece of its text goes. A bookmark is only deleted if the whole text of its line is.
- **Blank lines** have no such piece. Pressing Enter in one keeps the bookmark where it is, and a line pasted above pushes it down. "Move Line Up" and "Move Line Down" are recognised by the exact edits VS Code sends: a line is removed on one side of the selected lines, and inserted on the other. Only then does a bookmark follow a blank line. If several lines were moved past it, the bookmark becomes uncertain, as a formatter that removes one blank line and adds another can send the same edits (owner).
- A block that is replaced in one edit (formatter, refactoring, AI assistant) is searched for the line text. If it isn't there, the bookmark stays at the expected line as uncertain. An edit within one line only updates the line text.
- **Undo and redo** put bookmarks back as they were. VS Code doesn't say which edits an undo takes back, so the bookmarks of a file are remembered before each edit (500 states), and the latest state that fits the file is used. What the user has changed since, such as labels, is kept.
- **Cut and paste:** the first insertion that matches a deleted block brings its bookmarks back, also in another file. VS Code doesn't give the deleted text, so a block is recognised by its number of lines and the present line texts of its bookmarks, ignoring indentation. The latest 100 blocks are remembered. Blocks in which all bookmarked lines are blank don't count, as pressing Enter could match them.
- Copying never creates bookmarks.

**Outside changes**
- Files are checked at the start, when opened, before jumping to a bookmark in them, and with the refresh command. There is no file watcher.
- In open files, bookmarks first move by what VS Code reports. Git then corrects them, 0.5 s after the last change. What was typed in between is applied on top. After 5 s git is given up until the next check.
- After its first check, an open file is followed edit by edit, so only bookmarks touched by an outside change are placed again. A tracked file without `contentId` counts as never checked.
- **Placement history** ([ADR 0005](adr/0005-placement-history-by-file-version.md)): a known version of the file gives the line at once. Otherwise the nearest ancestor commit is compared, confirmed placements first, then the common ancestor, then the two versions directly. Then comes the search by line text.
- **Uncommitted lines** are looked for among the lines added in the same place, also if the committed line above was changed too. Only if none are left there, the line counts as removed. If the last version known to have the line was an uncommitted one, that version decides, as older commits never had the line.
- The bookmarks of a file share git's answers during one check, but never longer. What was found after git was stopped doesn't count.
- What happens during a check isn't lost: edits are applied to its result, and after an import, a deleted file, or a bookmark added or moved by the user, the file is checked again.
- VS Code counts an empty line after the last line break, git doesn't. A bookmark that would end up after the end of the file stays on the last line as uncertain.
- Files that git converts (Git LFS and other filters, `working-tree-encoding`) are handled without git, as their committed versions say nothing about lines.
- Renames are followed between commits, within the same open folder.

**Links that lead out of the open folders**
- If a bookmarked file becomes such a link, its bookmarks are left alone (owner): they keep their line and text, and don't follow edits, until it is a normal file again. VS Code opens the file, but nothing of it may be saved. What an edit did before the link was noticed is taken back.
- It makes no difference whether the target exists, so the bookmarks don't become dormant if it doesn't. Jumping to one says that the link leads out.

**Uncertain and dormant** ([ADR 0006](adr/0006-keep-dormant-bookmarks.md))
- An uncertain bookmark works like any other: being uncertain is only a signal that it needs the user. Deleting its line deletes it, and cutting and pasting takes it along, still uncertain. It becomes certain by "Confirm Position", by moving it, or when a later check finds the line exactly. Jumping to it isn't enough. If the check before confirming moves it and it is still uncertain, it isn't confirmed: the new line is shown, with a message, as the user has only seen the earlier one.
- It keeps the text of the line it lost, so that a later search can find it. The present line text is used for everything else: lists, cut and paste, blank lines and undo. It is only kept in memory, and filled in by each edit and file check. Until the first check it is unknown, and lists show none.
- Dormant bookmarks are skipped by navigation and not counted. Deleting their group deletes them.
- "Move Bookmark to Cursor" deletes the placement history of a certain bookmark, as that is about the earlier line, but keeps that of an uncertain or dormant one.

## Navigation

- Next and previous exist for the active group in all files, the active group in the current file, and all groups in the current file. They are separate commands and not a mode, and they wrap around.
- **Hiding icons is only visual** and never affects navigation or other commands. It exists because an icon keeps VS Code from placing a breakpoint by mouse click.
- If there is nowhere to go, a status bar message says so. If the next bookmark turns out to be dormant, the following one is used.
- Files that can't be opened are skipped and named in one message, for at most one full round.
- Next and previous open the preview tab, and choosing from the list a permanent one.
- Previewing in the list changes no bookmark, unless the file has to be checked.

## Folders

- A bookmark belongs to the [outermost open folder](adr/0009-outermost-folder-owns-the-bookmark.md). Folders are recognised by location, and have random ids.
- Folder names are shown only if several are open, with the parent added if two are equal.
- **Upper and lower case** in locations is ignored where the disk ignores it. That is found out once for each open local folder, by looking up something in it with the case of its name swapped. Nothing is written. If it can't be told within a second, for example because the folder is empty, Windows and macOS count as ignoring it, and Linux doesn't. Virtual folders always tell the case apart.
  - On a disk that ignores the case, a file with bookmarks is found by any spelling of its name, as VS Code can go on using an earlier one. If the name was changed outside VS Code, the bookmarks take over the new spelling at the next check of all files, which is at the latest at the next start.
- **Missing folder:** its bookmarks are kept out of sight until the user moves them to another folder, exports and deletes them, or deletes them. Closing the question asks again at the next start, or when the folder is removed again after it was back. If a folder is opened or closed while the target is chosen, nothing is moved, and a message says so.
- **Folders that can't be reached,** such as a disk that isn't connected: their files don't count as missing, so their bookmarks stay placed, also at the migration from 1.x.
- **Carry-over copy** ([ADR 0003](adr/0003-carry-over-copy-in-global-storage.md)): bookmarks can be added before the question is answered. They are saved normally, and the copy is merged into them.
- **Folder deleted and created again,** for example by cloning it: VS Code gives it new, empty storage. If there are no bookmark files, but a carry-over copy of the same folder, the user is asked whether to restore it. Until the answer, also over restarts, the copy has another name, so that nothing saved meanwhile can overwrite it. Deleting it needs a confirmation. If the user deleted all bookmarks, there is a file without any, and nothing is asked.

## Storage

Version 1 of the format, in the extension's private folder:

`bookmarks.json`
```json
{
  "format": "labeled-bookmarks",
  "version": 1,
  "savedAt": "2026-12-30T16:00:00Z",
  "folders": [{ "id": "f1", "name": "my-project", "uri": "file:///..." }],
  "groups": [{ "id": "g1", "name": "default", "color": "00ddddff", "shape": "bookmark", "unicodeMarker": "" }],
  "bookmarks": [{
    "id": "b1", "group": "g1", "folder": "f1", "path": "src/main.ts", "line": 41, "column": 4,
    "label": "save", "lineText": "public saveState() {", "state": "placed"
  }]
}
```

`tracking.json`
```json
{
  "format": "labeled-bookmarks-tracking",
  "version": 1,
  "files": [{
    "folder": "f1", "path": "src/main.ts", "contentId": "...",
    "versions": [{ "id": 1, "blob": "4f1acfe...", "commit": "f92c9a8...", "path": "src/main.ts" }],
    "placements": [{ "bookmark": "b1", "version": 1, "line": 41, "confirmed": true }]
  }]
}
```

- Lines and columns count from 0. `state` is `placed` or `dormant`, and an uncertain bookmark also has `"uncertain": true`.
- `"line": null` in a placement means that the line is absent in that version. With `"afterLine": 19, "offset": 2` it is on an uncommitted line, the 2nd after committed line 19.
- A version without `commit` is the latest saved uncommitted one. There is at most one per file.
- `contentId` only tells whether the file changed since it was last seen.
- **Exports** are `bookmarks.json` with the `files` list of `tracking.json`, but without `uri` and `contentId`. The carry-over copy has the `uri`.

**Rules**
- The user's own actions are saved at once, tracking within a second. The last save in `deactivate()` has to write a file directly, see [vscode-behavior.md](vscode-behavior.md#saving-at-shutdown).
- A spare copy is written right after each file, so it never has text of deleted bookmarks. Damaged files are set aside with the date in their name, the latest three of each. Single invalid entries are left out and counted, but if the spare copy is complete, it is used instead.
- If a file and its spare copy are both damaged, the window's own carry-over copy is used. Without one, the empty list is saved at once, so that the next start isn't taken for the first one.
- Files are written under a temporary name first. On Windows, renaming is tried again for up to a second, as other programs can block a file. Disks that don't support `fsync` are accepted.
- The user is told that saving failed only if the bookmark or tracking file couldn't be written. Problems with copies are only logged.
- Data of a newer version is never overwritten.
- The file names of carry-over copies ignore the case of a folder on Windows and macOS, whatever its disk does. What is found out about a disk can change between two starts, and the copy wouldn't be found any more. So if a disk there does tell the case apart, folders such as `Work` and `work` share one copy, and can overwrite each other's (known limit).
- **Turning off `storeLineText`** may come from another window, from synchronised settings, or from a project's settings. So nothing is removed before the user has answered (owner). The question comes when the setting changes, and at each start if there is still saved text: in the bookmark file, its spare copy, damaged files, the window's own carry-over copies, or the copy for remote windows.
  - Until the answer, and after closing the question, text is saved as before. Otherwise, the next save would remove it. If there is none, nothing is asked, and none is saved.
  - Deleting keeps the bookmarks in unanswered carry-over copies. Damaged files are deleted as a whole, and the question says so.
  - The setting can be turned on again for the workspace, or for the user. The latter removes the workspace's own value, as it would win. Without a trusted workspace, only the user's setting is offered, as VS Code ignores the other one.
  - VS Code can't close a dialog, so if the setting was turned on elsewhere in the meantime, "Delete" does nothing but say so.
- The view settings (active group, the hide switches) are in `workspaceState`.
- **Changing the format:** raise the version, and go on reading the old one. Exports of any age may turn up.

**Migration from 1.x** runs once, if there is no bookmark file yet. The old keys (`vscLabeledBookmarks.*`) are never changed, so that users can go back. Commands exist to import them again and to delete them. The old line numbers may be wrong, so they are compared with the line text at the first check.

## Import and export

- The preview runs the same code as the import, on a copy of the list, so its numbers can't differ.
- An import only has to handle files that an export made (owner). The whole file is checked once, before anything is used: a file with anything an export can't contain is refused, with a message that names the first problem and the number of the entry, but nothing of the content. Fields that exports don't have are ignored. The user's own saved data is read by the same code, but single invalid entries are only left out.
- Limits: 10 MB, 5000 bookmarks, 500 groups and 1000 folders. For bookmarks and groups, what the workspace would have afterwards counts too, so "Replace" can still fit. Only the latest 1000 versions per file are used, so that a bad file can't freeze the editor.
- An export is checked with the import's code before it is written, as "Export and Delete" relies on it. If it is too large, the placement history is left out. If that isn't enough, nothing is exported, and for a missing folder nothing is deleted. Texts are never cut in the middle of a character such as an emoji, as the check would refuse them.
- "Replace" deletes the placement histories of the replaced bookmarks too. The imported ones can have the same ids, and would be moved back to the old lines.
- **Folder mapping:** the suggestion is the one under which most of up to 50 sampled files exist. It can point to a subfolder on either side. There is no question if the only open folder with the same name has more than half of them.
- A bookmark counts as already present if its group has one on the same line with the same label. The owner decided against also recognising known ids (2026-12-30).
- Files behind links that lead out of the folders are treated like missing ones, and their bookmarks become dormant. The preview doesn't tell the two apart, so that it reveals nothing.
- With `storeLineText` off, exports have no line text either.
- The save dialog starts in the home folder, so that exports aren't committed by accident.
- Exports also serve to copy bookmarks between git worktrees, so there is no separate command for it.

## Icons

- All shapes are in `src/core/icons.ts` and drawn as SVG in `data:` URIs. Only the status bar needs a font, made from the same shapes.
- **Other character:** the shape selection also takes a character that isn't in the settings. The input box only accepts a single visible one, which can be an emoji made of several code points. One with more than 16 UTF-16 units, such as a family of four with skin tones, is refused with a message, as cutting it would leave a different picture. Texts from the setting `unicodeMarkers` are shortened to their first visible character, or left out if that can't be used. A warning names these entries, at the start and when they change (owner). Groups that have a longer text already keep it, cut to 16 units.
- **Uncertain:** a disc with "?" in `#0078D4`, in every theme, as an extension can't read the theme's colors.
- **Stacked:** always two shapes, the active group's in front. If the back one is of an inactive group, it is less faded than elsewhere. Only visible bookmarks count.
- **Status bar:** one item in the text color. Showing the icon in the group's color needs a second item, and the gap between the two looked strange.

## Shortcuts

- The prefix is `shift+alt+b`. The one of 1.x, `ctrl+alt+b`, toggles the Secondary Side Bar on Linux and Windows.
- These clash with defaults of VS Code 1.151, and were kept, as they are in rare places and changing them would bother users of 1.x:
  - `ctrl+alt+j` and `ctrl+shift+alt+j` on macOS, with joining notebook cells. Ours need the cursor in a text, so VS Code's work while a cell is selected.
  - `ctrl+alt+n` on macOS, with `list.focusAnyDown`, and on Linux in a browser, with "New File". Ours has no condition, so it wins.
  - `ctrl+alt+m` and `ctrl+alt+l` on Linux and Windows, with "Compare Models" and "Toggle Details", but only in the separate Agents window.
- The list comes from the default shortcuts of a running VS Code on Linux, and from the program code for the other systems. Other extensions weren't looked at.
- The shortcut of the removed "clear failed jump flags" (prefix, `f`) should not get a command that deletes something.
- If the prefix ever has to be a setting: `when` conditions can read settings, so each shortcut could be listed once per offered prefix.

## Security and privacy

An import can come from anyone, and saved data can be changed by any program of the user. A program that can do that can usually read the user's files already, so imports are the bigger risk.

- **Paths** are relative. Absolute paths, `..`, drive letters, backslashes and halves of characters (VS Code fails for those) are rejected, and links are resolved before reading. On Windows, opening `\\server\share` can send the user's login hash to that server.
- **Links** are followed one by one in `src/storage/links.ts`, and each target is read before anything is looked up there. One on a network share is refused, unless an open folder is on the same share. A link to outside gives the same answer whether its target exists or not. Git isn't run for such a file either.
- **Only normal files** are read. Reading a named pipe waits forever, and in VS Code 1.97.0, four of them blocked all other reading.
- **Git ids** are checked before use, as `--output=<file>` in their place makes `git diff` write to any file. A blob id can also name deleted secrets, so text from git is only compared, and never shown or saved.
- **Git** can run other programs because of a repository's own settings, so it is used only in trusted workspaces, without external diff tools. It is found through the git extension only, as a search could find a `git.exe` in the project.
- **Untrusted workspaces** can't change the settings `storeLineText` and `useGit`.
- **Line text** may contain secrets, and is cut to 200 characters. After turning it off, the user is asked whether to delete [what was saved](#storage). It is still kept in memory, for cut and paste.
- **Labels and hover texts** are plain text. In Markdown, an imported label could run commands or load pictures.
- **Names in notifications:** VS Code turns `[text](command:…)` in them into a link that runs the command, so each name goes through `escapeLinks`. Modal dialogs show it as text.
- **Misleading characters:** line breaks, control characters and those that change the direction of the text are shown as `�` by `visibleText`. `escapeLinks`, `escapeIcons` and `pathText` include it. They are not refused, as names of files can contain them (owner).
- **Names never show icons:** VS Code turns `$(heart)` into an icon in the status bar and in the items of popup lists, but not elsewhere. There, each name, label and line text goes through `escapeIcons`, so that it looks the same everywhere (owner).
- **Colors and characters** are checked before they get into SVG. In the settings, colors can also be short, such as `#f00` or `#f00a`. Any other length becomes grey.

## Rejected

Entries marked "(owner)" were decided by the owner. Don't change them without asking.

- **Tying groups or bookmarks to branches** (owner). After a branch switch, the placement history finds the right lines.
- **Hashes of all lines** (owner). Git supplies the old text. Without git, the saved line text is searched for, see [ADR 0004](adr/0004-translate-every-change-into-line-edits.md).
- **Keeping the old text of files in memory** (owner). It costs too much for large files, see [ADR 0004](adr/0004-translate-every-change-into-line-edits.md).
- **A file watcher** (owner). Files that aren't open are checked at the start, when opened, before jumping to a bookmark in them, and with the refresh command.
- **A bookmark file inside the project.** Bookmarks are shared by export and import, see [ADR 0002](adr/0002-bookmarks-belong-to-the-workspace.md).
- **Special single-letter labels, and letters on the drawn icons,** both of 1.x. One-letter labels are ordinary labels, and unicode markers still work.

## Known limits

**Accepted** (owner)
- Importing an export again after its bookmarks have moved adds them a second time, as only the same group, line and label count as already present.
- A deleted bookmark can come back when an older copy of its line is pasted, as VS Code doesn't tell cutting from deleting.
- After an outer folder was added, taking over the carry-over copy can add a bookmark a second time.
- Two folders can be shown with the same name if one is virtual and the other local, and both have the same path.
- The tree view can show old line numbers for files that are not open, until the next check. This follows from having no file watcher.

**Could be improved**
- One undo that takes back several edits may not bring back a bookmark that one of them deleted.
- Closing the bookmark list after starting in a diff shows the plain file instead of the diff.
- Without git, a removed line that comes back while the file is closed isn't recognised.
- Bookmarks that became dormant or uncertain without git aren't searched again when git becomes available, but with the next change of their file.

## Ideas for later

- Let the column of a bookmark follow typing.
- "Move Bookmark to Cursor" as an editor action, choosing the bookmark from a list with the uncertain and dormant ones at the top.
