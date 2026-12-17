// Headless tests for the block-menu operations (src/client/block-actions.js).
//
// Run with:  node tests/block-actions.test.mjs
//
// Drives a real TipTap editor under jsdom and verifies each operation through the
// Markdown serializer, i.e. the same format the note is saved in.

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
const extCopyPath = join(tempDir, 'block-actions-ext.mjs')
copyFileSync(join(root, 'src/client/editor-extensions.jsx'), extCopyPath)

// --- jsdom environment (must exist before TipTap / ProseMirror are imported) ---------------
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
const actions = await import(pathToFileURL(join(root, 'src/client/block-actions.js')).href)
const {
  BLOCK_CONVERT_OPTIONS,
  blockAt,
  blockIndexAt,
  blockLabel,
  canMoveBlock,
  convertBlock,
  convertTargetId,
  deleteBlock,
  duplicateBlock,
  insertBlockBelow,
  isConvertible,
  moveBlock,
  moveBlockToIndex,
} = actions
const { Editor } = await import('@tiptap/core')

function createEditor(markdown) {
  return new Editor({
    extensions: createEditorExtensions({ disableNodeViews: true }),
    content: markdown,
    editable: true,
  })
}

function md(editor) {
  return editor.storage.markdown.getMarkdown()
}

function topBlocks(editor) {
  const out = []
  editor.state.doc.forEach((node, pos) => {
    out.push({ pos, node, name: node.type.name, end: pos + node.nodeSize })
  })
  return out
}

/** Run `fn(editor)` and return `{ md, blocks }`. */
function withEditor(markdown, fn) {
  const editor = createEditor(markdown)
  try {
    fn(editor)
    return { md: md(editor), blocks: topBlocks(editor) }
  } finally {
    editor.destroy()
  }
}

function blockAtName(editor, name, index = 0) {
  const matches = topBlocks(editor).filter((block) => block.name === name)
  const block = matches[index]
  assert.ok(block, `expected a ${name} block at index ${index}`)
  return block
}

let passed = 0
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    console.error(`FAIL  ${name}`)
    throw error
  }
}

console.log('Block actions')

test('block metadata: type, label, convert id, convertibility', () => {
  for (const [markdown, name, label, id, convertible] of [
    ['plain', 'paragraph', '正文', 'paragraph', true],
    ['# Big', 'heading', '标题 1', 'heading1', true],
    ['- item', 'bulletList', '项目符号列表', 'bulletList', true],
    ['1. item', 'orderedList', '编号列表', 'orderedList', true],
    ['- [ ] todo', 'taskList', '任务清单', 'taskList', true],
    ['> quote', 'blockquote', '引用', 'blockquote', true],
    ['```js\nconst a = 1\n```', 'codeBlock', '代码块', 'codeBlock', true],
    ['![alt](assets/a.png)', 'image', '图片', null, false],
    ['---', 'horizontalRule', '分割线', null, false],
  ]) {
    withEditor(markdown, (editor) => {
      const block = topBlocks(editor).find((item) => item.name === name)
      assert.ok(block, `expected ${name} for ${JSON.stringify(markdown)}`)
      assert.equal(blockLabel(block.node), label)
      assert.equal(convertTargetId(block.node), id)
      assert.equal(isConvertible(block.node), convertible)
      assert.equal(blockAt(editor, block.pos).node.type.name, name)
      assert.equal(blockAt(editor, block.pos + 1), null, 'only top-level block starts match')
    })
  }
})

test('paragraph -> heading -> quote -> paragraph', () => {
  withEditor('Hello world', (editor) => {
    const pos = blockAtName(editor, 'paragraph').pos
    assert.equal(convertBlock(editor, pos, 'heading2'), true)
    assert.equal(md(editor).trim(), '## Hello world')
    const heading = blockAtName(editor, 'heading')
    assert.equal(convertBlock(editor, heading.pos, 'blockquote'), true)
    assert.equal(md(editor).trim(), '> Hello world')
    const quote = blockAtName(editor, 'blockquote')
    assert.equal(convertBlock(editor, quote.pos, 'paragraph'), true)
    assert.equal(md(editor).trim(), 'Hello world')
  })
})

test('heading -> paragraph keeps the text', () => {
  withEditor('# Title\n\nbody', (editor) => {
    const heading = blockAtName(editor, 'heading')
    assert.equal(convertBlock(editor, heading.pos, 'paragraph'), true)
    assert.equal(md(editor).trim(), 'Title\n\nbody')
  })
})

