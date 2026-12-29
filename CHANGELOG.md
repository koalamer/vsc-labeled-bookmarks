# Change Log

All notable changes to the "vsc-labeled-bookmarks" extension will be documented in this file.

## [1.1.12] - 2026-12-29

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
