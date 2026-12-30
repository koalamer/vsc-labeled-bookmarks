# Keep bookmarks as dormant when an outside change removes their line

Switching branches can remove a bookmarked line that returns with the next switch, and a comparison can't tell whether it will. So such a bookmark becomes dormant instead of being deleted. Dormant bookmarks never expire: the user clears them with a command. Deleting the line by hand in the editor still deletes the bookmark, apart from undo and cut/paste.
