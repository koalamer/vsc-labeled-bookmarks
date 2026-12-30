# Keep bookmarks as dormant when their line or file disappears

Switching branches can remove a bookmarked line that returns with the next switch, and a comparison can't tell whether it will. So such a bookmark becomes dormant instead of being deleted. A bookmark becomes dormant only if git shows that its line was removed, VS Code reports that its block was replaced by nothing, the file is too short to have the line, or the file is gone. If the line just can't be found, the bookmark stays and is marked as uncertain. Dormant bookmarks never expire: the user clears them with a command. Deleting the line by hand in the editor still deletes the bookmark, apart from undo and cut/paste.

Deleting a file in VS Code, or moving it out of all open folders, also makes its bookmarks dormant, unlike in 1.x, which deleted them. The deletion can be undone, and git can restore the file.
