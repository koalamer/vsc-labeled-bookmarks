# Translate every file change into line edits

Bookmarks have to follow typing, git operations and changes by other programs. All of these are translated into the same list of line edits, handled by one piece of bookmark logic. For outside changes, the edits come from git. Where git can't help, there are no line edits, and the bookmark is placed by a best-effort search for its saved line text.

Most bookmarked files are expected to be source code in git, so the less reliable fallback is acceptable for the rest.

After an outside change, a bookmark is placed by the first step that applies:

1. The file is open, and the bookmark is outside the block of lines that VS Code reports as replaced: shift it.
2. Compare versions with git. For a bookmark on an uncommitted line, use its saved distance from the last committed line above it.
3. Search for the saved line text, only inside the replaced or added block if that is known, and take the match nearest to the expected line. If there are several matches, mark the bookmark as uncertain.
4. Keep the bookmark at the expected line and mark it as uncertain.

## Considered Options

- **Keep the old text of open files in memory:** would make step 2 exact without git. Rejected as too costly for large files, for little gain.
- **Save a hash of every line of each bookmarked file:** would make outside changes exact without git too. Rejected, because it makes up a large part of the saved data (about 11 KB per 1000 lines), can reveal short lines, and only helps in rare cases.

## Consequences

- For a file that isn't open, an outside change is noticed only at start-up, when the file is opened or jumped to, or when the user refreshes, so the tree view can show old line numbers until then.
- Outside changes to untracked files, to lines never committed, in untrusted workspaces and in projects without git are followed less reliably.
