# Labeled Bookmarks

Bookmarks with optional labels, organized into groups with their own icons. They stay on their lines while you edit, and also when files change outside the editor, for example when you switch to another git branch. There is a keyboard shortcut for most functions.

![Bookmarks in the editor](resources/editor.gif)

**Coming from version 1.x?** Your bookmarks are taken over automatically. Shortcuts that began with `ctrl+alt+b` now begin with `shift+alt+b`. See the [changelog](CHANGELOG.md) for everything that works differently.

## Privacy

* **The text of bookmarked lines is saved to disk, unencrypted,** together with file names and labels. This is done in VS Code's storage for extensions, not in your project. If you bookmark lines with sensitive content, turn off `labeledBookmarks.storeLineText`. In each workspace that still has text from before, you are then asked whether to delete it. Until you answer, text is still saved there.
* If a window has only a single folder, or a workspace that isn't saved to a file, a second copy is kept in the extension's global storage. It is needed when you add a folder or save the workspace, because VS Code then starts with empty storage, and when the saved bookmarks are damaged or gone. It is deleted when the folder or workspace hasn't been opened for 90 days.
* Exports contain file names and labels, and also the text of the bookmarked lines unless you choose to leave it out.
* Bookmarks saved by version 1.x are kept, so that you can go back to it. Remove them with the command "Bookmarks: delete the data of the old version (1.x)".
* Git is only used in trusted workspaces, and only to read. You can turn it off with `labeledBookmarks.useGit`.
* The extension sends nothing over the network.

## Bookmarks

* **Add or remove a bookmark** on the current line: `ctrl+alt+m`. With several cursors, all their lines are treated together: if any of them has no bookmark yet, the missing ones are added, otherwise all are removed. A selection counts as its first line.
* **Add a labeled bookmark:** `ctrl+alt+l`. Selected text is suggested as the label. On a line that already has a bookmark, this removes it.
* **Label and group in one step:** type `label@@group` to add the bookmark to that group, or just `@@group` to switch to it. The group is created if it doesn't exist, and becomes the active one.
* **Delete bookmarks** by choosing them from a list: `shift+alt+b d`

Any text file inside an open folder can be bookmarked. Files outside of all open folders, unsaved new files and notebook cells can't.

