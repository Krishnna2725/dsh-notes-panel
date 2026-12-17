// Image NodeView checks: no Alt-text control, broken image shows "加载失败".
//
// Run with:  node tests/image-view.test.mjs
//
// Mounts a real TipTap editor with NodeViews enabled under jsdom. jsdom does not
// fetch images, so load/error events are dispatched by hand.

import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)
const tempDir = join(root, 'temp')
mkdirSync(tempDir, { recursive: true })

const sourcePath = join(root, 'src/client/editor-extensions.jsx')
const copyPath = join(tempDir, 'image-view-ext.mjs')
copyFileSync(sourcePath, copyPath)

const dom = new JSDOM('<!doctype html><html><body><div id="editor"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
function defineGlobal(name, value) {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  } catch {
    try {
      globalThis[name] = value
    } catch {
      // ignore non-configurable globals
    }
  }
}
defineGlobal('window', dom.window)
defineGlobal('document', dom.window.document)
defineGlobal('navigator', dom.window.navigator)
defineGlobal('Node', dom.window.Node)
defineGlobal('Element', dom.window.Element)
defineGlobal('HTMLElement', dom.window.HTMLElement)
defineGlobal('MutationObserver', dom.window.MutationObserver)
defineGlobal('getComputedStyle', dom.window.getComputedStyle)
defineGlobal('DOMParser', dom.window.DOMParser)
defineGlobal('requestAnimationFrame', dom.window.requestAnimationFrame?.bind(dom.window) || ((fn) => setTimeout(fn, 0)))
defineGlobal('cancelAnimationFrame', dom.window.cancelAnimationFrame?.bind(dom.window) || clearTimeout)

const extModule = await import(pathToFileURL(copyPath).href + '?v=' + Date.now())
const { createEditorExtensions } = extModule
const { Editor } = await import('@tiptap/core')

let passed = 0
const failures = []
function check(name, fn) {
  try {
    fn()
    passed += 1
  } catch (error) {
    failures.push({ name, message: error?.message || String(error) })
  }
}

const element = dom.window.document.getElementById('editor')
const editor = new Editor({
  element,
  editable: true,
  extensions: createEditorExtensions({
    imageUrlFor: (src) => 'api/file?path=' + encodeURIComponent(src),
  }),
  content: '![旧说明](assets/2026/12/missing.png)\n',
})

const img = element.querySelector('.dn-img-el')
const rootEl = element.querySelector('.dn-img')
const toolbar = element.querySelector('.dn-img-toolbar')
const errorBox = element.querySelector('.dn-img-error')

check('image view is mounted with a display URL', () => {
  assert.ok(img && rootEl && toolbar && errorBox)
  assert.match(img.getAttribute('src'), /api\/file\?path=assets%2F2026%2F12%2Fmissing\.png/)
})

check('image toolbar has no Alt control and only annotate/replace/remove', () => {
  const acts = [...toolbar.querySelectorAll('button')].map((button) => button.dataset.act)
  assert.deepEqual(acts, ['annotate', 'replace', 'remove'])
  assert.ok(!toolbar.textContent.includes('Alt'))
  assert.equal(element.querySelector('.dn-img-caption'), null)
})

check('image element does not surface the Markdown alt text', () => {
  assert.equal(img.getAttribute('alt'), '')
})

check('failed image shows the "加载失败" placeholder', () => {
  img.dispatchEvent(new dom.window.Event('error'))
  assert.ok(rootEl.classList.contains('is-broken'))
  assert.equal(errorBox.hidden, false)
  assert.equal(errorBox.textContent, '加载失败')
})

check('successful load clears the placeholder', () => {
  img.dispatchEvent(new dom.window.Event('load'))
  assert.ok(!rootEl.classList.contains('is-broken'))
  assert.equal(errorBox.hidden, true)
})

check('changing the image source resets the broken state', () => {
  img.dispatchEvent(new dom.window.Event('error'))
  assert.equal(errorBox.hidden, false)
  editor.commands.updateAttributes('image', { src: 'assets/2026/12/replacement.png' })
  assert.ok(!rootEl.classList.contains('is-broken'))
  assert.equal(errorBox.hidden, true)
  assert.match(img.getAttribute('src'), /replacement\.png/)
})

check('pre-existing Markdown alt text still round-trips without being shown', () => {
  const markdown = editor.storage.markdown.getMarkdown()
  assert.match(markdown, /^!\[旧说明\]\(assets\/2026\/12\/replacement\.png\)$/m)
  assert.equal(img.getAttribute('alt'), '')
})

editor.destroy()
dom.window.close()

if (failures.length) {
  for (const failure of failures) console.error('  FAIL ' + failure.name + '\n       ' + failure.message)
  console.error(`\n${failures.length} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`\n${passed} image-view checks passed`)