test('bullet list -> all paragraphs / all headings / one quote', () => {
  withEditor('- one\n- two\n- three', (editor) => {
    const list = blockAtName(editor, 'bulletList')
    assert.equal(convertBlock(editor, list.pos, 'heading1'), true)
    const out = md(editor).trim()
    assert.equal(out, '# one\n\n# two\n\n# three')
    const headings = topBlocks(editor).filter((block) => block.name === 'heading')
    assert.equal(headings.length, 3)
  })

  withEditor('- one\n- two\n- three', (editor) => {
    const list = blockAtName(editor, 'bulletList')
    assert.equal(convertBlock(editor, list.pos, 'paragraph'), true)
    assert.equal(md(editor).trim(), 'one\n\ntwo\n\nthree')
  })

  withEditor('- one\n- two\n- three', (editor) => {
    const list = blockAtName(editor, 'bulletList')
    assert.equal(convertBlock(editor, list.pos, 'blockquote'), true)
    const quote = blockAtName(editor, 'blockquote')
    // StarterKit's trailingNode keeps one empty paragraph after a non-paragraph
    // tail (so the caret has a place to go); it is editing UX, not a stray block.
    assert.deepEqual(topBlocks(editor).map((block) => block.name), ['blockquote', 'paragraph'])
    assert.equal(topBlocks(editor)[1].node.content.size, 0)
    assert.match(md(editor), /one[\s\S]*two[\s\S]*three/)
    assert.ok(quote)
  })
})

test('task list -> paragraphs (taskItem lift)', () => {
  withEditor('- [ ] first\n- [x] second', (editor) => {
    const list = blockAtName(editor, 'taskList')
    assert.equal(convertBlock(editor, list.pos, 'paragraph'), true)
    assert.equal(md(editor).trim(), 'first\n\nsecond')
  })
})

test('switching list types keeps every item', () => {
  withEditor('- one\n- two\n- three', (editor) => {
    const list = blockAtName(editor, 'bulletList')
    assert.equal(convertBlock(editor, list.pos, 'orderedList'), true)
    assert.equal(md(editor).trim(), '1. one\n2. two\n3. three')
    const ordered = blockAtName(editor, 'orderedList')
    assert.equal(convertBlock(editor, ordered.pos, 'taskList'), true)
    assert.equal(md(editor).trim(), '- [ ] one\n- [ ] two\n- [ ] three')
    const task = blockAtName(editor, 'taskList')
    assert.equal(convertBlock(editor, task.pos, 'bulletList'), true)
    assert.equal(md(editor).trim(), '- one\n- two\n- three')
  })
})