If more than 20 bookmarks would be added at once, you are asked first. You can change that number in the [settings](#settings). A workspace can have up to 5000 bookmarks and 500 groups.

A line can have several bookmarks, for example of different groups. It then shows a stacked icon.

## Navigation

| Go to | Next | Previous |
|---|---|---|
| Bookmark of the active group, in all files | `ctrl+alt+k` | `ctrl+alt+j` |
| Bookmark of the active group, in the current file | `ctrl+shift+alt+k` | `ctrl+shift+alt+j` |
| Bookmark of any group, in the current file | `shift+alt+b k` | `shift+alt+b j` |

* **Choose from a list:** `ctrl+alt+n` for the active group, `shift+alt+b n` for all groups. Type to filter the list. Moving through it previews each bookmark, and Escape takes you back to where you were.
* **Expand the selection** to the next bookmark with `shift+alt+k`, or to the previous one with `shift+alt+j`. The first press selects up to the bookmarked line, the second one includes it.

## Groups

Groups keep the bookmarks of different topics apart. New bookmarks go into the active group, and most commands only work on that one. The icons of the other groups are shown faded.

* Select the active group: `shift+alt+b g`, or click the group's name in the status bar
* Add a group: `shift+alt+b alt+g`
* Delete groups: `shift+alt+b shift+g`
* Move bookmarks from the active group to another one: `shift+alt+b m`
* Choose the shape of the group's icon: `shift+alt+b s`
* Choose its color: `shift+alt+b c`

The shape is one of five drawn ones, or a character such as an emoji. Choose "Other character…" to type or paste any character. You can set which characters and colors are offered. Most emoji have their own colors, so the group's color has no effect on them.

## Hiding Icons

* Hide or show all icons: `shift+alt+b h`
* Hide or show the icons of inactive groups: `shift+alt+b i`

This only changes what you see: all commands work in the same way. While icons are hidden, the status bar shows a crossed-out eye.

**Breakpoints:** VS Code doesn't let you place a breakpoint by clicking where a bookmark icon is. Use `F9` or the right-click menu there, or hide the icons.

## When Files Change

Bookmarks follow their lines while you type, undo, or cut and paste them, also into another file of the workspace. They follow files and folders that you rename in VS Code.

Files can also be changed by other programs, or by git when you switch branches, pull or rebase. The extension then compares the versions of the file with git, and remembers where each bookmark was in earlier ones. Without git, it looks for the text of the line. Files that aren't open are checked when VS Code starts, when you open them or jump to a bookmark in them, and when you use the refresh button of the tree view.

Sometimes the right line can't be found for certain:

* **Uncertain bookmarks** are on the most likely line, and their icon has a small question mark. If the line is right, right-click the bookmark in the tree view and choose "Confirm Position". If not, put the cursor on the right line and choose "Move Bookmark to Cursor".
* **Dormant bookmarks** have no line at present, because their file is gone or the line was removed. They come back when it does, for example when you switch back to a branch. Until then they are listed in their own section of the tree view, and navigation skips them. Remove them all with the command "Bookmarks: clear dormant bookmarks".

## Tree View

Click the bookmark icon in the Activity Bar, or press `shift+alt+b t` to open the tree view at the bookmark closest to the cursor. It has these sections:

* the active group
* the inactive groups
* all bookmarks by file
* dormant bookmarks, if there are any

The most common actions are buttons on each row, and the right-click menu has all of them.

![The tree view](resources/activity_bar.gif)

The status bar shows the active group and the number of its bookmarks.

![The status bar](resources/footer.gif)

## Export and Import

Export bookmarks to a file to share them, or to bring them to another computer, workspace or git worktree. Both commands are in the "…" menu of the "Active Group" section, and in the Command Palette.

* **Export:** choose the groups and folders, and whether to include the text of the bookmarked lines.
* **Import:** choose the groups. If it isn't clear which of your folders the bookmarks belong to, you are asked, and can also choose a subfolder. If groups with the same names exist already, you can merge, skip, replace or rename them. A summary is shown before anything is changed.

A bookmark is skipped if its group already has one on the same line with the same label. So importing the same file again after bookmarks have moved adds those a second time.

## Several Folders

Bookmarks belong to the workspace, and groups can contain bookmarks from all of its folders.

* **When you add a folder** to a window with a single one, or save a workspace to a file for the first time, VS Code switches to a new workspace with empty storage. The extension then offers to copy your bookmarks into it. The same goes for a folder that you delete and clone again: the extension offers to restore its bookmarks.
* **When you remove a folder** that has bookmarks, you can move them to another folder, export and delete them, or just delete them.

## Settings

* `labeledBookmarks.colors`: the colors to choose from, such as `[["red", "ff0000"], ["green", "00ff00"]]`
* `labeledBookmarks.unicodeMarkers`: the characters to choose from as icons, such as `[["look", "👀"], ["bug", "🐞"]]`. Of a longer text, only the first visible character is used
* `labeledBookmarks.defaultShape`: the icon shape of new groups
* `labeledBookmarks.overviewRulerLane`: where bookmarks are marked in the scrollbar
* `labeledBookmarks.lineEndLabelType`: how labels are shown at the end of the line
* `labeledBookmarks.confirmAddingMoreThan`: ask before adding more than this many bookmarks at once, which can happen by accident with several cursors. With 0, you are never asked
* `labeledBookmarks.storeLineText`: save the text of bookmarked lines, see [Privacy](#privacy)
* `labeledBookmarks.useGit`: use git to keep bookmarks on their lines

## Known Issues

* Some shortcuts are also default shortcuts of VS Code. If you need those, change either one in the Keyboard Shortcuts editor. At the time of writing, with VS Code 1.151, these are:
  * `ctrl+alt+j` and `ctrl+shift+alt+j` on macOS: join notebook cells
  * `ctrl+alt+n` on macOS: move the focus down in lists, as the down arrow does
  * `ctrl+alt+n` on Linux, if VS Code runs in a browser: new file
  * `ctrl+alt+m` and `ctrl+alt+l` on Linux and Windows, only in the separate Agents window: compare models, and toggle details
* On Windows, `ctrl+alt` is the same as `AltGr`, which types special characters on many keyboard layouts. If a shortcut gets in the way, change it in the Keyboard Shortcuts editor.
* If you delete a line and later paste an older copy of it, its deleted bookmark may come back.

## If You Find Bugs

Raise an issue on GitHub, and describe how to reproduce the problem reliably.
