# No file access outside the workspace folders

Saved data can be changed by other programs, and an import can come from anyone, so a path in either could point anywhere. The extension therefore works only with files inside the workspace's folders, and saves paths relative to a folder. As a result, files outside every folder can't be bookmarked, which 1.x allowed.

The only exceptions are files the user picks for export and import, the extension's own [saved data](0010-save-to-files-in-the-extensions-private-folder.md) and [carry-over copy](0003-carry-over-copy-in-global-storage.md), and git reading its own repository data.
