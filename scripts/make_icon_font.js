// Makes the icon font for the status bar from the shapes in src/core/icons.ts.
// Run it with "npm run icon-font" after changing a shape, and commit the result.
const fs = require('fs');
const path = require('path');
const svg2ttf = require('svg2ttf');
const svgpath = require('svgpath');
const { shapePaths } = require('../out/core/icons');

const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const size = 1024;
const scale = size / 32;

// The characters are given by package.json, so that the two can't differ.
const glyphs = Object.entries(shapePaths).map(([shape, source]) => {
    let { fontCharacter } = manifest.contributes.icons['labeled-bookmarks-' + shape].default;
    let outline = svgpath(source).unarc().scale(scale, -scale).translate(0, size).round(0).toString();
    return `<glyph glyph-name="${shape}" unicode="&#x${fontCharacter.replace('\\', '')};" horiz-adv-x="${size}" d="${outline}"/>`;
});

const font = svg2ttf(
    '<svg xmlns="http://www.w3.org/2000/svg"><defs>'
    + `<font id="labeled-bookmarks" horiz-adv-x="${size}">`
    + `<font-face font-family="labeled-bookmarks" units-per-em="${size}" ascent="${size}" descent="0"/>`
    + `<missing-glyph horiz-adv-x="${size}"/>${glyphs.join('')}</font></defs></svg>`,
    { ts: 0 } // the same input always gives the same file
);
fs.writeFileSync(path.join(root, 'resources', 'icons.ttf'), Buffer.from(font.buffer));
