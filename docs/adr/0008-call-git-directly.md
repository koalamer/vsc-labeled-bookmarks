# Call git directly instead of through VS Code's git extension

Following bookmarks needs exact comparisons between two file versions, renames, and the blob id of unsaved text. The git extension's `diffBetween` compares against the common ancestor instead of the given commit, and can't report renames when given a path. So we run the git program ourselves, using the git extension only to find it.

## Consequences

- A repository's own settings can make git run other programs. Git is used only in trusted workspaces, with external diff tools turned off, and only with read-only commands.
- If the git extension is disabled, git is not used. Searching for the program ourselves could start a `git.exe` from the opened project on Windows.
- Git stays optional: without it, bookmarks are placed by their line text ([ADR 0004](0004-translate-every-change-into-line-edits.md)).
