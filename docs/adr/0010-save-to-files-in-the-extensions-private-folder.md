# Save bookmarks to files in the extension's private workspace folder

VS Code offers extensions a key-value store (`workspaceState`) and a private folder for each workspace (`storageUri`), both outside the user's project. We save JSON files in the private folder. Tests showed that `workspaceState` cancels every write made while the window closes, so grouped saves would lose the last changes. It is also meant for small data: VS Code logs a warning above 512 KB, which placement history can exceed.

Bookmarks and groups are in one file, tracking data (placement history and file versions) in another, so that damaged tracking data never costs a bookmark.

## Considered Options

- **`workspaceState`, saving every change at once:** no loss at shutdown, but it rewrites everything on each keystroke that moves a bookmark, and the size problem remains.

## Consequences

- The extension has to protect the files itself: it keeps a spare copy, written after the file itself, and sets a damaged file aside instead of deleting it.
- The final save must use a direct file write, not `workspaceState`.
- In remote windows (SSH, WSL, dev containers) the private folder is on the remote machine, while `workspaceState` is on the user's own. So that a rebuilt container doesn't lose the bookmarks, a copy of the bookmark file, without tracking data, is also kept in `workspaceState` and used only if the files are missing.
