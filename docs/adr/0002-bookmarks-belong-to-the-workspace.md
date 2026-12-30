# Bookmarks belong to the workspace, not to a folder

Bookmarks are saved only in the storage VS Code gives the extension for each workspace, outside the user's project (see [ADR 0010](0010-save-to-files-in-the-extensions-private-folder.md)). A bookmark file inside one of the user's folders would survive workspace changes and could be shared, but it could also be committed by accident and confuse other users of the repository. Sharing is done through export and import instead.

## Consequences

- Two git worktrees have separate bookmarks.
- When a folder leaves the workspace, the user is asked what to do with its bookmarks: move them to another folder, export and delete them, or delete them.
- Adding a second folder, or saving an untitled workspace to a file, makes VS Code switch to empty storage, which needs [ADR 0003](0003-carry-over-copy-in-global-storage.md).
