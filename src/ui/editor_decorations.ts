import * as vscode from 'vscode';
import { BookmarkList } from '../core/bookmark_list';
import { iconSvg, IconVariant, stackedIconSvg, svgToDataUri } from '../core/icons';
import { Bookmark, Group, visibleText } from '../core/model';
import { WorkspaceFolders } from '../workspace_folders';
import { Settings } from './settings';
import { ViewState } from './view_state';

const maxUnusedTypes = 50;
const inactiveAlpha = '33';

interface LineLook {
    readonly line: number;
    readonly icon: string;
    readonly rulerColor: string;
    readonly label: string;
    readonly labelColor: string;
}

interface Applied {
    readonly keys: ReadonlySet<string>;
    readonly fingerprint: string;
}

// Shows icons and labels beside bookmarked lines. There is one decoration type per icon,
// and the labels are set for each line.
export class EditorDecorations {
    private readonly types = new Map<string, vscode.TextEditorDecorationType>();
    private applied = new WeakMap<vscode.TextEditor, Applied>();
    private readonly subscriptions: Array<{ dispose: () => void }>;

    constructor(
        private readonly list: BookmarkList,
        private readonly folders: WorkspaceFolders,
        private readonly settings: Settings,
        private readonly view: ViewState
    ) {
        this.subscriptions = [
            vscode.window.onDidChangeVisibleTextEditors(() => this.refresh()),
            list.onDidChange(change => this.refresh(change.positions.size > 0)),
            view.onDidChange(() => this.refresh()),
            settings.onDidChange(() => {
                this.disposeTypes();
                this.refresh();
            }),
        ];
        this.refresh();
    }

    public dispose() {
        this.subscriptions.forEach(subscription => subscription.dispose());
        this.disposeTypes();
    }

    // VS Code moves decorations while lines are edited, and not always as the bookmarks do.
    public linesChanged(document: vscode.TextDocument) {
        vscode.window.visibleTextEditors.filter(editor => editor.document === document)
            .forEach(editor => this.refreshEditor(editor, true));
    }

    private refresh(force: boolean = false) {
        vscode.window.visibleTextEditors.forEach(editor => this.refreshEditor(editor, force));
        this.disposeUnusedTypes();
    }

    private refreshEditor(editor: vscode.TextEditor, force: boolean) {
        let looks = this.getLooks(editor.document);
        let fingerprint = JSON.stringify(looks);
        let before = this.applied.get(editor);
        if (!force && before?.fingerprint === fingerprint || before === undefined && looks.length === 0) {
            return;
        }

        let options = new Map<string, Array<vscode.DecorationOptions>>();
        for (let look of looks) {
            let key = look.rulerColor + look.icon;
            if (!this.types.has(key)) {
                this.types.set(key, this.createType(look));
            }
            options.set(key, [...options.get(key) ?? [], {
                range: new vscode.Range(look.line, 0, look.line, 0),
                renderOptions: look.label === '' ? undefined : { after: this.labelOptions(look) },
            }]);
        }
        for (let key of new Set([...before?.keys ?? [], ...options.keys()])) {
            let type = this.types.get(key);
            if (type !== undefined) {
                editor.setDecorations(type, options.get(key) ?? []);
            }
        }
        this.applied.set(editor, { keys: new Set(options.keys()), fingerprint });
    }

    private getLooks(document: vscode.TextDocument): Array<LineLook> {
        let file = this.folders.locate(document.uri);
        let lines = new Map<number, Array<Bookmark>>();
        for (let bookmark of file === undefined ? [] : this.list.inFile(file)) {
            if (bookmark.state === 'placed' && this.view.isIconVisible(bookmark)) {
                lines.set(bookmark.line, [...lines.get(bookmark.line) ?? [], bookmark]);
            }
        }
        return [...lines].map(([line, bookmarks]) => this.getLook(line, bookmarks));
    }

    private getLook(line: number, bookmarks: ReadonlyArray<Bookmark>): LineLook {
        let isActive = (bookmark: Bookmark) => bookmark.group === this.list.activeGroup.id;
        let front = bookmarks.find(isActive) ?? bookmarks[0];
        let back = bookmarks.find(bookmark => bookmark !== front);

        let part = (bookmark: Bookmark): { icon: Group, variant: IconVariant } => ({
            icon: this.list.getGroup(bookmark.group) as Group, variant: isActive(bookmark) ? 'normal' : 'inactive'
        });
        let { icon, variant } = part(front);
        let uncertain = bookmarks.some(bookmark => bookmark.uncertain);
        return {
            line,
            icon: back === undefined ? iconSvg(icon, { variant, uncertain }) : stackedIconSvg(part(front), part(back), uncertain),
            rulerColor: '#' + (isActive(front) ? icon.color : icon.color.substring(0, 6) + inactiveAlpha),
            label: this.settings.values.labelStyle === 'none'
                ? ''
                : bookmarks.filter(isActive).flatMap(({ label }) => label === undefined ? [] : visibleText(label)).join(', '),
            labelColor: '#' + icon.color,
        };
    }

    private createType({ icon, rulerColor }: LineLook): vscode.TextEditorDecorationType {
        let { overviewRulerLane } = this.settings.values;
        return vscode.window.createTextEditorDecorationType({
            gutterIconPath: vscode.Uri.parse(svgToDataUri(icon)),
            gutterIconSize: 'contain',
            overviewRulerColor: overviewRulerLane === undefined ? undefined : rulerColor,
            overviewRulerLane,
            rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
            isWholeLine: true,
        });
    }

    private labelOptions({ label, labelColor }: LineLook): vscode.ThemableDecorationAttachmentRenderOptions {
        let options = { contentText: `\u2002${label}\u2002`, margin: '0px 0px 0px 10px' };
        return this.settings.values.labelStyle === 'inverse'
            ? { ...options, backgroundColor: labelColor, color: new vscode.ThemeColor('editor.background') }
            : { ...options, border: '1px solid ' + labelColor, color: labelColor };
    }

    private disposeTypes() {
        this.types.forEach(type => type.dispose());
        this.types.clear();
        this.applied = new WeakMap();
    }

    // Kept for a while, as switching between files would create the same ones again and again.
    private disposeUnusedTypes() {
        let used = new Set(vscode.window.visibleTextEditors.flatMap(editor => [...this.applied.get(editor)?.keys ?? []]));
        if (this.types.size - used.size <= maxUnusedTypes) {
            return;
        }
        for (let [key, type] of this.types) {
            if (!used.has(key)) {
                type.dispose();
                this.types.delete(key);
            }
        }
    }
}
