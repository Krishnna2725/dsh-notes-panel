// Headless tests for table editing (src/client/table-actions.js).
//
// Run with:  node tests/table-actions.test.mjs
//
// Drives a real TipTap editor under jsdom and asserts that structural table edits
// keep serializing as GFM Markdown (never as the raw-HTML fallback).

import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)
const tempDir = join(root, 'temp')
mkdirSync(tempDir, { recursive: true })

// editor-extensions.jsx is JSX-free but has a .jsx extension; Node only imports it as .mjs.
const extCopyPath = join(tempDir, 'table-actions-ext.mjs')
copyFileSync(join(root, 'src/client/editor-extensions.jsx'), extCopyPath)

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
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
      // non-configurable in this Node build; tests below do not depend on it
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

const extModule = await import(pathToFileURL(extCopyPath).href + '?v=' + Date.now())
const { createEditorExtensions } = extModule
const tableActions = await import(pathToFileURL(join(root, 'src/client/table-actions.js')).href)
const { TABLE_ACTIONS, canTableAction, normalizeTableHeaderRows, runTableAction } = tableActions
const { Editor } = await import('@tiptap/core')

const TABLE = [
  '| A | B |',
  '| --- | --- |',
  '| A1 | B1 |',
  '| A2 | B2 |',
  '',
].join('\n')

function createEditor(markdown) {
  return new Editor({
    extensions: createEditorExtensions({ disableNodeViews: true }),
    content: markdown,
    editable: true,
  })
}

function md(editor) {
  // Serializer output ends with blank lines depending on the trailing node; compare
  // the table content itself, not the document's final newline count.
  return editor.storage.markdown.getMarkdown().trim()
}

/** Put the caret inside the text node containing `needle` (e.g. "A1" / "B"). */
function placeCaret(editor, needle) {
  let found = -1
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return true
    const idx = node.text.indexOf(needle)
    if (idx < 0) return true
    found = pos + idx
    return false
  })
  assert.ok(found >= 0, `could not find text ${JSON.stringify(needle)}`)
  editor.commands.setTextSelection(found)
  return found
}

function tableCount(editor) {
  let count = 0
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'table') count += 1
    return true
  })
  return count
}

let passed = 0
function test(name, fn) {
  const editor = createEditor(TABLE)
  try {
    fn(editor)
    passed += 1
    console.log(`  ok  ${name}`)
  } finally {
    editor.destroy()
  }
}

function assertGFM(editor, markdown) {
  assert.ok(!/<table/i.test(markdown), `expected GFM, got HTML:\n${markdown}`)
  assert.equal(markdown.trim(), markdown.trim().replace(/\r\n/g, '\n'))
  assert.ok(markdown.includes('| --- |'), `missing GFM delimiter row:\n${markdown}`)
}

console.log('table actions')

test('addRowAfter inside a body cell inserts a row and keeps GFM', (editor) => {
  placeCaret(editor, 'B1')
  assert.equal(runTableAction(editor, 'addRowAfter'), true)
  const out = md(editor)
  assertGFM(editor, out)
  assert.equal(
    out,
    '| A | B |\n| --- | --- |\n| A1 | B1 |\n|  |  |\n| A2 | B2 |',
  )
})

test('addRowBefore inside a body cell keeps the header row first', (editor) => {
  placeCaret(editor, 'A1')
  assert.equal(runTableAction(editor, 'addRowBefore'), true)
  const out = md(editor)
  assertGFM(editor, out)
  const rows = out.trim().split('\n')
  assert.equal(rows[0], '| A | B |')
  assert.equal(rows.length, 5)
})

test('addRowBefore in the header normalizes: new row is header, old header becomes body', (editor) => {
  placeCaret(editor, 'B')
  assert.equal(runTableAction(editor, 'addRowBefore'), true)
  const out = md(editor)
  assertGFM(editor, out)
  assert.equal(
    out,
    '|  |  |\n| --- | --- |\n| A | B |\n| A1 | B1 |\n| A2 | B2 |',
  )
})

test('deleteRow in the header promotes the next row to header', (editor) => {
  placeCaret(editor, 'A')
  assert.equal(runTableAction(editor, 'deleteRow'), true)
  const out = md(editor)
  assertGFM(editor, out)
  assert.equal(
    out,
    '| A1 | B1 |\n| --- | --- |\n| A2 | B2 |',
  )
})

test('addColumnAfter from a body cell inserts one column across all rows', (editor) => {
  placeCaret(editor, 'A1')
  assert.equal(runTableAction(editor, 'addColumnAfter'), true)
  const out = md(editor)
  assertGFM(editor, out)
  assert.equal(
    out,
    '| A |  | B |\n| --- | --- | --- |\n| A1 |  | B1 |\n| A2 |  | B2 |',
  )
})

test('addColumnBefore in a header cell keeps the header row typed as header', (editor) => {
  placeCaret(editor, 'A')
  assert.equal(runTableAction(editor, 'addColumnBefore'), true)
  const out = md(editor)
  assertGFM(editor, out)
  assert.equal(
    out,
    '|  | A | B |\n| --- | --- | --- |\n|  | A1 | B1 |\n|  | A2 | B2 |',
  )
})

test('deleteColumn removes the current column', (editor) => {
  placeCaret(editor, 'A1')
  assert.equal(runTableAction(editor, 'deleteColumn'), true)
  const out = md(editor)
  assertGFM(editor, out)
  assert.equal(
    out,
    '| B |\n| --- |\n| B1 |\n| B2 |',
  )
})

test('deleteTable removes the table entirely', (editor) => {
  placeCaret(editor, 'A1')
  assert.equal(canTableAction(editor, 'deleteTable'), true)
  assert.equal(runTableAction(editor, 'deleteTable'), true)
  assert.equal(tableCount(editor), 0)
  assert.ok(!md(editor).includes('<table'))
})

test('normalizeTableHeaderRows is a no-op on a well-formed table', (editor) => {
  placeCaret(editor, 'A1')
  assert.equal(normalizeTableHeaderRows(editor), false)
  assert.equal(md(editor), TABLE.trim())
})

test('actions outside a table do nothing', (editor) => {
  editor.commands.setContent('plain paragraph')
  editor.commands.setTextSelection(3)
  assert.equal(runTableAction(editor, 'addRowAfter'), false)
  assert.equal(canTableAction(editor, 'deleteRow'), false)
  assert.equal(normalizeTableHeaderRows(editor), false)
})

test('the public action catalog exposes every table command we show in the UI', () => {
  assert.deepEqual(
    TABLE_ACTIONS.map((action) => action.id),
    [
      'addRowBefore',
      'addRowAfter',
      'addColumnBefore',
      'addColumnAfter',
      'deleteRow',
      'deleteColumn',
      'deleteTable',
    ],
  )
  for (const action of TABLE_ACTIONS) {
    assert.equal(typeof action.label, 'string')
    assert.equal(typeof action.icon, 'string')
    assert.equal(typeof action.command, 'string')
  }
})

console.log(`\n${passed} table-action tests passed`)
