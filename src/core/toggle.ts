import { BookmarkList, cleanLabel } from './bookmark_list';
import { Bookmark, cleanText, FileRef } from './model';

export type TogglePlan =
    | { readonly action: 'add', readonly lines: ReadonlyArray<number> }
    | { readonly action: 'remove', readonly bookmarks: ReadonlyArray<Bookmark> }
    // a line has several bookmarks, so the user has to say which ones to remove
    | { readonly action: 'choose', readonly bookmarks: ReadonlyArray<Bookmark> };

// All lines are treated together, and only bookmarks of the group count.
export function planToggle(list: BookmarkList, file: FileRef, lines: Iterable<number>, group: string): TogglePlan {
    let onLines = [...new Set(lines)].sort((a, b) => a - b).map(line => ({
        line, bookmarks: list.onLine(file, line).filter(bookmark => bookmark.group === group)
    }));
    let free = onLines.filter(({ bookmarks }) => bookmarks.length === 0);
    if (free.length > 0) {
        return { action: 'add', lines: free.map(({ line }) => line) };
    }
    return {
        action: onLines.some(({ bookmarks }) => bookmarks.length > 1) ? 'choose' : 'remove',
        bookmarks: onLines.flatMap(({ bookmarks }) => bookmarks),
    };
}

// The lines that get a new bookmark once a label was typed. Unlike a toggle, this never removes any: if every line
// has a bookmark of the group already, the new ones are added beside them, except where the label is the same.
export function linesForLabel(
    list: BookmarkList, file: FileRef, lines: Iterable<number>, group: string, label: string
): ReadonlyArray<number> {
    let all = [...new Set(lines)];
    let plan = planToggle(list, file, all, group);
    if (plan.action === 'add') {
        return plan.lines;
    }
    let taken = plan.bookmarks.filter(bookmark => bookmark.label === cleanLabel(label)).map(({ line }) => line);
    return all.filter(line => !taken.includes(line)).sort((a, b) => a - b);
}

export interface LabelInput {
    readonly label: string;
    readonly group: string; // both are empty if not given
}

// Accepts "label", "label@@group" and "@@group".
export function parseLabelInput(input: string): LabelInput {
    let separator = input.indexOf('@@');
    let [label, group] = separator === -1
        ? [input, '']
        : [input.substring(0, separator), input.substring(separator + 2)];
    return { label: label.replace(/@\u200b/g, '@').trim(), group: group.trim() };
}

// The label offered for a selected text: its first line. An invisible character keeps "@@" in it
// from being taken for the separator.
export function suggestLabel(selectedText: string): string {
    let [firstLine] = selectedText.trim().split(/[\r\n]/);
    return cleanText(firstLine).replace(/\s+/g, ' ').trim().replace(/@(?=@)/g, '@\u200b');
}
