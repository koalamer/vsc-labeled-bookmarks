# The outermost open folder owns a bookmark

When a folder and one of its subfolders are both open in a workspace, VS Code shows a file in both trees but opens the same document, so nothing tells which tree the user meant. VS Code's own API assigns the file to the inner folder. We assign its bookmarks to the outermost open folder instead and don't treat the inner one as a folder of its own, so opening or closing the inner folder changes nothing.

## Consequences

- `getWorkspaceFolder` returns the inner folder, so it can't be used to find a bookmark's folder.
- If the outer folder is removed and the inner one stays, bookmarks inside the inner folder move to it. If an outer folder is added later, it takes over the inner folder's bookmarks. Both happen without asking, and saved paths are rewritten.
- An export made with the outer folder has paths that start there. Importing it where only the inner folder is open needs a folder mapping that can point to a subfolder.
