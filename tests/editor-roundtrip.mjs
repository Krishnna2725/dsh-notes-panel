// Markdown round-trip test for the dsh-notes WYSIWYG editor extensions.
//
// Run with:  node tests/editor-roundtrip.mjs
//
// It loads src/client/editor-extensions.jsx directly (the module is JSX-free and has no
// relative imports, so it is copied to temp/ as .mjs and imported under Node) and drives a
// headless TipTap editor with jsdom — no React, no plugin build required.

import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)
const tempDir = join(root, 'temp')
mkdirSync(tempDir, { recursive: true })

const sourcePath = join(root, 'src/client/editor-extensions.jsx')
const copyPath = join(tempDir, 'editor-roundtrip-ext.mjs')
copyFileSync(sourcePath, copyPath)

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

const extModule = await import(pathToFileURL(copyPath).href + '?v=' + Date.now())
const {
  createEditorExtensions,
  logicalImageSrc,
  fenceForCode,
  canonicalLanguage,
  CODE_LANGUAGES,
  isLargeMermaid,
  mermaidCacheKeyFor,
  lookupMermaidSvg,
  storeMermaidSvg,
} = extModule
const { Editor } = await import('@tiptap/core')

// --- editor helpers ------------------------------------------------------------------------
const extensions = () => createEditorExtensions({ disableNodeViews: true })

function createEditor(markdown) {
  return new Editor({
    extensions: extensions(),
    content: markdown,
    editable: true,
  })
}

function mdToMd(markdown) {
  const editor = createEditor(markdown)
  try {
    return editor.storage.markdown.getMarkdown()
  } finally {
    editor.destroy()
  }
}

function setContentToMd(markdown) {
  const editor = createEditor('')
  try {
    editor.commands.setContent(markdown)
    return editor.storage.markdown.getMarkdown()
  } finally {
    editor.destroy()
  }
}

const clean = (value) => String(value == null ? '' : value).replace(/\r\n/g, '\n').replace(/\n+$/, '')

// --- test harness --------------------------------------------------------------------------
let passed = 0
const failures = []
const outputs = []

function check(name, fn) {
  try {
    fn()
    passed += 1
  } catch (error) {
    failures.push({ name, message: error?.message || String(error) })
  }
}

function expectStable(markdown) {
  const first = mdToMd(markdown)
  const second = mdToMd(first)
  assert.equal(clean(first), clean(second), `not idempotent:\n--- first ---\n${first}\n--- second ---\n${second}`)
  assert.equal(clean(first), clean(second), 'round-trip drift after second pass')
  // setContent path must agree with the initial-content path.
  const viaSetContent = setContentToMd(markdown)
  assert.equal(clean(viaSetContent), clean(second), `setContent path differs:\n${viaSetContent}\n--- vs ---\n${second}`)
  return first
}

function containsAll(output, fragments) {
  for (const fragment of fragments) {
    assert.ok(output.includes(fragment), `expected output to contain ${JSON.stringify(fragment)}\n--- output ---\n${output}`)
  }
}

function containsRegex(output, regex) {
  assert.ok(regex.test(output), `expected output to match ${regex}\n--- output ---\n${output}`)
}

// --- fixtures ------------------------------------------------------------------------------
const F = '```'
const F4 = '````'

const cases = []
function roundtrip(name, markdown, verify) {
  cases.push({ name, markdown, verify })
}

