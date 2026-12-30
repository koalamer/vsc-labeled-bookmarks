# Bookmarks belong to the workspace, not to a folder

Bookmarks are saved only in VS Code's workspace storage. A bookmark file inside a folder would survive workspace changes and could be shared, but it could also be committed by accident and confuse other users of the repository. Sharing is done through export and import instead.

## Consequences

- Two git worktrees have separate bookmarks.
- When a folder leaves the workspace, its bookmarks are deleted, after offering to export them.
- Adding a second folder makes VS Code switch to empty storage, which needs [ADR 0003](0003-carry-over-copy-in-global-storage.md).
