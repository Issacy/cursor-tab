const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { Resvg } = require('@resvg/resvg-js')

const assets = join(__dirname, '../assets')
function render(svg, fontFiles = []) {
  return new Resvg(svg, { font: { loadSystemFonts: false, fontFiles } }).render()
}

test('generated icons reproduce the bundled assets and snap the Tab stem at export size', t => {
  const root = mkdtempSync(join(__dirname, 'icon-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const work = join(root, 'assets')
  mkdirSync(work)
  for (const file of ['build.mjs', 'icon.svg']) copyFileSync(join(assets, file), join(work, file))
  execFileSync(process.execPath, [join(work, 'build.mjs')], { windowsHide: true })
  for (const file of ['icon.png', 'cursor-tab.ttf']) {
    assert.ok(readFileSync(join(assets, file)).equals(readFileSync(join(work, file))), file)
  }

  const dir = join(root, 'build/icons')
  for (const [size, pixels] of [[16, 1], [24, 2], [32, 3]]) {
    for (const theme of ['dark', 'light']) {
      const base = join(dir, theme + '-' + size)
      const image = render(readFileSync(base + '.svg'))
      assert.equal(image.width, size)
      assert.equal(image.height, size)
      assert.ok(image.asPng().equals(readFileSync(base + '.png')))
      // The vertical cutout ends at x=14 on the 16-unit grid.
      const end = size / 2 * size + 14 * size / 16
      const alpha = i => image.pixels[i * 4 + 3]
      assert.equal(alpha(end), 255)
      for (let i = 1; i <= pixels; i++) assert.equal(alpha(end - i), 0)
      assert.equal(alpha(end - pixels - 1), 255)
      assert.equal(image.pixels[end * 4], theme === 'dark' ? 255 : 0)
    }
  }

  const mark = render(readFileSync(join(dir, 'dark-16.svg')))
  const glyph = render(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">
    <text x="0" y="14" fill="white" font-family="Cursor Tab Mark" font-size="16">&#xe001;</text>
  </svg>`, [join(assets, 'cursor-tab.ttf')])
  // Allow minor antialiasing differences from integer font coordinates.
  for (let i = 3; i < 16 * 16 * 4; i += 4) {
    assert.ok(Math.abs(mark.pixels[i] - glyph.pixels[i]) <= 32, 'glyph pixel ' + (i - 3) / 4)
  }
})
