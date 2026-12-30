# Translate every file change into line edits

Bookmarks have to follow typing, git operations and changes by other programs. All of these are translated into the same list of line edits, handled by one piece of bookmark logic. For outside changes, the edits come from git where possible, and otherwise from comparing saved line hashes.

Neither source is enough alone: git doesn't know uncommitted text or projects without a repository, and hashes only know the last version seen.

## Consequences

- For a file that isn't open, an outside change is noticed only when the file is next opened, so the tree view can show old line numbers until then.
- A hash of every line is stored for each bookmarked file. The hashes use a secret key per workspace and are never exported.
