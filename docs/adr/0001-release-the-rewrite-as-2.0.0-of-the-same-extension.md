# Release the rewrite as 2.0.0 of the same extension

VS Code stores an extension's data under its extension id, and no other extension can read it through the API. To take over existing users' bookmarks, the rewrite is published as version 2.0.0 with the same name and publisher, not as a new extension.

## Consequences

- The extension name and publisher must never change.
- Migration leaves the 1.x data untouched, so that users can go back to 1.x. It is deleted only by a separate command.
