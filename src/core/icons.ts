import { GroupIcon, normalizeColor, VectorShape } from './model';

// The single source of all shapes, on a canvas of 32 by 32. The icon font is made from these too.
export const shapePaths: { readonly [shape in VectorShape]: string } = {
    bookmark: 'M7 30 L7 5 Q7 2 10 2 L22 2 Q25 2 25 5 L25 30 L16 23 Z',
    circle: 'M4 16 A12 12 0 1 1 28 16 A12 12 0 1 1 4 16 Z',
    heart: 'M16 8 C16 8 16 4 21 4 C24 4 28 5 28 10 C28 18 17 27 16 28 C15 27 4 18 4 10 C4 5 8 4 11 4 C16 4 16 8 16 8 Z',
    label: 'M4 7 L24 7 L28 16 L24 25 L4 25 Z',
    star: 'M16 2 L20.7 9.52 L29.31 11.67 L23.6 18.47 L24.22 27.32 L16 24 L7.77 27.32 L8.39 18.47 L2.68 11.67 L11.29 9.52 Z',
};

const inactiveOpacity = 0.2;
const dormantOpacity = 0.35;
const fadedDiscOpacity = 0.6;
const minBackOpacity = 0.45; // otherwise the back icon is easily missed beside a normal one

const discColor = '#0078d4';

export type IconVariant = 'normal' | 'inactive' | 'dormant';

export interface IconOptions {
    readonly variant?: IconVariant;
    readonly uncertain?: boolean;
}

export function iconSvg(icon: GroupIcon, options: IconOptions = {}): string {
    let opacity = variantOpacity(options.variant);
    let disc = options.uncertain ? questionDisc(opacity) : '';
    return svg(withOpacity(shapeSvg(icon), opacity) + disc);
}

// The icon of a line with several bookmarks: two shapes, slightly offset, with a gap between them.
export function stackedIconSvg(
    front: { icon: GroupIcon, variant?: IconVariant },
    back: { icon: GroupIcon, variant?: IconVariant },
    uncertain: boolean = false
): string {
    const frontPlace = 'translate(-1 5) scale(0.84)';
    const backPlace = 'translate(6 0) scale(0.84)';

    let cutOut = front.icon.shape === 'unicode'
        ? '<circle cx="16" cy="16" r="15" fill="#000"/>'
        : `<path d="${shapePaths[front.icon.shape]}" fill="#000" stroke="#000" stroke-width="5" stroke-linejoin="round"/>`;
    let frontOpacity = variantOpacity(front.variant);
    let backOpacity = variantOpacity(back.variant);
    if (frontOpacity === 1) {
        backOpacity = Math.max(backOpacity, minBackOpacity);
    }

    return svg(
        `<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="32" height="32"><rect width="32" height="32" fill="#fff"/><g transform="${frontPlace}">${cutOut}</g></mask>`
        + `<g mask="url(#m)"><g transform="${backPlace}">${withOpacity(shapeSvg(back.icon), backOpacity)}</g></g>`
        + `<g transform="${frontPlace}">${withOpacity(shapeSvg(front.icon), frontOpacity)}</g>`
        + (uncertain ? questionDisc(frontOpacity) : '')
    );
}

export function svgToDataUri(source: string): string {
    return 'data:image/svg+xml;base64,' + Buffer.from(source, 'utf8').toString('base64');
}

function svg(content: string): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${content}</svg>`;
}

function variantOpacity(variant: IconVariant = 'normal'): number {
    switch (variant) {
        case 'normal': return 1;
        case 'inactive': return inactiveOpacity;
        case 'dormant': return dormantOpacity;
    }
}

function withOpacity(content: string, opacity: number): string {
    return opacity === 1 ? content : `<g opacity="${opacity}">${content}</g>`;
}

// Colors and markers can come from an import, so nothing of them gets into the SVG unchecked.
function shapeSvg(icon: GroupIcon): string {
    let fill = '#' + normalizeColor(icon.color);
    if (icon.shape !== 'unicode') {
        return `<path d="${shapePaths[icon.shape] ?? shapePaths.bookmark}" fill="${fill}"/>`;
    }
    let marker = [...icon.unicodeMarker.normalize()]
        .map(character => character.codePointAt(0) as number)
        .filter(code => code >= 0x20 && code !== 0xfffe && code !== 0xffff && (code < 0xd800 || code > 0xdfff))
        .map(code => `&#${code};`)
        .join('');
    return `<text x="16" y="18" text-anchor="middle" dominant-baseline="middle" font-size="26" fill="${fill}">${marker}</text>`;
}

function questionDisc(iconOpacity: number): string {
    return withOpacity(
        '<circle cx="23" cy="23" r="9" fill="#fff"/>'
        + `<circle cx="23" cy="23" r="8" fill="${discColor}"/>`
        + '<path d="M20.2 21.2 A2.9 2.9 0 1 1 24.3 23.3 Q23 24 23 25.2" fill="none" stroke="#fff" stroke-width="2.2"/>'
        + '<circle cx="23" cy="28.2" r="1.4" fill="#fff"/>',
        iconOpacity === 1 ? 1 : fadedDiscOpacity
    );
}