test('quote / code block normalize cleanly before converting', () => {
  withEditor('> quoted', (editor) => {
    const quote = blockAtName(editor, 'blockquote')
    assert.equal(convertBlock(editor, quote.pos, 'heading2'), true)
    assert.equal(md(editor).trim(), '## quoted')
  })

  withEditor('```js\nconst a = 1\n```', (editor) => {
    const code = blockAtName(editor, 'codeBlock')
    assert.equal(convertBlock(editor, code.pos, 'paragraph'), true)
    assert.equal(md(editor).trim(), 'const a = 1')
    const paragraph = blockAtName(editor, 'paragraph')
    assert.equal(convertBlock(editor, paragraph.pos, 'codeBlock'), true)
    assert.match(md(editor), /```[\s\S]*const a = 1/)
  })
})

test('converting to the current format or an invalid target is a no-op', () => {
  withEditor('# Title', (editor) => {
    const before = md(editor)
    const heading = blockAtName(editor, 'heading')
    assert.equal(convertBlock(editor, heading.pos, 'heading1'), false)
    assert.equal(convertBlock(editor, heading.pos, 'nonsense'), false)
    assert.equal(convertBlock(editor, 9999, 'paragraph'), false)
    assert.equal(md(editor), before)
  })
})

test('duplicateBlock inserts an identical copy after the block', () => {
  withEditor('# A\n\nfirst\n\nsecond', (editor) => {
    const first = blockAtName(editor, 'paragraph')
    assert.equal(duplicateBlock(editor, first.pos), true)
    assert.equal(md(editor).trim(), '# A\n\nfirst\n\nfirst\n\nsecond')
    const paragraphs = topBlocks(editor).filter((block) => block.name === 'paragraph')
    assert.equal(paragraphs.length, 3)

    const heading = blockAtName(editor, 'heading')
    assert.equal(duplicateBlock(editor, heading.pos), true)
    assert.equal(md(editor).trim(), '# A\n\n# A\n\nfirst\n\nfirst\n\nsecond')
  })
})

test('moveBlock swaps with the previous / next top-level block', () => {
  withEditor('# A\n\nfirst\n\nsecond', (editor) => {
    const first = blockAtName(editor, 'paragraph', 0)
    assert.equal(canMoveBlock(editor, first.pos, -1), true)
    assert.equal(canMoveBlock(editor, first.pos, 1), true)
    assert.equal(moveBlock(editor, first.pos, 1), true)
    assert.equal(md(editor).trim(), '# A\n\nsecond\n\nfirst')

    const moved = blockAtName(editor, 'paragraph', 1)
    assert.equal(moveBlock(editor, moved.pos, -1), true)
    assert.equal(md(editor).trim(), '# A\n\nfirst\n\nsecond')

    const heading = blockAtName(editor, 'heading')
    assert.equal(canMoveBlock(editor, heading.pos, -1), false)
    assert.equal(moveBlock(editor, heading.pos, -1), false)
    assert.equal(md(editor).trim(), '# A\n\nfirst\n\nsecond')
  })
})

test('moveBlock moves a list past its neighbour without wrapping or merging', () => {
  withEditor('- one\n- two\n\nlast paragraph', (editor) => {
    const list = blockAtName(editor, 'bulletList')
    assert.equal(moveBlock(editor, list.pos, 1), true)
    // Moving the list to the tail leaves trailingNode's empty paragraph there.
    assert.deepEqual(topBlocks(editor).map((block) => block.name), ['paragraph', 'bulletList', 'paragraph'])
    assert.equal(topBlocks(editor)[2].node.content.size, 0)
    assert.equal(md(editor).trim(), 'last paragraph\n\n- one\n- two')
    const movedParagraph = blockAtName(editor, 'paragraph')
    assert.equal(moveBlock(editor, movedParagraph.pos, 1), true)
    assert.deepEqual(topBlocks(editor).map((block) => block.name), ['bulletList', 'paragraph', 'paragraph'])
    assert.equal(topBlocks(editor)[2].node.content.size, 0)
    assert.equal(md(editor).trim(), '- one\n- two\n\nlast paragraph')
  })
})

test('blockIndexAt and moveBlockToIndex move by index', () => {
  withEditor(`# A

first

second`, (editor) => {
    const blocks = topBlocks(editor)
    assert.equal(blockIndexAt(editor, blocks[0].pos), 0)
    assert.equal(blockIndexAt(editor, blocks[1].pos), 1)
    assert.equal(blockIndexAt(editor, 0), 0)
    assert.equal(blockIndexAt(editor, 9999), -1)

    // Move '# A' to the end: remaining blocks are [first, second], so 2 = end.
    assert.equal(moveBlockToIndex(editor, 0, 2), true)
    assert.equal(md(editor).trim(), `first

second

# A`)

    // Move 'second' to the top: remaining blocks are [first, # A], so 0 = top.
    const second = topBlocks(editor).find((block) => block.node.textContent === 'second')
    assert.equal(blockIndexAt(editor, second.pos), 1)
    assert.equal(moveBlockToIndex(editor, 1, 0), true)
    assert.equal(md(editor).trim(), `second

first

# A`)

    // Dropping in the block's own gap is a no-op; invalid indexes are rejected.
    assert.equal(moveBlockToIndex(editor, 0, 0), false)
    assert.equal(moveBlockToIndex(editor, 0, 99), false)
    assert.equal(moveBlockToIndex(editor, -1, 0), false)
    assert.equal(md(editor).trim(), `second

first

# A`)
  })
})

test('moveBlockToIndex moves an atom image to the end', () => {
  withEditor(`![alt](assets/a.png)

para`, (editor) => {
    assert.equal(moveBlockToIndex(editor, 0, 1), true)
    assert.equal(md(editor).trim(), `para

![alt](assets/a.png)`)
    const image = topBlocks(editor).find((block) => block.name === 'image')
    assert.ok(image)
    assert.equal(editor.state.selection.from, image.pos)
  })
})

test('deleteBlock removes the block and keeps a valid document', () => {
  withEditor('# A\n\nfirst\n\nsecond', (editor) => {
    const first = blockAtName(editor, 'paragraph', 0)
    assert.equal(deleteBlock(editor, first.pos), true)
    assert.equal(md(editor).trim(), '# A\n\nsecond')
    const heading = blockAtName(editor, 'heading')
    assert.equal(deleteBlock(editor, heading.pos), true)
    assert.equal(md(editor).trim(), 'second')
  })

  withEditor('only', (editor) => {
    const block = blockAtName(editor, 'paragraph')
    assert.equal(deleteBlock(editor, block.pos), true)
    assert.equal(topBlocks(editor).length, 1)
    assert.equal(topBlocks(editor)[0].name, 'paragraph')
    assert.equal(md(editor).trim(), '')
  })
})

test('insertBlockBelow inserts one empty paragraph right after the block', () => {
  withEditor('# A\n\nfirst', (editor) => {
    const heading = blockAtName(editor, 'heading')
    const caret = insertBlockBelow(editor, heading.pos)
    assert.equal(typeof caret, 'number')
    assert.deepEqual(topBlocks(editor).map((block) => block.name), ['heading', 'paragraph', 'paragraph'])
    assert.equal(editor.state.selection.from, caret)
    assert.equal(blockAt(editor, caret - 1).node.type.name, 'paragraph')
  })
})

test('every menu conversion option is covered by the public catalog', () => {
  assert.deepEqual(
    BLOCK_CONVERT_OPTIONS.map((option) => option.id),
    ['paragraph', 'heading1', 'heading2', 'heading3', 'heading4', 'heading5', 'heading6', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock'],
  )
})

console.log(`\n${passed} block-action tests passed`)
