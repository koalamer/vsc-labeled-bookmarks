# Remember placements by file version and compare through the common ancestor

Each bookmark keeps up to 20 placements, identified by git's blob id as well as the commit. A blob id stays the same across the commits, branches and rebases that share a file's content, so returning to a known version needs no comparison. For an unknown version, the comparison goes through the nearest ancestor or the common ancestor, and compares sibling branches directly only if the line is absent from the ancestor.

Only committed versions are remembered, plus the latest saved uncommitted one. Otherwise a few minutes of saving would push out the placements from other branches.

## Considered Options

- **Separate bookmarks per branch:** rejected as too complex.
- **Groups linked to a branch,** activated on checkout: rejected. Groups are independent of branches, and placement history alone handles them.
- **Always compare the two versions directly:** rejected as the first choice. In a test where one branch changed the line and the other its neighbours, the direct comparison was ambiguous and the common ancestor gave the exact line.
