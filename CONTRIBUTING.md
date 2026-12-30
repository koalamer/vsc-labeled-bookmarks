# Contributing

How to set up, run, test and package the extension.

## Setup

You need [Node.js](https://nodejs.org) 22 and git. The Node version is in `.nvmrc`, so with [nvm](https://github.com/nvm-sh/nvm):

```bash
nvm install       # installs and selects the right version
npm ci            # installs the dependencies
npm run compile   # compiles src/ into out/
```

All dependencies are development tools. The published extension has none, and should stay that way.

Some are held back on purpose:
- `@types/vscode` and `@types/node`, to notice when something needs more than VS Code 1.97, which has Node 20.
- TypeScript 5.9, as `typescript-eslint` 8.79 doesn't support TypeScript 7.
- `@vscode/test-electron` 3, as version 4 needs Node 24.5.
- `overrides` in `package.json`: Mocha 12 asks for vulnerable versions of `glob` and `minimatch`. Remove them once Mocha is updated. Mocha 11 has vulnerable dependencies too.

## Running

Press `F5` in VS Code. This compiles the code, keeps watching for changes, and opens a second window with the extension loaded. After changing something, reload that window with `Ctrl+R` (`Cmd+R` on macOS).

## Testing

| Command | What it does |
|---|---|
| `npm run lint` | Checks the code style |
| `npm run test:core` | Fast tests that don't need VS Code. They need git, and make temporary repositories. |
| `npm test` | Compiles, runs lint, and then the tests in a real VS Code window. Downloads VS Code the first time. |

**Window tests**
- Leave the window in front while they run: undo, cut and paste only work with the keyboard focus. Only `extension` and `edit_events` need it. The other files can run at the same time as each other, but run those two alone.
- `TEST_FILE=file_checks npm test` runs only the test files with this in their name.
- `VSCODE_VERSION=1.97.0 npm test` uses another version of VS Code. Test with 1.97.0, the oldest supported version, before a release.
- They need the workspace that `npm test` makes, so start them from there and not with the launch configuration "Extension Tests".

**Random edits:** one of the fast tests makes random edits. If it fails, repeat it with the number in the message: `SEED=123 npm run test:core`. `ROUNDS=40000` makes it run longer.

**On GitHub,** [tests.yml](.github/workflows/tests.yml) runs everything on Linux, Windows and macOS, in VS Code 1.97.0 and the latest version. It runs for pull requests, and for pushes to `main` and `rewrite/` branches. Please run the tests yourself before opening a pull request, too.

## Where things are

| Path | Contents |
|---|---|
| `src/core/` | Bookmarks, tracking, data format and so on. Must not use the VS Code API, so that it can be tested without a window. |
| `src/storage/` | Saving and loading |
| `src/git/` | Running git, and following lines through its history |
| `src/ui/` | Commands, tree view, popups, icons in the editor, settings |
| `src/extension.ts` | Creates all parts and connects them |
| `src/test/` | Tests. Those in `suite/` run in a VS Code window. |
| `resources/` | Icons, and the pictures of the README |

- [GLOSSARY.md](GLOSSARY.md) has the names to use in code, documents and the user interface.
- [docs/adr/](docs/adr/) has the important decisions and their reasons.
- [docs/design.md](docs/design.md) has the rules of how the extension behaves, what was rejected, and the known limits.
- [docs/vscode-behavior.md](docs/vscode-behavior.md) has what VS Code and git were seen to do.
- [AGENTS.md](AGENTS.md) is a short summary for AI agents. `CLAUDE.md` only refers to it.
- After changing a shape in `src/core/icons.ts`, run `npm run icon-font` to update `resources/icons.ttf`.

## Packaging

```bash
npx @vscode/vsce package --pre-release   # a pre-release
npx @vscode/vsce package                 # a release
```

This makes a file such as `labeled-bookmarks-1.99.0.vsix`. To try it, choose "Install from VSIX…" in the "…" menu of the Extensions view.

Check that nothing unwanted is in the package with `npx @vscode/vsce ls`. Files to leave out are listed in `.vscodeignore`.

## Publishing

For the maintainer:

1. Run all tests, also in VS Code 1.97.0, and check that they pass on GitHub.
2. Set the version with `npm version 2.0.0 --no-git-tag-version`, and update [CHANGELOG.md](CHANGELOG.md).
3. Make the package, see above.
4. Upload it on the [publisher management page](https://marketplace.visualstudio.com/manage).

**Versions**
- The marketplace accepts only numbers such as `2.0.0`, without endings like `-beta`, and each one only once.
- VS Code updates users to the highest version available to them, so a pre-release needs a lower number than the release it leads to. The pre-releases of 2.0.0 are 1.99.x.
- Don't forget `--pre-release` for those. It is stored in the package, and without it every user gets the update.

The extension's name and publisher must never change, as VS Code keeps the bookmarks of users under them.

### Before 2.0.0 is released

- [ ] Try by hand: export and import with the system's file dialogs, saving an untitled workspace, remote windows, and Windows and macOS if possible. Riskiest on Windows are paths, line endings, finding git, and `ctrl+alt` shortcuts.
- [ ] Publish 1.99.x as a pre-release, and wait about two weeks without serious problems.
- [ ] Push to GitHub, and look at the first test run on Windows and macOS. The pictures in the README are loaded from there, so the marketplace shows the old ones until then.
- [ ] Set the date in the changelog.

Upgrading from 1.1.11 to 1.99.0 was tried on Linux, and took over bookmarks, labels, groups and the active group.
