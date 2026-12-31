import * as vscode from 'vscode';
import { checkMarker, firstMarker } from '../core/bookmark_list';
import { GroupIcon, parseColor, Shape, vectorShapes } from '../core/model';

const section = 'labeledBookmarks';
const defaultColor = '00ddddff';
const defaultConfirmCount = 20;

export type LabelStyle = 'none' | 'bordered' | 'inverse';

export interface NamedValue {
    readonly name: string;
    readonly value: string;
}

export interface SettingValues {
    readonly colors: ReadonlyArray<NamedValue>; // never empty
    readonly unicodeMarkers: ReadonlyArray<NamedValue>; // each a single character
    readonly unfitMarkers: ReadonlyArray<string>; // names of those that were shortened or left out
    readonly defaultShape: Shape;
    readonly overviewRulerLane: vscode.OverviewRulerLane | undefined;
    readonly labelStyle: LabelStyle;
    readonly confirmAddingMoreThan: number; // 0: never ask
    readonly storeLineText: boolean;
    readonly useGit: boolean;
}

export class Settings {
    public values = readSettings();
    private readonly emitter = new vscode.EventEmitter<SettingValues>();
    // Gives the values from before the change.
    public readonly onDidChange = this.emitter.event;
    private readonly subscription = vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration(section)) {
            let before = this.values;
            this.values = readSettings();
            this.emitter.fire(before);
        }
    });

    public dispose() {
        this.subscription.dispose();
        this.emitter.dispose();
    }

    // The icon for a new group: the default shape, in the color that is used the least.
    public newGroupIcon(groups: ReadonlyArray<GroupIcon>): GroupIcon {
        let uses = (color: string) => groups.filter(group => group.color === color).length;
        let color = this.values.colors.map(({ value }) => value).reduce(
            (best, candidate) => uses(candidate) < uses(best) ? candidate : best
        );
        return { shape: this.values.defaultShape, color, unicodeMarker: '' };
    }

    public get defaultGroup(): { name: string } & GroupIcon {
        return { name: 'default', ...this.newGroupIcon([]) };
    }

    // Which file has the settings of this workspace. Undefined if there is no workspace, or if it isn't trusted,
    // as VS Code then ignores its value for storeLineText.
    public get workspaceSettings(): 'project' | 'workspace file' | 'untitled' | undefined {
        let { isTrusted, workspaceFile, workspaceFolders = [] } = vscode.workspace;
        if (!isTrusted || workspaceFile === undefined && workspaceFolders.length === 0) {
            return undefined;
        }
        if (workspaceFile === undefined) {
            return 'project';
        }
        return workspaceFile.scheme === 'untitled' ? 'untitled' : 'workspace file';
    }

    // Fails if VS Code can't change the settings.
    public async allowLineText(where: 'workspace' | 'everywhere') {
        let configuration = vscode.workspace.getConfiguration(section);
        if (where === 'workspace') {
            await configuration.update('storeLineText', true, vscode.ConfigurationTarget.Workspace);
            return;
        }
        await configuration.update('storeLineText', true, vscode.ConfigurationTarget.Global);
        // it would win over the user's
        if (configuration.inspect('storeLineText')?.workspaceValue !== undefined) {
            await configuration.update('storeLineText', undefined, vscode.ConfigurationTarget.Workspace);
        }
    }
}

function readSettings(): SettingValues {
    let configuration = vscode.workspace.getConfiguration(section);
    let colors = readPairs(configuration.get('colors')).map(({ name, value }) => ({ name, value: parseColor(value) }));
    let markers = readPairs(configuration.get('unicodeMarkers'));
    let lanes: { [name: string]: vscode.OverviewRulerLane | undefined } = {
        center: vscode.OverviewRulerLane.Center,
        full: vscode.OverviewRulerLane.Full,
        left: vscode.OverviewRulerLane.Left,
        right: vscode.OverviewRulerLane.Right,
    };
    let confirmCount = configuration.get<unknown>('confirmAddingMoreThan');
    let labelStyle = configuration.get<unknown>('lineEndLabelType');
    return {
        colors: colors.length > 0 ? colors : [{ name: 'teal', value: defaultColor }],
        unicodeMarkers: markers.flatMap(({ name, value }) => {
            let marker = firstMarker(value);
            return marker === undefined ? [] : [{ name, value: marker }];
        }),
        unfitMarkers: markers.filter(({ value }) => checkMarker(value) !== undefined).map(({ name }) => name),
        defaultShape: vectorShapes.find(shape => shape === configuration.get('defaultShape')) ?? 'bookmark',
        overviewRulerLane: lanes[configuration.get<string>('overviewRulerLane') ?? 'center'],
        labelStyle: labelStyle === 'none' || labelStyle === 'inverse' ? labelStyle : 'bordered',
        confirmAddingMoreThan: typeof confirmCount === 'number' && confirmCount >= 0 ? confirmCount : defaultConfirmCount,
        storeLineText: configuration.get('storeLineText') !== false,
        useGit: configuration.get('useGit') !== false,
    };
}

// Entries that are not a pair of texts are left out.
function readPairs(value: unknown): Array<NamedValue> {
    return Array.isArray(value)
        ? value.flatMap(entry =>
            Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string'
                ? [{ name: entry[0], value: entry[1] }]
                : []
        )
        : [];
}
