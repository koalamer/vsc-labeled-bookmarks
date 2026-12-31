import * as assert from 'assert';
import { iconSvg, stackedIconSvg, svgToDataUri } from '../../core/icons';
import { normalizeColor, parseColor, Shape } from '../../core/model';

suite('icons', () => {
    test('nothing of a color or marker gets into the SVG unchecked', () => {
        let svg = iconSvg({ shape: 'unicode', color: '"/><script>', unicodeMarker: '<b>&"\0🚀' });
        assert.ok(svg.includes('fill="#888888ff"'));
        assert.ok(svg.includes('&#60;&#98;&#62;&#38;&#34;&#128640;'));
        assert.ok(!svg.includes('script') && !svg.includes('<b>') && !svg.includes('\0'));
        assert.ok(iconSvg({ shape: '"/><x' as Shape, color: 'f00', unicodeMarker: '' }).includes('fill="#f00fffff"'));
    });

    test('colors in the settings', () => {
        let colors = ['#f00', 'F00a', '#12AB34', '12ab34cd', '#1', '#12', '#12345', '#1234567', '#123456789', '#xyz', ''];
        assert.deepStrictEqual(
            colors.map(parseColor), ['ff0000ff', 'ff0000aa', '12ab34ff', '12ab34cd', ...Array(7).fill('888888ff')]
        );
        assert.strictEqual(normalizeColor('#f00'), 'f00fffff', 'saved colors stay as they are');
    });

    test('uncertain and faded icons differ from normal ones', () => {
        let icon = { shape: 'heart', color: 'ff0000ff', unicodeMarker: '' } as const;
        let all = [
            iconSvg(icon), iconSvg(icon, { uncertain: true }), iconSvg(icon, { variant: 'inactive' }),
            iconSvg(icon, { variant: 'dormant' }), iconSvg(icon, { variant: 'inactive', uncertain: true }),
            stackedIconSvg({ icon }, { icon }), stackedIconSvg({ icon }, { icon }, true),
        ];
        assert.strictEqual(new Set(all).size, all.length);
    });

    test('data URI', () => {
        assert.strictEqual(
            Buffer.from(svgToDataUri('<svg>é</svg>').split(',')[1], 'base64').toString('utf8'), '<svg>é</svg>'
        );
    });
});