roundtrip(
  'headings (atx + setext + all inline marks)',
  '# 一级标题\n\n## 二级标题\n\n### 三级标题\n\n#### 四级标题\n\n正文段落，包含 **粗体**、*斜体*、~~删除线~~ 和 `行内代码`。\n\n标题二\n---\n',
  (out) => {
    containsAll(out, [
      '# 一级标题',
      '## 二级标题',
      '### 三级标题',
      '#### 四级标题',
      '**粗体**',
      '*斜体*',
      '~~删除线~~',
      '`行内代码`',
    ])
    // `标题二\n---` is the setext form of h2, so it serializes as `## 标题二`.
    containsRegex(out, /^## 标题二$/m)
  },
)

roundtrip(
  'blockquote + link + autolink',
  '> 引用第一行\n> 引用第二行\n>\n> 引用里的 **粗体**\n\n访问 [示例站点](https://example.com/path?q=1) 和 <https://example.org>，或者 https://plain.example.com 。\n',
  (out) => {
    // A soft line break inside one blockquote paragraph joins onto one line; the blank
    // `>` line starts a second blockquote paragraph. Both are stable on re-parse.
    containsRegex(out, /^> 引用第一行 引用第二行$/m)
    containsRegex(out, /^> 引用里的 \*\*粗体\*\*$/m)
    containsAll(out, ['**粗体**', '[示例站点](https://example.com/path?q=1)', 'https://example.org', 'https://plain.example.com'])
  },
)

roundtrip(
  'bullet / ordered / nested lists',
  '- 第一项\n- 第二项\n  - 嵌套项 A\n  - 嵌套项 B\n\n1. 步骤一\n2. 步骤二\n',
  (out) => {
    containsAll(out, ['- 第一项', '- 第二项', '  - 嵌套项 A', '  - 嵌套项 B', '1. 步骤一', '2. 步骤二'])
  },
)

roundtrip(
  'loose bullet list keeps spacing',
  '- 松散一\n\n- 松散二\n',
  (out) => {
    containsRegex(out, /- 松散一\n\n- 松散二/)
  },
)

roundtrip(
  'task list (tight)',
  '- [x] 已完成\n- [ ] 待办\n- [ ] 待办二\n',
  (out) => {
    containsAll(out, ['- [x] 已完成', '- [ ] 待办', '- [ ] 待办二'])
    assert.ok(!/\n\n- \[/.test(out), `tight task list should not gain blank lines:\n${out}`)
  },
)

roundtrip(
  'task list (loose)',
  '- [ ] 第一项\n\n- [x] 第二项\n',
  (out) => {
    containsAll(out, ['- [ ] 第一项', '- [x] 第二项'])
    containsRegex(out, /- \[ \] 第一项\n\n- \[x\] 第二项/)
  },
)

roundtrip(
  'table with inline formatting at cell start and an empty cell',
  '| 名称 | 说明 | 数量 |\n| --- | --- | --- |\n| **粗体开头** | *斜体* | 3 |\n| 空 |  | 12 |\n| `code` | ~~删除~~ | 0 |\n',
  (out) => {
    containsAll(out, [
      '| 名称 | 说明 | 数量 |',
      '| --- | --- | --- |',
      '| **粗体开头** | *斜体* | 3 |',
      '| 空 |  | 12 |',
      '| `code` | ~~删除~~ | 0 |',
    ])
  },
)

roundtrip(
  'table falls back to HTML for complex cells (and survives)',
  '| 项目 | 说明 |\n| --- | --- |\n| 多行 | 第一行<br>第二行 |\n\n后一段落。\n',
  (out) => {
    containsAll(out, ['多行', '后一段落。'])
    containsRegex(out, /<table|第一行/)
  },
)

roundtrip(
  'fenced code blocks keep their language',
  `${F}js\nconst a = 1\nconsole.log('hi')\n${F}\n\n${F}python\ndef add(a, b):\n    return a + b\n${F}\n\n${F}\nplain text\n${F}\n`,
  (out) => {
    containsAll(out, [`${F}js\nconst a = 1\nconsole.log('hi')\n${F}`, `${F}python\ndef add(a, b):\n    return a + b\n${F}`, `${F}\nplain text\n${F}`])
  },
)

roundtrip(
  'mermaid fence round-trips through the mermaid node',
  `${F}mermaid\nflowchart TD\n  A[开始] --> B{判断}\n  B -->|是| C[结束]\n${F}\n\n前后段落。\n`,
  (out) => {
    containsAll(out, [`${F}mermaid\nflowchart TD\n  A[开始] --> B{判断}\n  B -->|是| C[结束]\n${F}`, '前后段落。'])
    assert.equal((out.match(/```mermaid/g) || []).length, 1, `expected exactly one mermaid fence:\n${out}`)
  },
)

roundtrip(
  'mermaid source containing triple backticks uses a longer fence',
  `${F4}mermaid\nflowchart TD\n  A["代码 ${F} 里"] --> B[结束]\n${F4}\n`,
  (out) => {
    containsAll(out, [`${F4}mermaid\nflowchart TD\n  A["代码 ${F} 里"] --> B[结束]\n${F4}`])
  },
)

roundtrip(
  'images: assets paths, titles, external URLs, inline-in-paragraph lifted to blocks',
  '![示意图](assets/2026/02/abc.png)\n\n段落前 ![行内图](assets/a.png "标题") 段落继续。\n\n![远程图](https://example.com/x.png)\n',
  (out) => {
    containsAll(out, [
      '![示意图](assets/2026/02/abc.png)',
      '![行内图](assets/a.png "标题")',
      '![远程图](https://example.com/x.png)',
      '段落继续。',
    ])
  },
)

roundtrip(
  'legacy api/file?path= image URL is folded back to the logical assets path',
  '![旧图](api/file?path=C%3A%5Cnotes%5Cassets%5C2026%5C01%5Cold.png)\n',
  (out) => {
    containsAll(out, ['![旧图](assets/2026/01/old.png)'])
    assert.ok(!out.includes('api/file'), `legacy URL leaked into Markdown:\n${out}`)
  },
)

roundtrip(
  'image with spaces in the path uses an angle-bracket destination',
  '![空格图](assets/my%20pic.png)\n',
  (out) => {
    containsAll(out, ['![空格图](<assets/my pic.png>)'])
  },
)

roundtrip(
  'horizontal rule between paragraphs',
  '第一段\n\n---\n\n第二段\n',
  (out) => {
    containsAll(out, ['第一段', '---', '第二段'])
    containsRegex(out, /第一段\n\n---\n\n第二段/)
  },
)

roundtrip(
  'hard break inside a paragraph',
  '第一行  \n第二行\n',
  (out) => {
    containsAll(out, ['第一行', '第二行'])
  },
)

roundtrip(
  'empty document',
  '',
  (out) => {
    assert.equal(clean(out), '')
  },
)

roundtrip(
  'mixed document',
  [
    '# 项目笔记',
    '',
    '> 引用里可以有 **粗体**。',
    '',
    '- [x] 完成设计',
    '- [ ] 写测试',
    '',
    '| 列 A | 列 B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '```mermaid',
    'graph LR',
    '  A --> B',
    '```',
    '',
    '```sql',
    'SELECT * FROM notes;',
    '```',
    '',
    '![截图](assets/2026/02/shot.png)',
    '',
    '---',
    '',
    '结尾段落。',
    '',
  ].join('\n'),
  (out) => {
    containsAll(out, [
      '# 项目笔记',
      '> 引用里可以有 **粗体**。',
      '- [x] 完成设计',
      '- [ ] 写测试',
      '| 列 A | 列 B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '```mermaid\ngraph LR\n  A --> B\n```',
      '```sql\nSELECT * FROM notes;\n```',
      '![截图](assets/2026/02/shot.png)',
      '---',
      '结尾段落。',
    ])
  },
)

// --- helper unit checks --------------------------------------------------------------------
const helperChecks = [
  ['logicalImageSrc keeps assets paths', () => assert.equal(logicalImageSrc('assets/2026/01/a.png'), 'assets/2026/01/a.png')],
  [
    'logicalImageSrc folds api/file?path=',
    () =>
      assert.equal(
        logicalImageSrc('api/file?path=' + encodeURIComponent('C:\\notes\\assets\\2026\\01\\a.png'), 'C:\\notes'),
        'assets/2026/01/a.png',
      ),
  ],
  [
    'logicalImageSrc strips notes/ prefix and absolute notesDir',
    () => {
      assert.equal(logicalImageSrc('notes/assets/a.png'), 'assets/a.png')
      assert.equal(logicalImageSrc('C:/notes/assets/a.png', 'C:/notes'), 'assets/a.png')
    },
  ],
  ['logicalImageSrc keeps remote URLs', () => assert.equal(logicalImageSrc('https://example.com/a.png'), 'https://example.com/a.png')],
  ['fenceForCode lengthens for embedded backticks', () => assert.equal(fenceForCode('a ``` b'), '````')],
  ['fenceForCode defaults to 3', () => assert.equal(fenceForCode('plain'), '```')],
  ['canonicalLanguage maps aliases', () => assert.equal(canonicalLanguage('js'), 'javascript')],
  ['CODE_LANGUAGES covers required languages', () => {
    const values = new Set(CODE_LANGUAGES.map((item) => item.value))
    for (const lang of ['javascript', 'typescript', 'python', 'java', 'json', 'bash', 'css', 'xml', 'markdown', 'sql']) {
      assert.ok(values.has(lang), `missing ${lang}`)
    }
  }],
  ['isLargeMermaid flags big flowcharts and leaves small ones on HTML labels', () => {
    assert.equal(isLargeMermaid('graph LR\n  A --> B\n  B --> C'), false)
    assert.equal(isLargeMermaid('x'.repeat(601)), true)
    const flow = 'flowchart LR\n' + Array.from({ length: 11 }, (_, i) => `  N${i} --> N${i + 1}`).join('\n')
    assert.equal(isLargeMermaid(flow), true)
  }],
  ['mermaid cache keys are deterministic and distinguish theme/variant', () => {
    const code = 'graph LR\n  A --> B'
    assert.equal(mermaidCacheKeyFor(code, false), mermaidCacheKeyFor(code, false))
    assert.notEqual(mermaidCacheKeyFor(code, false), mermaidCacheKeyFor(code, true))
    assert.notEqual(mermaidCacheKeyFor(code, false), mermaidCacheKeyFor(code + ' ', false))
    assert.match(mermaidCacheKeyFor(code, false), /^light:html:/)
    assert.match(mermaidCacheKeyFor('x'.repeat(601), false), /^light:svg:/)
  }],
  ['mermaid SVG cache round-trips by source and theme', () => {
    defineGlobal('localStorage', dom.window.localStorage)
    dom.window.localStorage.clear()
    const code = 'graph LR\n  CachedA --> CachedB'
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><g></g></svg>'
    assert.equal(lookupMermaidSvg(code, false), null)
    storeMermaidSvg(code, false, svg)
    assert.equal(lookupMermaidSvg(code, false), svg)
    assert.equal(lookupMermaidSvg(code, true), null)
    assert.equal(lookupMermaidSvg(code + ' ', false), null)
    storeMermaidSvg(code, false, 'not-an-svg')
    assert.equal(lookupMermaidSvg(code, false), svg)
  }],
]

// --- run -----------------------------------------------------------------------------------
for (const helper of helperChecks) {
  check(helper[0], helper[1])
}

for (const item of cases) {
  try {
    const out = expectStable(item.markdown)
    item.verify(out)
    passed += 1
    outputs.push({ name: item.name, out })
  } catch (error) {
    failures.push({ name: item.name, message: error?.message || String(error) })
    outputs.push({ name: item.name, out: null })
  }
}

console.log('=== dsh-notes editor Markdown round-trip ===')
for (const item of outputs) {
  console.log(`\n[case] ${item.name}`)
  if (item.out != null) console.log(item.out === '' ? '(empty)' : item.out.replace(/\n$/, ''))
  else console.log('(failed)')
}

if (failures.length) {
  console.error(`\n=== FAILURES (${failures.length}) ===`)
  for (const failure of failures) {
    console.error(`\n✗ ${failure.name}\n${failure.message}`)
  }
  console.error(`\n${passed} passed, ${failures.length} failed`)
  process.exitCode = 1
} else {
  console.log(`\n✓ all ${passed} checks passed (${cases.length} Markdown round-trip cases + ${helperChecks.length} helper checks)`)
}
