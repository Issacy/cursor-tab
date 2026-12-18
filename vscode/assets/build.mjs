import { readFileSync, writeFileSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'
import { DOMParser } from '@xmldom/xmldom'
import svgpath from 'svgpath'
import svg2ttf from 'svg2ttf'

const asset = name => new URL(name, import.meta.url)
const svg = readFileSync(asset('icon.svg'), 'utf8')
writeFileSync(asset('icon.png'), new Resvg(svg).render().asPng())

// Use the three solid silhouettes, omitting the tile and shading overlays.
// Fit the 180 px hexagon to 14 px in a 16 px glyph (100 units per pixel).
const artwork = new DOMParser().parseFromString(svg, 'image/svg+xml')
const paths = ['shell', 'corner', 'pointer'].map(id => {
  const path = artwork.getElementById(id)
  if (!path) throw new Error('Missing icon contour: ' + id)
  return svgpath(path.getAttribute('d'))
    .transform(path.parentNode.getAttribute('transform'))
    .translate(-128, -128)
    .scale(1400 / 180)
    .translate(800, 800)
    .round(0)
    .toString()
})

const font = `<svg xmlns="http://www.w3.org/2000/svg"><defs>
  <font id="CursorTabMark" horiz-adv-x="1600">
    <font-face font-family="Cursor Tab Mark" units-per-em="1600" ascent="1400" descent="-200"/>
    <missing-glyph horiz-adv-x="1600"/>
    <glyph glyph-name="cursor-tab-mark" unicode="&#xe001;">
      <path d="${paths.join(' ')}"/>
    </glyph>
  </font>
</defs></svg>`
writeFileSync(asset('cursor-tab.ttf'), svg2ttf(font, { ts: 0 }).buffer)
