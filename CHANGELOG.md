# Change Log

All notable changes to the "vsc-labeled-bookmarks" extension will be documented in this file.

## [1.99.1] - Unreleased

A pre-release of 2.0.0. Changes since 1.99.0:

### New

- You are asked before more than 20 bookmarks are added at once. The setting `labeledBookmarks.confirmAddingMoreThan` changes the number, or turns this off

### Changed

- A workspace can have at most 5000 bookmarks and 500 groups. If you have more already, you keep them all
- Imports and exports can have at most 5000 bookmarks, 500 groups and 1000 folders. Larger exports made with 1.99.0 can't be imported any more

### Security

- An import with very many groups or folders could freeze VS Code
- If a bookmarked file was replaced by a link that leads out of the open folders, the text of a line in it could be saved
- Whether a file outside of the open folders exists could be told from bookmarks behind such a link, and git could run there in trusted workspaces
- Bookmarks of special files such as named pipes could block VS Code from reading files
- On Windows, links to network shares are no longer followed, unless an open folder is on the same share
- Characters that can make names and paths look different are shown as �

## [1.99.0] - 2026-12-31

The first pre-release of 2.0.0, a complete rewrite. Your bookmarks are taken over from 1.x, and the old data is kept, so that you can go back.

### New

- Bookmarks stay on their lines when files change outside the editor, for example when switching git branches. This uses git if it is available, and the text of the line otherwise
- Bookmarks whose position isn't certain have a question mark on their icon, and can be confirmed or moved to the cursor in the tree view
- Bookmarks whose file or line is gone are kept as "dormant", and come back when it does
- Undo, and cut and paste, bring bookmarks back
- Export and import of bookmarks
- Next and previous bookmark within the current file, for the active group (`ctrl+shift+alt+k` and `j`) or all groups (`shift+alt+b k` and `j`)
- Support for workspaces with several folders. When you add or remove a folder, you can take the bookmarks along
- When a folder was deleted and cloned again, you can restore its bookmarks
- A stacked icon for lines with several bookmarks
- "Other character…" when choosing the shape of a group's icon, to use any character without adding it to the settings
- Right-click menu in the tree view, with new actions such as "Move to Group"
- New bookmark icon with tighter corners, an own icon in the Activity Bar, and group icons in lists and the status bar
- The status bar shows when icons are hidden
- Settings to not save the text of bookmarked lines, and to not use git

### Changed

- VS Code 1.97 or later is needed
- Shortcuts that began with `ctrl+alt+b` now begin with `shift+alt+b`, as VS Code uses the old one for the Secondary Side Bar. Shortcuts you changed yourself stay as they are
- Only files inside an open folder can be bookmarked, and links that lead out of it don't count. Bookmarks of other files are not taken over from 1.x
- Deleting a file no longer deletes its bookmarks, they become dormant
- With several cursors, adding and removing treats all lines together, also for labeled bookmarks
- One-character labels are no longer unique, and work like all others
- Icons no longer show the letter of groups with a one-character name
- Next and previous open files in the preview tab
- If a line has several bookmarks of the active group, all their labels are shown
- Short colors such as `#f00` work in the settings, and colors with an invalid length are shown in grey
- If an entry of `labeledBookmarks.unicodeMarkers` isn't a single character, a message asks you to correct it

### Removed

- "Clear failed jump flags", which is no longer needed

## [1.1.12] - Not released

These fixes are part of 2.0.0.

- Navigating to a bookmark scrolls its line to the center of the editor
- Fix some bookmarks remaining after their file is deleted
- Remove bookmarks when the folder containing their file is deleted
- Fix renaming a folder affecting the bookmarks of folders with a similar name
- Fix navigation order after renaming files
- Fix bookmarks getting misplaced or not updated on some multi cursor edits
- Fix bookmarks getting moved by changes in the git version of a file, for example in a diff view
- Clean up line decorations that are no longer used

## [1.1.11] - 2022-07-11

- Fix gutter icons that disappeared after latest VSCode rollout

## [1.1.10] - 2021-09-26

- Split the 'By Group' tree view into active and inactive group views

## [1.1.9] - 2021-07-11

- More tree view fine tuning

## [1.1.8] - 2021-07-06

- Modified the tree view reveal logic a bit

## [1.1.7] - 2021-07-03

- Added group name and bookmark label modification action to the tree view
- Added operation to move bookmarks from the active group into another group

## [1.1.6] - 2021-06-12

- Added untrusted workspace support declaration

## [1.1.5] - 2021-06-05

- Fix gutter icon remaining when labeled bookmark is untoggled

## [1.1.4] - 2021-05-30

- Refactor tree view for better initialization

## [1.1.3] - 2021-05-28

- Fix decoration refresh bugs even more

## [1.1.2] - 2021-05-27

- Fix decoration refresh bugs

## [1.1.1] - 2021-05-22

- Add delete actions to tree view

## [1.1.0] - 2012-05-21

- Add tree view to activity bar

## [1.0.2] - 2012-05-06

- Spellcheck readme

## [1.0.1] - 2021-05-04

- Fix warning when there is no active view to navigate back to after the navigation quick pick is closed

## [1.0.0] - 2021-05-01

- Initial release
