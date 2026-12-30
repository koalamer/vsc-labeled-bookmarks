# Labeled Bookmarks: notes for agents

A VS Code extension for bookmarks in groups, which stay on their lines when files change. Version 2 is a rewrite of 1.x under the same extension id.

## Where to look

| Read | Before |
|---|---|
| [CONTRIBUTING.md](CONTRIBUTING.md) | running, testing, packaging or publishing. Also has the map of the source folders. |
| [GLOSSARY.md](GLOSSARY.md) | naming anything in code, documents or the user interface |
| [docs/design.md](docs/design.md) | changing behaviour. Has the rules, what was rejected, and the known limits. |
| [docs/vscode-behavior.md](docs/vscode-behavior.md) | touching edit events, storage, folders, icons or git. Has what VS Code and git were seen to do. |
| [docs/adr/](docs/adr/) | questioning a basic decision. Add new ones that are hard to reverse. |

## Rules that are easy to break

- `src/core/` must not import `vscode` (lint checks this). `src/storage/` and `src/git/` don't either, so that their tests need no window.
- Only `BookmarkList` changes bookmarks and groups. Wrap what belongs to one action in `list.change(cause, …)`, so that it is reported once. The cause matters: `user` positions count as confirmed, `import` ones are checked against the files, and `tracking` is saved with a delay.
- Call `EditEvents.flush()` before using or changing positions, also after waiting for a popup. Commands do it once at their start.
- Anything can change while a popup is open or a file is read. Look bookmarks and groups up again by id afterwards.
- Never read a file without `WorkspaceFolders.checkFile`, and get locations only from `WorkspaceFolders`. Nothing outside the open folders may be read, or be revealed in a message.
- Saved data and imports are untrusted. Check them in `src/core/data_format.ts`.
- Run git only through `src/git/git.ts`: read-only commands, only in trusted workspaces, ids checked before use.
- Never lose bookmarks silently. Unsure positions become uncertain, lost lines dormant.
- Don't log line text, labels or paths. No network access, no runtime dependencies.
- The oldest supported version is VS Code 1.97, with Node 20. `@types/vscode` and `@types/node` are held back to match.
- The extension's name and publisher must never change, or users lose their bookmarks.

## Working here

- Run `npm run lint` and `npm run test:core` after each change, and `npm test` before calling something done. The window tests need the keyboard focus, see CONTRIBUTING.md.
- Ask the owner before each commit. Don't push or publish.
- Update `docs/design.md` when behaviour changes, and the README and changelog when users notice it.
