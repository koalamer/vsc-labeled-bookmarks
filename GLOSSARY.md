# Labeled Bookmarks

A VS Code extension that marks lines of code with bookmarks, sorts them into groups, and keeps them on the right line as files change.

## Language

### Bookmarks and groups

**Bookmark**:
A mark on one line of one file, belonging to exactly one group.
_Avoid_: Marker, pin

**Label**:
The optional name a user gives to a bookmark.
_Avoid_: Title, bookmark name

**Line text**:
The text of the bookmarked line, saved with the bookmark. An uncertain or dormant bookmark keeps that of the line it lost.
_Avoid_: Content, snippet

**Present line text**:
The text of the line a bookmark is on now, as last seen. It differs from the line text only for an uncertain bookmark, and is never saved.
_Avoid_: Current text, uncertain line text

**Group**:
A named set of bookmarks that share one icon. A group can contain bookmarks from any folder of the workspace.
_Avoid_: Category, collection, list

**Active group**:
The one group that new bookmarks go into and that most commands work on. Every other group is an **inactive group**.
_Avoid_: Current group, selected group

**Bookmark list**:
All bookmarks and groups of a workspace, together with the folders they refer to.
_Avoid_: Store, database, collection

### Icons

**Icon**:
The picture shown beside a bookmarked line, made of a group's shape and color.
_Avoid_: Decoration, gutter image

**Stacked icon**:
The icon shown for a line that has more than one bookmark: two shapes, slightly offset.
_Avoid_: Multi icon, duplicate icon

**Shape**:
The form of an icon: either a **vector shape** (bookmark, circle, heart, label, star) or a **Unicode marker**.
_Avoid_: Icon type

**Unicode marker**:
A character, such as an emoji, used as a shape.
_Avoid_: Icon text, icon letter

### Where bookmarks live

**Workspace**:
What is open in one VS Code window: a single folder or several. It owns the bookmarks.
_Avoid_: Project, window

**Folder**:
One of the top-level folders open in a workspace. A folder that lies inside another open folder doesn't count as one.
_Avoid_: Root, project, directory

**Missing folder**:
A folder that has bookmarks in the bookmark list but is no longer part of the workspace.
_Avoid_: Removed folder, orphan

**Carry-over copy**:
A copy of the bookmarks of a single-folder or untitled workspace, kept so that they can be brought along when adding a second folder or saving the workspace to a file makes VS Code switch to a new workspace. It is also used when their own storage is lost or damaged.
_Avoid_: Extra copy, backup, export

### Keeping bookmarks in place

**Position**:
The file and line where a bookmark is now.
_Avoid_: Location, placement

**File version**:
One exact content of a file, no matter which commits or branches contain it.
_Avoid_: Revision, commit

**Placement**:
A record of where a bookmark was in one particular file version, or that its line was absent there.
_Avoid_: Position, location

**Confirmed placement**:
A placement the user set by adding or moving the bookmark, or by confirming its position. A placement that was calculated instead is a **derived placement**.
_Avoid_: Manual placement, guessed placement

**Placement history**:
The limited list of placements that belongs to one bookmark.
_Avoid_: Location history, commit history

**Tracking data**:
Everything saved only to keep bookmarks in place: placement histories and file versions. Losing it never loses a bookmark.
_Avoid_: Cache, metadata

**Placed bookmark**:
A bookmark that has a position. The opposite of a dormant bookmark.
_Avoid_: Active bookmark, live bookmark

**Uncertain bookmark**:
A placed bookmark whose position is a best guess, because a change to the file couldn't be followed exactly.
_Avoid_: Drifted, broken or failed bookmark

**Dormant bookmark**:
A bookmark without a position, because its file is gone or an outside change removed its line. It is kept in case the file or line comes back.
_Avoid_: Broken, lost, failed or inactive bookmark

**Line edit**:
A replacement of a range of lines in a file by other lines. The common form that every change to a file is translated into.
_Avoid_: Diff, hunk, patch

**Outside change**:
A change to a file that was not typed or pasted in the editor, for example by git or another program.
_Avoid_: External change, offline change

### Moving around and sharing

**Navigation scope**:
The set of bookmarks that a next or previous command steps through: those of the active group or of all groups, in every file or only the current one.
_Avoid_: Mode, filter

**Export**:
A file with chosen bookmarks and groups, made to be shared or moved to another workspace.
_Avoid_: Backup, dump

**Import**:
Adding the bookmarks of an export to the bookmark list.
_Avoid_: Restore, load

**Folder mapping**:
The choice of which folder or subfolder of the workspace an export's folder corresponds to.
_Avoid_: Folder remapping, path translation

**Migration**:
Taking over the bookmarks saved by version 1.x of the extension.
_Avoid_: Import, upgrade
