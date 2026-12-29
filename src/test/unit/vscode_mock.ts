/* eslint-disable @typescript-eslint/naming-convention */
// Minimal stand-in for the 'vscode' module, so that the extension's logic can be
// tested in plain node. Load it with `mocha -r` before anything that imports 'vscode'.
const nodeModule = require('module');

export class Position {
    constructor(public line: number, public character: number) { }
}

export class Range {
    public start: Position;
    public end: Position;

    constructor(startLine: number | Position, startCharacter: number | Position, endLine?: number, endCharacter?: number) {
        if (startLine instanceof Position) {
            this.start = startLine;
            this.end = startCharacter as Position;
        } else {
            this.start = new Position(startLine, startCharacter as number);
            this.end = new Position(endLine as number, endCharacter as number);
        }
    }
}

export class FakeDecoration {
    public isDisposed = false;
    public dispose() {
        this.isDisposed = true;
    }
}

export class FakeEditor {
    public selection: any = undefined;
    public reveals: Array<{ range: Range, revealType: number | undefined }> = [];
    public decorations: Map<FakeDecoration, Array<Range>> = new Map();

    constructor(public document: any) { }

    public setDecorations(decoration: FakeDecoration, ranges: Array<Range>) {
        if (decoration.isDisposed) {
            throw new Error("setDecorations was called with a disposed decoration");
        }
        this.decorations.set(decoration, ranges);
    }

    public revealRange(range: Range, revealType?: number) {
        this.reveals.push({ range, revealType });
    }

    public getDecoratedLines(): Array<number> {
        let lines = new Array<number>();
        for (let [decoration, ranges] of this.decorations) {
            if (!decoration.isDisposed) {
                ranges.forEach(range => lines.push(range.start.line));
            }
        }
        return lines.sort((a, b) => a - b);
    }
}

export const createdDecorations: Array<FakeDecoration> = [];

export function makeUri(fsPath: string, scheme: string = 'file'): any {
    return { fsPath, scheme, path: fsPath };
}

export function makeDocument(fsPath: string, lines: Array<string>, scheme: string = 'file'): any {
    return {
        uri: makeUri(fsPath, scheme),
        lineCount: lines.length,
        lineAt: (line: number) => {
            if (line < 0 || line >= lines.length) {
                throw new Error("Illegal value for `line`");
            }
            return { text: lines[line], range: new Range(line, 0, line, lines[line].length) };
        },
        // single line ranges are enough for what the extension does
        getText: (range: Range) => (lines[range.start.line] ?? "").substring(range.start.character, range.end.character),
    };
}

export const mock = {
    Position,
    Range,
    Selection: Range,
    Uri: {
        file: (fsPath: string) => makeUri(fsPath),
        joinPath: (uri: any, ...parts: Array<string>) => makeUri([uri.fsPath, ...parts].join('/')),
    },
    OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
    TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
    DecorationRangeBehavior: { ClosedClosed: 1 },
    StatusBarAlignment: { Left: 1 },
    FileType: { File: 1, Directory: 2 },
    ThemeColor: class { },
    window: {
        visibleTextEditors: [] as Array<FakeEditor>,
        activeTextEditor: undefined as FakeEditor | undefined,
        createTextEditorDecorationType: () => {
            let decoration = new FakeDecoration();
            createdDecorations.push(decoration);
            return decoration;
        },
        createStatusBarItem: () => ({ show: () => { } }),
        showErrorMessage: (message: string) => { throw new Error(message); },
        showWarningMessage: (message: string) => { throw new Error(message); },
        showInformationMessage: () => { },
        showTextDocument: async (): Promise<any> => mock.window.activeTextEditor,
    },
    workspace: {
        directories: new Set<string>(),
        getConfiguration: () => ({ has: () => false, get: () => undefined }),
        fs: {
            stat: async (uri: any) => ({ size: 1, type: mock.workspace.directories.has(uri.fsPath) ? 2 : 1 }),
            writeFile: async () => { },
        },
    },
};

const originalLoad = nodeModule._load;
nodeModule._load = function (request: string, ...rest: Array<any>) {
    return request === 'vscode' ? mock : originalLoad.call(this, request, ...rest);
};
