import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import svgpath from 'svgpath'
import svg2ttf from 'svg2ttf'

const asset = name => new URL(name, import.meta.url)
const output = asset('../build/icons/')
mkdirSync(output, { recursive: true })
const source = readFileSync(asset('icon.svg'), 'utf8')
const tile = new DOMParser().parseFromString(source, 'image/svg+xml')
const shell = tile.getElementById('shell').getAttribute('d')
const pointer = tile.getElementById('pointer').getAttribute('d')

// Keep the outer edge one design unit inside the shell. Snap only the
// stem width, after converting from design units to output pixels.
function stem(scale) {
  const x = 6 - Math.floor(1.5 * scale) / scale
  const y = x / Math.sqrt(3)
  const start = `M0 -6.928203 V-${(2 * y).toFixed(6)} L${x.toFixed(6)} -${y.toFixed(6)}`
  return {
    band: `${start} V${y.toFixed(6)} L6 3.464102 V-3.464102 Z`,
    top: `${start} L6 -3.464102 Z`
  }
}

function contours(size) {
  return [shell, stem(size / 16).band, pointer].join(' ')
}

function colorTile(size) {
  const { band, top } = stem(size / 256 * 180 / 14)
  const root = tile.documentElement
  root.setAttribute('width', String(size))
  root.setAttribute('height', String(size))
  tile.getElementById('stem').setAttribute('d', band)
  tile.getElementById('stem-top').setAttribute('d', top)
  return new XMLSerializer().serializeToString(tile)
}

function save(name, svg) {
  const png = new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng()
  writeFileSync(new URL(name + '.svg', output), svg)
  writeFileSync(new URL(name + '.png', output), png)
  return png
}

for (const size of [16, 20, 24, 32, 48, 64, 96, 128, 256, 512]) {
  const png = save('color-' + size, colorTile(size))
  if (size === 256) writeFileSync(asset('icon.png'), png)
  for (const [theme, fill] of [['dark', '#fff'], ['light', '#000']]) {
    save(theme + '-' + size, `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16">
  <path transform="translate(8 8)" fill="${fill}" d="${contours(size)}"/>
</svg>\n`)
  }
}

// VS Code uses a single theme-colored glyph. Fit the native 16 px outline
// to 1600 font units and retain the two counter-wound transparent contours.
const path = svgpath(contours(16)).translate(8, 8).scale(100).round(0).toString()
const font = `<svg xmlns="http://www.w3.org/2000/svg"><defs>
  <font id="CursorTabMark" horiz-adv-x="1600">
    <font-face font-family="Cursor Tab Mark" units-per-em="1600" ascent="1400" descent="-200"/>
    <missing-glyph horiz-adv-x="1600"/>
    <glyph glyph-name="cursor-tab-mark" unicode="&#xe001;">
      <path d="${path}"/>
    </glyph>
  </font>
</defs></svg>`
writeFileSync(asset('cursor-tab.ttf'), svg2ttf(font, { ts: 0 }).buffer)
