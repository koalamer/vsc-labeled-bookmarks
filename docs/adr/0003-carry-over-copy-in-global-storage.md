# Keep a carry-over copy in global storage

When a second folder is added to a single-folder window, VS Code restarts extensions in a new workspace with empty storage, gives no warning beforehand, and offers no way to read the earlier storage. So single-folder workspaces also save a copy of their bookmarks in the extension's global storage folder on every save, and the new workspace offers to take it over.

Saving an untitled workspace to a file also gives it new, empty storage. So untitled workspaces save a copy too, which is offered to a new workspace with exactly the same folders.

VS Code also gives a folder new, empty storage if it was deleted and created again, for example by cloning it. The copy is found by the folder's location only, so it is offered then too. It is also used if the bookmark file and its spare copy are both damaged.

## Considered Options

- **Do nothing:** the user's bookmarks seem to vanish, as they do in 1.x.
- **Hold back saving in the new workspace until the user answers:** rejected. Its storage is separate, so saving can't harm the earlier bookmarks, while bookmarks kept only in memory would be lost at the next restart.

## Consequences

- A copy is deleted when its folder or untitled workspace hasn't been opened for 90 days. The bookmarks themselves are saved separately, and opening the folder again creates a new copy.
- Line text is saved in a second place. Deleting bookmarks, turning off line text and deleting old data must update it too.
- When a folder was created again, its new storage would overwrite the only copy left. So the copy is renamed before anything is saved, and kept under that name until the user has answered.
- After taking over the copy of another workspace, the two sets of bookmarks are independent.
