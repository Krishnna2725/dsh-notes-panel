// editor-extensions.jsx — TipTap v3 extensions, custom nodes and Markdown round-trip glue for dsh-notes.
//
// This module is intentionally JSX-free and has no relative imports so the round-trip test can load
// the exact same code under Node (see tests/editor-roundtrip.mjs). Anything browser-only (NodeViews,
// mermaid) is lazy: it only runs when a mounted editor view creates a node view.

import { Extension, Node, mergeAttributes, getHTMLFromFragment } from '@tiptap/core'
import { Fragment } from '@tiptap/pm/model'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table'
import { TaskList } from '@tiptap/extension-task-list'
import { TaskItem } from '@tiptap/extension-task-item'
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight'
import { Link } from '@tiptap/extension-link'
import { Placeholder } from '@tiptap/extension-placeholder'
import { Markdown } from 'tiptap-markdown'
import { MarkdownSerializerState } from 'prosemirror-markdown'
import { createLowlight, common } from 'lowlight'

const lowlight = createLowlight(common)

export const DEFAULT_PLACEHOLDER = '输入 / 唤起命令…'
export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif'
export const MERMAID_DEFAULT_CODE = 'flowchart TD\n  A[开始] --> B[结束]'
export const DEFAULT_LANGUAGE = ''

/** Languages offered in the code-block language picker (order = menu order). */
export const CODE_LANGUAGES = [
  { value: '', label: '纯文本' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'python', label: 'Python' },
  { value: 'java', label: 'Java' },
  { value: 'json', label: 'JSON' },
  { value: 'bash', label: 'Bash' },
  { value: 'shell', label: 'Shell' },
  { value: 'css', label: 'CSS' },
  { value: 'xml', label: 'HTML / XML' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'sql', label: 'SQL' },
  { value: 'c', label: 'C' },
  { value: 'cpp', label: 'C++' },
  { value: 'csharp', label: 'C#' },
  { value: 'go', label: 'Go' },
  { value: 'rust', label: 'Rust' },
  { value: 'php', label: 'PHP' },
  { value: 'ruby', label: 'Ruby' },
  { value: 'yaml', label: 'YAML' },
  { value: 'diff', label: 'Diff' },
  { value: 'graphql', label: 'GraphQL' },
]

const LANGUAGE_ALIASES = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  sh: 'bash',
  zsh: 'bash',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  md: 'markdown',
  yml: 'yaml',
  'c++': 'cpp',
  'c#': 'csharp',
  text: '',
  txt: '',
  plain: '',
  plaintext: '',
}

/** Map a language id from Markdown (js / py / html …) to the canonical lowlight id. */
export function canonicalLanguage(language) {
  const key = String(language == null ? '' : language).trim().toLowerCase()
  if (!key) return ''
  if (key in LANGUAGE_ALIASES) return LANGUAGE_ALIASES[key]
  return key
}

function longestBacktickRun(text) {
  let max = 0
  let current = 0
  const value = String(text == null ? '' : text)
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '`') {
      current += 1
      if (current > max) max = current
    } else {
      current = 0
    }
  }
  return max
}

/** Fence longer than any backtick run inside the code, so embedded ``` never breaks the block. */
export function fenceForCode(code) {
  return '`'.repeat(Math.max(3, longestBacktickRun(code) + 1))
}

/**
 * Normalize an image source from Markdown / stored HTML to the logical assets path
 * (`assets/YYYY/MM/x.png`). Legacy `api/file?path=…` URLs and absolute paths under notesDir
 * are folded back so the Markdown never depends on a specific host URL.
 */
export function logicalImageSrc(src, notesDir = '') {
  let raw = String(src == null ? '' : src).trim()
  if (!raw) return ''
  if (raw.startsWith('<') && raw.endsWith('>')) raw = raw.slice(1, -1).trim()
  // Legacy host URLs: `api/file?path=<encoded absolute path>` (relative or absolute).
  const apiMatch = raw.match(/^(?:[a-z][a-z0-9+.-]*:\/\/[^/]+)?\/?[^?#]*api\/file\?(.*)$/i)
  if (apiMatch) {
    try {
      const params = new URLSearchParams(apiMatch[1].replace(/^path=/, 'path='))
      const p = params.get('path')
      if (p) raw = p
    } catch {
      // keep original
    }
  }
  try {
    raw = decodeURIComponent(raw)
  } catch {
    // keep original
  }
  raw = raw.replace(/\\/g, '/')
  if (raw.startsWith('./')) raw = raw.slice(2)
  if (/^[a-zA-Z]:\//.test(raw) || raw.startsWith('/')) {
    const dir = String(notesDir || '').replace(/\\/g, '/').replace(/\/+$/, '')
    const lower = raw.toLowerCase()
    if (dir && lower.startsWith(dir.toLowerCase() + '/')) {
      raw = raw.slice(dir.length + 1)
    } else {
      const idx = lower.indexOf('/assets/')
      if (idx >= 0) raw = raw.slice(idx + 1)
    }
  }
  if (raw.startsWith('notes/')) raw = raw.slice('notes/'.length)
  return raw
}

/** Fallback display URL when no imageUrlFor helper was injected (tests / bare usage). */
export function defaultImageUrl(src, notesDir = '') {
  const logical = logicalImageSrc(src, notesDir)
  if (!logical) return ''
  if (/^(https?:|data:image\/|blob:)/i.test(logical)) return logical
  const dir = String(notesDir || '').replace(/\\/g, '/').replace(/\/+$/, '')
  if (!dir) return logical
  return dir + '/' + logical
}

function resolveImageDisplay(src, imageUrlFor, notesDir) {
  const logical = logicalImageSrc(src, notesDir)
  if (!logical) return ''
  if (typeof imageUrlFor === 'function') {
    try {
      const url = imageUrlFor(logical, notesDir)
      if (url) return url
    } catch {
      // fall through
    }
  }
  return defaultImageUrl(logical, notesDir)
}

function markdownDestination(src) {
  const value = String(src || '')
  if (!value) return ''
  if (/[\s<>]/.test(value)) {
    return '<' + value.replace(/</g, '%3C').replace(/>/g, '%3E') + '>'
  }
  return value.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

function serializeImage(state, node) {
  // A placeholder that is still uploading must never leak an empty ![]() into the note.
  if (node.attrs && node.attrs.uploading) return
  const src = logicalImageSrc(node.attrs.src)
  const alt = state.esc(String(node.attrs.alt || ''), false)
  let out = '![' + alt + '](' + markdownDestination(src)
  if (node.attrs.title) out += ' "' + String(node.attrs.title).replace(/"/g, '\\"') + '"'
  out += ')'
  state.write(out)
  state.closeBlock(node)
}

function serializeFencedCode(state, node, language) {
  const code = String(node.attrs.code != null ? node.attrs.code : node.textContent || '')
  const fence = fenceForCode(code)
  state.write(fence + String(language || '') + '\n')
  state.text(code, false)
  state.ensureNewLine()
  state.write(fence)
  state.closeBlock(node)
}

function serializeCodeBlock(state, node) {
  serializeFencedCode(state, node, node.attrs.language || '')
}

function serializeMermaid(state, node) {
  serializeFencedCode(state, node, 'mermaid')
}

// ---------------------------------------------------------------------------
// Table: simple GFM tables are serialized with our own cell writer (this avoids
// a delimiter-eating bug in tiptap-markdown when a cell starts with a bold /
// italic / strike mark); anything fancier (colspan, multiple blocks, hard
// breaks, body headers) falls back to inline HTML which Markdown keeps verbatim.
// ---------------------------------------------------------------------------

function tableIsSimpleMarkdown(node) {
  const rows = []
  let ok = true
  node.forEach((row) => {
    if (!ok) return
    if (row.type.name !== 'tableRow') {
      ok = false
      return
    }
    const cells = []
    row.forEach((cell) => cells.push(cell))
    rows.push({ row, cells })
  })
  if (!ok || !rows.length || !rows[0].cells.length) return false
  const columns = rows[0].cells.length
  for (let r = 0; r < rows.length; r++) {
    const { cells } = rows[r]
    if (cells.length !== columns) return false
    for (const cell of cells) {
      const expected = r === 0 ? 'tableHeader' : 'tableCell'
      if (cell.type.name !== expected) return false
      if (Number(cell.attrs.colspan || 1) !== 1 || Number(cell.attrs.rowspan || 1) !== 1) return false
      if (cell.childCount !== 1) return false
      const first = cell.firstChild
      if (!first || first.type.name !== 'paragraph') return false
      let hasHardBreak = false
      first.forEach((child) => {
        if (child.type.name === 'hardBreak') hasHardBreak = true
      })
      if (hasHardBreak) return false
    }
  }
  return true
}

function serializeTableCell(state, cell) {
  const paragraph = cell.firstChild
  if (!paragraph) return ''
  const cellState = new MarkdownSerializerState(state.nodes, state.marks, state.options)
  cellState.renderInline(paragraph)
  return cellState.out
    .replace(/\r?\n+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim()
}

function serializeTable(state, node) {
  if (!tableIsSimpleMarkdown(node)) {
    state.write(getHTMLFromFragment(Fragment.from(node), node.type.schema))
    state.closeBlock(node)
    return
  }
  const rows = []
  node.forEach((row) => {
    const cells = []
    row.forEach((cell) => cells.push(serializeTableCell(state, cell)))
    rows.push(cells)
  })
  const header = rows[0]
  const lines = [
    '| ' + header.join(' | ') + ' |',
    '| ' + header.map(() => '---').join(' | ') + ' |',
  ]
  for (let i = 1; i < rows.length; i++) lines.push('| ' + rows[i].join(' | ') + ' |')
  state.write(lines.join('\n'))
  state.closeBlock(node)
}

function tableToHTML(node) {
  return getHTMLFromFragment(Fragment.from(node), node.type.schema)
}

// ---------------------------------------------------------------------------
// Task list tightness: without a `tight` attribute on taskList, tiptap-markdown
// renders a blank line between every task item. Infer it from the DOM exactly
// like tiptap-markdown does for bullet/ordered lists and keep the attr in sync.
// ---------------------------------------------------------------------------

const TaskListTight = Extension.create({
  name: 'dnTaskListTight',
  addGlobalAttributes() {
    return [
      {
        types: ['taskList'],
        attributes: {
          tight: {
            default: true,
            parseHTML: (element) =>
              element.getAttribute('data-tight') !== 'false' && !element.querySelector('li > p'),
            renderHTML: (attributes) => (attributes.tight ? { 'data-tight': 'true' } : { 'data-tight': 'false' }),
          },
        },
      },
    ]
  },
})

// ---------------------------------------------------------------------------
// Markdown runtime: swap tiptap-markdown's serializer state for the stock
// prosemirror-markdown MarkdownSerializerState. tiptap-markdown drives the base
// state from a hand-rolled copy whose trimInline() drops the first character of
// a mark that opens a line; using the real state class keeps inline marks
// correct while still reading every extension's `storage.markdown` spec and
// keeping tiptap-markdown's Markdown parser / clipboard transforms untouched.
// ---------------------------------------------------------------------------

function patchMarkdownSerializer(editor) {
  const storage = editor.storage && editor.storage.markdown
  if (!storage || !storage.serializer) return
  if (storage.serializer && storage.serializer.__dnBaseState) return
  const original = storage.serializer
  const nodes = original.nodes
  const marks = original.marks
  const options = original.options || {}
  storage.serializer = {
    __dnBaseState: true,
    nodes,
    marks,
    options,
    serialize(content) {
      const state = new MarkdownSerializerState(nodes, marks, {
        hardBreakNodeName: 'hardBreak',
        tightLists: true,
        ...options,
      })
      state.renderContent(content)
      return state.out
    },
  }
}

const MarkdownRuntime = Extension.create({
  name: 'dnMarkdownRuntime',
  // Must run AFTER tiptap-markdown's Markdown extension (priority 50): its onBeforeCreate
  // installs editor.storage.markdown, and we replace the serializer it just created.
  priority: 10,
  onBeforeCreate() {
    try {
      patchMarkdownSerializer(this.editor)
    } catch (error) {
      // Never let a serialization patch prevent the editor from mounting.
      if (typeof console !== 'undefined') console.error('[dsh-notes] markdown serializer patch failed', error)
    }
  },
  onCreate() {
    try {
      patchMarkdownSerializer(this.editor)
    } catch (error) {
      if (typeof console !== 'undefined') console.error('[dsh-notes] markdown serializer patch failed', error)
    }
  },
})

// ---------------------------------------------------------------------------
// Image node: logical `assets/...` is stored in the node attrs (and serialized
// back to Markdown), while the NodeView resolves it through imageUrlFor() for
// display. Annotate, replace, remove and upload progress live in a hover
// toolbar; clicking the image itself also calls onAnnotate(src). A broken image
// shows a simple "加载失败" placeholder.
// ---------------------------------------------------------------------------

function createEl(tag, className, text) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text != null) el.textContent = text
  return el
}

function createButton(className, label, text, title) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.textContent = text
  if (label) button.dataset.act = label
  button.title = title || text
  button.setAttribute('aria-label', title || text)
  button.tabIndex = -1
  return button
}

function copyTextToClipboard(text) {
  const value = String(text == null ? '' : text)
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard.writeText(value).then(
      () => true,
      () => fallbackCopy(value),
    )
  }
  return Promise.resolve(fallbackCopy(value))
}

function fallbackCopy(value) {
  try {
    const area = document.createElement('textarea')
    area.value = value
    area.setAttribute('readonly', 'readonly')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand && document.execCommand('copy')
    document.body.removeChild(area)
    return Boolean(ok)
  } catch {
    return false
  }
}

function createImageView(node, editor, getPos, options) {
  const dom = createEl('div', 'dn-img')
  dom.setAttribute('data-dn-image', '')
  dom.contentEditable = 'false'

  const frame = createEl('div', 'dn-img-frame')
  const img = createEl('img', 'dn-img-el')
  img.draggable = false
  img.loading = 'lazy'
  img.decoding = 'async'
  img.alt = ''
  frame.appendChild(img)

  const loading = createEl('div', 'dn-img-loading')
  loading.hidden = true
  loading.appendChild(createEl('span', 'dn-spinner'))
  loading.appendChild(createEl('span', '', '正在上传…'))
  frame.appendChild(loading)

  const errorBox = createEl('div', 'dn-img-error', '加载失败')
  errorBox.setAttribute('role', 'status')
  errorBox.hidden = true
  frame.appendChild(errorBox)

  const toolbar = createEl('div', 'dn-img-toolbar')
  toolbar.contentEditable = 'false'
  toolbar.hidden = true
  const annotateBtn = createButton('dn-img-tool', 'annotate', '标注', '标注图片')
  const replaceBtn = createButton('dn-img-tool', 'replace', '替换', '替换图片')
  const removeBtn = createButton('dn-img-tool is-danger', 'remove', '删除', '删除图片')
  toolbar.append(annotateBtn, replaceBtn, removeBtn)

  const fileInput = document.createElement('input')
  fileInput.type = 'file'
  fileInput.accept = IMAGE_ACCEPT
  fileInput.className = 'dn-visually-hidden'
  fileInput.setAttribute('aria-hidden', 'true')

  dom.append(frame, toolbar, fileInput)

  let current = node
  let destroyed = false
  let busy = false
  let hovered = false
  let imageMenu = null
  let imageMenuCleanup = null
  let copying = false

  function closeImageMenu() {
    if (imageMenuCleanup) {
      imageMenuCleanup()
      imageMenuCleanup = null
    }
    if (imageMenu) {
      if (imageMenu.parentNode) imageMenu.parentNode.removeChild(imageMenu)
      imageMenu = null
    }
  }

  async function copyCurrentImage() {
    if (copying) return
    const src = img.currentSrc || img.getAttribute('src') || ''
    if (!src) return
    copying = true
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
        throw new Error('当前环境不支持写入图片剪贴板')
      }
      if (typeof img.decode === 'function') {
        try {
          await img.decode()
        } catch {
          // decode can reject for an already-decoded or lazily loaded image; the canvas below decides.
        }
      }
      const width = img.naturalWidth || img.width
      const height = img.naturalHeight || img.height
      if (!width || !height) throw new Error('图片尚未加载完成')
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('无法创建画布')
      ctx.drawImage(img, 0, 0, width, height)
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('无法生成图片')
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      if (!destroyed && typeof options.onNotice === 'function') options.onNotice('已复制图片（含标注）')
    } catch (error) {
      if (!destroyed && typeof options.onError === 'function') {
        options.onError('复制图片失败：' + (error && error.message ? error.message : '未知错误'))
      }
    } finally {
      copying = false
    }
  }

  function showImageMenu(x, y) {
    closeImageMenu()
    const menu = createEl('div', 'dn-img-menu')
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', '图片操作')
    menu.setAttribute('data-dn-theme', detectDarkTheme(img) ? 'dark' : 'light')
    const item = createEl('button', 'dn-img-menu-item')
    item.type = 'button'
    item.setAttribute('role', 'menuitem')
    item.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>'
    item.appendChild(createEl('span', 'dn-img-menu-label', '复制图片'))
    item.appendChild(createEl('span', 'dn-img-menu-hint', '含标注'))
    menu.appendChild(item)
    document.body.appendChild(menu)
    const rect = menu.getBoundingClientRect()
    const pad = 8
    const left = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad))
    const top = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad))
    menu.style.left = left + 'px'
    menu.style.top = top + 'px'
    item.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      closeImageMenu()
      copyCurrentImage()
    })
    const onPointerDown = (event) => {
      if (menu.contains(event.target)) return
      closeImageMenu()
    }
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeImageMenu()
    }
    const onScroll = (event) => {
      if (event && event.target instanceof Node && menu.contains(event.target)) return
      closeImageMenu()
    }
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', closeImageMenu)
    window.addEventListener('blur', closeImageMenu)
    imageMenu = menu
    imageMenuCleanup = () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', closeImageMenu)
      window.removeEventListener('blur', closeImageMenu)
    }
    try {
      item.focus({ preventScroll: true })
    } catch {
      // ignore
    }
  }

  function refresh() {
    if (imageMenu) closeImageMenu()
    const src = current.attrs.src || ''
    const url = resolveImageDisplay(src, options.imageUrlFor, options.notesDir)
    if (url) {
      if (img.getAttribute('src') !== url) {
        dom.classList.remove('is-broken')
        errorBox.hidden = true
        img.setAttribute('src', url)
      }
      img.alt = ''
    } else {
      img.removeAttribute('src')
      img.alt = ''
      dom.classList.remove('is-broken')
      errorBox.hidden = true
    }
    if (current.attrs.title) img.title = current.attrs.title
    else img.removeAttribute('title')
    const uploading = Boolean(busy || current.attrs.uploading)
    dom.classList.toggle('is-uploading', uploading)
    loading.hidden = !uploading
    syncToolbar()
  }

  function syncToolbar() {
    const editable = editor.isEditable
    const uploading = Boolean(busy || current.attrs.uploading)
    // Keep the toolbar in the DOM (pointer events matter) but hide it unless the image is
    // hovered / focused / selected and the editor is editable; CSS also hides it in readOnly.
    const active = editable && !uploading && (hovered || dom.classList.contains('is-selected') || dom.contains(document.activeElement))
    toolbar.hidden = !active
  }

  function updateAttrs(patch) {
    const pos = getPos()
    if (typeof pos !== 'number') return
    const next = { ...current.attrs, ...patch }
    const tr = editor.state.tr.setNodeMarkup(pos, undefined, next)
    editor.view.dispatch(tr)
  }

  function selectImage() {
    const pos = getPos()
    if (typeof pos === 'number') {
      try {
        editor.commands.setNodeSelection(pos)
      } catch {
        // ignore: selection is best-effort
      }
    }
  }

  function annotate() {
    if (!editor.isEditable || busy || current.attrs.uploading || !current.attrs.src) return
    selectImage()
    const fn = options.onAnnotate
    if (typeof fn === 'function') fn(current.attrs.src)
  }

  img.addEventListener('load', () => {
    dom.classList.remove('is-broken')
    errorBox.hidden = true
  })
  img.addEventListener('error', () => {
    if (!img.getAttribute('src')) return
    dom.classList.add('is-broken')
    errorBox.hidden = false
  })
  img.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    annotate()
  })
  frame.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (busy || current.attrs.uploading || !current.attrs.src || dom.classList.contains('is-broken')) return
    showImageMenu(event.clientX, event.clientY)
  })
  dom.addEventListener('mouseenter', () => {
    hovered = true
    syncToolbar()
  })
  dom.addEventListener('mouseleave', () => {
    hovered = false
    syncToolbar()
  })
  dom.addEventListener('focusin', syncToolbar)
  dom.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!destroyed) syncToolbar()
    }, 0)
  })

  toolbar.addEventListener('mousedown', (event) => {
    // Keep the editor selection intact while clicking toolbar buttons.
    event.preventDefault()
    event.stopPropagation()
  })
  toolbar.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const button = event.target && event.target.closest ? event.target.closest('button[data-act]') : null
    if (!button || !editor.isEditable) return
    const act = button.dataset.act
    if (act === 'annotate') {
      annotate()
    } else if (act === 'replace') {
      if (busy) return
      try {
        fileInput.value = ''
      } catch {
        // ignore
      }
      fileInput.click()
    } else if (act === 'remove') {
      const pos = getPos()
      if (typeof pos !== 'number') return
      const size = current.nodeSize || 1
      editor.chain().focus().deleteRange({ from: pos, to: pos + size }).run()
    }
  })

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0]
    try {
      fileInput.value = ''
    } catch {
      // ignore
    }
    if (!file || busy || !editor.isEditable) return
    if (typeof options.uploadImage !== 'function') {
      if (typeof options.onError === 'function') options.onError('当前环境不支持上传图片')
      return
    }
    busy = true
    refresh()
    try {
      const nextSrc = await options.uploadImage(file)
      if (destroyed) return
      if (!nextSrc) throw new Error('图片保存失败')
      updateAttrs({ src: nextSrc })
    } catch (error) {
      if (!destroyed && typeof options.onError === 'function') {
        options.onError(error && error.message ? error.message : '图片上传失败')
      }
    } finally {
      busy = false
      if (!destroyed) refresh()
    }
  })

  refresh()

  return {
    dom,
    contentDOM: null,
    update(updatedNode) {
      if (updatedNode.type.name !== 'image') return false
      current = updatedNode
      refresh()
      return true
    },
    selectNode() {
      dom.classList.add('is-selected')
      syncToolbar()
    },
    deselectNode() {
      dom.classList.remove('is-selected')
      syncToolbar()
    },
    stopEvent() {
      return true
    },
    ignoreMutation() {
      return true
    },
    destroy() {
      destroyed = true
      closeImageMenu()
    },
  }
}

// ---------------------------------------------------------------------------
// Mermaid atom node: stores the source in attrs.code, Markdown is a
// ```mermaid fence. The NodeView renders asynchronously via mermaid.render()
// with a render token so stale results are dropped; failures keep the source
// visible. Click / Enter / toolbar button opens an inline source editor.
// ---------------------------------------------------------------------------

let mermaidLoadPromise = null
let mermaidRenderSeq = 0
let mermaidConfigKey = ''
let mermaidRenderChain = Promise.resolve()

// Mermaid is by far the most expensive thing a note can contain. A large
// flowchart blocks the main thread while dagre lays it out, so opening a note
// should not synchronously render every diagram:
//   1. rendered SVGs are cached by (source, theme, label mode) in memory and
//      in a bounded localStorage index, so reopening / refreshing a note is
//      instant and doesn't even load Mermaid on a hit;
//   2. the NodeView defers work until the diagram approaches the viewport and
//      yields a frame before starting so the note paints first;
//   3. renders are serialized so several diagrams don't fight for the thread;
//   4. large charts switch from HTML labels to lighter SVG labels.
const MERMAID_CACHE_VERSION = 3
const MERMAID_CACHE_PREFIX = 'dn:mermaid:v' + MERMAID_CACHE_VERSION + ':'
const MERMAID_CACHE_INDEX = 'dn:mermaid:index:v' + MERMAID_CACHE_VERSION
const MERMAID_CACHE_MAX_ENTRIES = 24
const MERMAID_CACHE_MAX_CHARS = 1800000
const MERMAID_CACHE_MAX_ENTRY_CHARS = 500000
const mermaidMemoryCache = new Map()

function hashMermaidCode(text) {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ c, 0x85ebca6b)
  }
  return (h1 >>> 0).toString(36) + '-' + (h2 >>> 0).toString(36) + '-' + text.length.toString(36)
}

// Large flowcharts get SVG labels (no foreignObject measuring) which is much
// cheaper for dagre/mermaid to lay out. Small diagrams keep richer HTML labels.
export function isLargeMermaid(code) {
  const text = String(code || '')
  if (text.length > 600) return true
  const edges = (text.match(/(?:-->|---|-\.->|==>|-\.-)/g) || []).length
  return edges > 10
}

export function mermaidCacheKeyFor(code, dark) {
  return (
    (dark ? 'dark' : 'light') +
    ':' +
    (isLargeMermaid(code) ? 'svg' : 'html') +
    ':' +
    hashMermaidCode(String(code || ''))
  )
}

function cacheStorageKey(key) {
  return MERMAID_CACHE_PREFIX + key
}

function readMermaidCacheIndex() {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(MERMAID_CACHE_INDEX)
    const list = raw ? JSON.parse(raw) : []
    return Array.isArray(list) ? list.filter((item) => item && typeof item.key === 'string' && typeof item.at === 'number') : []
  } catch {
    return []
  }
}

function touchMermaidCacheIndex(key, chars) {
  try {
    if (typeof localStorage === 'undefined') return
    const index = readMermaidCacheIndex().filter((item) => item.key !== key)
    index.push({ key, chars, at: Date.now() })
    index.sort((a, b) => a.at - b.at)
    let total = index.reduce((sum, item) => sum + (item.chars || 0), 0)
    while (index.length > MERMAID_CACHE_MAX_ENTRIES || total > MERMAID_CACHE_MAX_CHARS) {
      const oldest = index.shift()
      if (!oldest) break
      total -= oldest.chars || 0
      try {
        localStorage.removeItem(cacheStorageKey(oldest.key))
      } catch {
        // ignore
      }
    }
    localStorage.setItem(MERMAID_CACHE_INDEX, JSON.stringify(index))
  } catch {
    // Storage can be disabled or full; the in-memory cache still works.
  }
}

// Synchronous on purpose: a cache hit must paint before the first await.
export function lookupMermaidSvg(code, dark) {
  const key = mermaidCacheKeyFor(code, dark)
  if (mermaidMemoryCache.has(key)) {
    const svg = mermaidMemoryCache.get(key)
    mermaidMemoryCache.delete(key)
    if (typeof svg === 'string' && /<svg[\s>]/i.test(svg)) {
      mermaidMemoryCache.set(key, svg)
      return svg
    }
  }
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(cacheStorageKey(key))
    if (!raw) return null
    const item = JSON.parse(raw)
    const svg = item && typeof item.svg === 'string' ? item.svg : ''
    if (!svg || !/<svg[\s>]/i.test(svg)) {
      try {
        localStorage.removeItem(cacheStorageKey(key))
      } catch {
        // ignore
      }
      return null
    }
    mermaidMemoryCache.delete(key)
    mermaidMemoryCache.set(key, svg)
    if (mermaidMemoryCache.size > 40) mermaidMemoryCache.delete(mermaidMemoryCache.keys().next().value)
    touchMermaidCacheIndex(key, item.chars || svg.length)
    return svg
  } catch {
    return null
  }
}

export function storeMermaidSvg(code, dark, svg) {
  if (typeof svg !== 'string' || !svg || !/<svg[\s>]/i.test(svg)) return
  const key = mermaidCacheKeyFor(code, dark)
  mermaidMemoryCache.delete(key)
  mermaidMemoryCache.set(key, svg)
  if (mermaidMemoryCache.size > 40) mermaidMemoryCache.delete(mermaidMemoryCache.keys().next().value)
  if (svg.length > MERMAID_CACHE_MAX_ENTRY_CHARS) return
  const chars = svg.length + 64
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(cacheStorageKey(key), JSON.stringify({ svg, chars }))
    touchMermaidCacheIndex(key, chars)
  } catch {
    // ignore quota failures
  }
}

function nextMermaidFrame() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(resolve, 0))
    } else {
      setTimeout(resolve, 0)
    }
  })
}

function enqueueMermaidRender(job) {
  const run = mermaidRenderChain.then(nextMermaidFrame).then(job)
  mermaidRenderChain = run.then(() => undefined, () => undefined)
  return run
}

function loadMermaid() {
  if (!mermaidLoadPromise) {
    mermaidLoadPromise = import('mermaid')
      .then((mod) => mod.default || mod)
      .catch((error) => {
        mermaidLoadPromise = null
        throw error
      })
  }
  return mermaidLoadPromise
}

function detectDarkTheme(el) {
  try {
    const holder = el && el.closest ? el.closest('[data-dn-theme]') : null
    if (holder) return holder.getAttribute('data-dn-theme') === 'dark'
    if (typeof document !== 'undefined') {
      const root = document.documentElement
      if (!root) return false
      // DSH applies its own dark theme on <body> and marks the source on <html>.
      if (root.hasAttribute('data-ds-dark-theme')
        || (document.body && document.body.hasAttribute('data-ds-dark-theme'))) return true
      if (root.hasAttribute('data-ds-theme-source')) return false
      if (root.getAttribute('data-theme') === 'dark' || root.getAttribute('data-dn-theme') === 'dark') return true
      if (root.classList && root.classList.contains('dark')) return true
    }
  } catch {
    // ignore
  }
  return false
}

async function renderMermaidSvg(code, dark) {
  const mermaid = await loadMermaid()
  const htmlLabels = !isLargeMermaid(code)
  const configKey = (dark ? 'dark' : 'light') + ':' + (htmlLabels ? 'html' : 'svg')
  return enqueueMermaidRender(async () => {
    if (mermaid && typeof mermaid.initialize === 'function' && mermaidConfigKey !== configKey) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: dark ? 'dark' : 'default',
        fontFamily: 'inherit',
        suppressErrorRendering: true,
        flowchart: { htmlLabels, useMaxWidth: true },
        sequence: { useMaxWidth: true },
      })
      mermaidConfigKey = configKey
    }
    const id = 'dn-mermaid-' + (++mermaidRenderSeq) + '-' + Math.random().toString(36).slice(2, 8)
    try {
      const result = await mermaid.render(id, code)
      const svg = result && typeof result === 'object' ? result.svg : result
      return String(svg || '')
    } catch (error) {
      // mermaid sometimes leaves its temporary container in the document on parse errors.
      try {
        for (const selector of ['#d' + id, '#' + id]) {
          const stray = document.querySelector(selector)
          if (stray && stray.parentNode) stray.parentNode.removeChild(stray)
        }
      } catch {
        // ignore cleanup failures
      }
      throw error
    }
  })
}

function createMermaidView(node, editor, getPos, options) {
  const dom = createEl('div', 'dn-mermaid')
  dom.setAttribute('data-type', 'mermaid')
  dom.setAttribute('data-code', String(node.attrs.code || ''))
  dom.contentEditable = 'false'

  const head = createEl('div', 'dn-mermaid-head')
  const tag = createEl('span', 'dn-mermaid-tag', 'Mermaid')
  const actions = createEl('div', 'dn-mermaid-actions')
  const editBtn = createButton('dn-mermaid-btn', 'edit', '编辑源码', '编辑 Mermaid 源码')
  const copyBtn = createButton('dn-mermaid-btn', 'copy', '复制源码', '复制 Mermaid 源码')
  const retryBtn = createButton('dn-mermaid-btn', 'retry', '重试', '重新渲染 Mermaid')
  actions.append(editBtn, copyBtn, retryBtn)
  head.append(tag, actions)

  const body = createEl('div', 'dn-mermaid-body')
  body.tabIndex = 0
  body.setAttribute('role', 'button')
  body.title = '点击编辑 Mermaid 源码'
  dom.append(head, body)

  let current = node
  let destroyed = false
  let editing = false
  let token = 0
  let textarea = null
  let lastSvg = null
  let lastSvgCode = null
  let lastSvgDark = null
  let copiedTimer = 0
  let retryTimer = 0
  let revealed = false
  let observer = null

  function setBodyMode(mode) {
    body.className = 'dn-mermaid-body' + (mode ? ' is-' + mode : '')
    if (mode === 'editing') {
      body.removeAttribute('role')
      body.removeAttribute('tabindex')
      body.removeAttribute('title')
    } else {
      body.setAttribute('role', 'button')
      body.tabIndex = 0
      body.title = '点击编辑 Mermaid 源码'
    }
  }

  function showLoading() {
    body.innerHTML = ''
    setBodyMode('loading')
    const box = createEl('div', 'dn-mermaid-loading')
    box.append(createEl('span', 'dn-spinner'), createEl('span', '', '正在渲染 Mermaid 图表…'))
    body.appendChild(box)
  }

  function showSvg(svg) {
    body.innerHTML = svg
    setBodyMode('rendered')
  }

  function showPending() {
    body.innerHTML = ''
    setBodyMode('pending')
    body.appendChild(createEl('div', 'dn-mermaid-pending', 'Mermaid 图表将在滚动到此处时渲染'))
  }

  function disconnectObserver() {
    if (!observer) return
    try {
      observer.disconnect()
    } catch {
      // ignore
    }
    observer = null
  }

  function observeVisibility() {
    if (revealed || destroyed) return
    if (typeof IntersectionObserver === 'undefined') {
      render()
      return
    }
    if (observer) return
    try {
      observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return
          disconnectObserver()
          render()
        },
        { rootMargin: '240px 0px' },
      )
      observer.observe(dom)
    } catch {
      disconnectObserver()
      render()
    }
  }

  // First paint: show a cached SVG immediately when possible, otherwise keep a
  // lightweight placeholder until the diagram is close to the viewport.
  function prime() {
    const code = String(current.attrs.code || '')
    const dark = detectDarkTheme(dom)
    if (!code.trim()) {
      render()
      return
    }
    const cached = lookupMermaidSvg(code, dark)
    if (cached) {
      revealed = true
      lastSvg = cached
      lastSvgCode = code
      lastSvgDark = dark
      showSvg(cached)
      return
    }
    showPending()
    observeVisibility()
  }

  function showError(message) {
    body.innerHTML = ''
    setBodyMode('error')
    const box = createEl('div', 'dn-mermaid-error')
    const title = createEl('div', 'dn-mermaid-error-title', 'Mermaid 渲染失败')
    const detail = createEl('pre', 'dn-mermaid-error-msg', String(message || '渲染失败'))
    const actionsRow = createEl('div', 'dn-mermaid-error-actions')
    const retry = createButton('dn-mermaid-inline-btn', 'retry-inline', '重试', '重新渲染')
    const edit = createButton('dn-mermaid-inline-btn', 'edit-inline', '编辑源码', '编辑 Mermaid 源码')
    retry.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      render(true)
    })
    edit.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      startEdit()
    })
    actionsRow.append(retry, edit)
    box.append(title, detail, actionsRow)
    body.appendChild(box)
  }

  function updateButtons() {
    const editable = editor.isEditable
    editBtn.hidden = !editable
    copyBtn.hidden = false
    retryBtn.hidden = true
    if (editing) {
      editBtn.hidden = true
      copyBtn.hidden = true
      retryBtn.hidden = true
    }
  }

  async function render(force = false) {
    if (destroyed) return
    revealed = true
    disconnectObserver()
    const code = String(current.attrs.code || '')
    const dark = detectDarkTheme(dom)
    if (!code.trim()) {
      token += 1
      lastSvg = null
      if (!editing) showError('源码为空')
      return
    }
    if (!force) {
      if (lastSvg && lastSvgCode === code && lastSvgDark === dark) {
        if (!editing) showSvg(lastSvg)
        return
      }
      const cached = lookupMermaidSvg(code, dark)
      if (cached) {
        lastSvg = cached
        lastSvgCode = code
        lastSvgDark = dark
        if (!editing) showSvg(cached)
        return
      }
    }
    const myToken = ++token
    if (!editing) showLoading()
    try {
      const svg = await renderMermaidSvg(code, dark)
      if (destroyed || myToken !== token || editing) return
      if (!svg || !/<svg[\s>]/i.test(svg)) throw new Error('未生成有效的 SVG')
      storeMermaidSvg(code, dark, svg)
      lastSvg = svg
      lastSvgCode = code
      lastSvgDark = dark
      showSvg(svg)
    } catch (error) {
      if (destroyed || myToken !== token || editing) return
      lastSvg = null
      lastSvgCode = null
      lastSvgDark = null
      const message = error && error.message ? String(error.message) : '渲染失败'
      showError(message.trim().length > 600 ? message.trim().slice(0, 600) + '…' : message)
    }
  }

  function startEdit() {
    if (!editor.isEditable || editing) return
    editing = true
    token += 1
    revealed = true
    disconnectObserver()
    dom.classList.add('is-editing')
    updateButtons()
    body.innerHTML = ''
    setBodyMode('editing')

    const editorBox = createEl('div', 'dn-mermaid-editor')
    const ta = document.createElement('textarea')
    ta.className = 'dn-mermaid-input'
    ta.value = String(current.attrs.code || '')
    ta.spellcheck = false
    ta.rows = 8
    ta.setAttribute('aria-label', 'Mermaid 源码')
    ta.setAttribute('placeholder', MERMAID_DEFAULT_CODE)

    const bar = createEl('div', 'dn-mermaid-editor-actions')
    const hint = createEl('span', 'dn-mermaid-hint', 'Ctrl/⌘ + Enter 应用 · Esc 取消')
    const cancelBtn = createButton('dn-mermaid-btn', 'cancel', '取消', '取消编辑')
    const applyBtn = createButton('dn-mermaid-btn is-primary', 'apply', '应用', '应用源码')
    bar.append(hint, cancelBtn, applyBtn)
    editorBox.append(ta, bar)
    body.appendChild(editorBox)
    textarea = ta

    ta.addEventListener('keydown', (event) => {
      event.stopPropagation()
      if (event.key === 'Escape') {
        event.preventDefault()
        cancelEdit()
      } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault()
        applyEdit()
      } else if (event.key === 'Tab') {
        event.preventDefault()
        const start = ta.selectionStart
        const end = ta.selectionEnd
        ta.value = ta.value.slice(0, start) + '  ' + ta.value.slice(end)
        ta.selectionStart = ta.selectionEnd = start + 2
      }
    })
    ta.addEventListener('input', (event) => event.stopPropagation())
    cancelBtn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      cancelEdit()
    })
    applyBtn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      applyEdit()
    })
    setTimeout(() => {
      if (destroyed || textarea !== ta) return
      try {
        ta.focus()
        const end = ta.value.length
        ta.setSelectionRange(end, end)
      } catch {
        // ignore
      }
    }, 0)
  }

  function leaveEditMode() {
    editing = false
    textarea = null
    dom.classList.remove('is-editing')
    updateButtons()
  }

  function applyEdit() {
    if (!editing || !textarea) return
    const nextCode = textarea.value.replace(/\r\n?/g, '\n')
    const prevCode = String(current.attrs.code || '')
    leaveEditMode()
    if (nextCode === prevCode) {
      render()
      return
    }
    const pos = getPos()
    if (typeof pos !== 'number') {
      render()
      return
    }
    try {
      editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, code: nextCode }))
    } catch (error) {
      if (typeof options.onError === 'function') {
        options.onError(error && error.message ? error.message : '更新 Mermaid 源码失败')
      }
      render()
    }
  }

  function cancelEdit() {
    if (!editing) return
    leaveEditMode()
    render()
  }

  function copySource() {
    const code = String(current.attrs.code || '')
    copyTextToClipboard(code).then((ok) => {
      if (destroyed) return
      if (!ok) {
        if (typeof options.onError === 'function') options.onError('复制失败，请手动选择源码复制')
        return
      }
      copyBtn.textContent = '已复制'
      copyBtn.classList.add('is-copied')
      clearTimeout(copiedTimer)
      copiedTimer = setTimeout(() => {
        if (destroyed) return
        copyBtn.textContent = '复制源码'
        copyBtn.classList.remove('is-copied')
      }, 1400)
    })
  }

  actions.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  actions.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const button = event.target && event.target.closest ? event.target.closest('button[data-act]') : null
    if (!button) return
    const act = button.dataset.act
    if (act === 'edit') startEdit()
    else if (act === 'copy') copySource()
    else if (act === 'retry') render(true)
  })
  body.addEventListener('click', (event) => {
    if (editing) return
    const target = event.target
    if (target && target.closest && (target.closest('.dn-mermaid-editor') || target.closest('button'))) return
    event.preventDefault()
    event.stopPropagation()
    if (editor.isEditable) startEdit()
  })
  body.addEventListener('keydown', (event) => {
    if (editing) return
    if (event.key === 'Enter' || event.key === ' ') {
      if (event.target === body) {
        event.preventDefault()
        event.stopPropagation()
        if (editor.isEditable) startEdit()
      }
    }
  })

  let themeObserver = null
  if (typeof MutationObserver !== 'undefined') {
    try {
      const target = (dom.closest && dom.closest('[data-dn-theme]')) || document.documentElement
      if (target) {
        themeObserver = new MutationObserver(() => {
          if (destroyed || editing) return
          const dark = detectDarkTheme(dom)
          if (lastSvgDark !== null && dark !== lastSvgDark) render()
        })
        themeObserver.observe(target, { attributes: true, attributeFilter: ['data-dn-theme', 'data-theme', 'class'] })
      }
    } catch {
      themeObserver = null
    }
  }

  updateButtons()
  prime()

  return {
    dom,
    contentDOM: null,
    update(updatedNode) {
      if (updatedNode.type.name !== 'mermaid') return false
      const prevCode = String(current.attrs.code || '')
      current = updatedNode
      dom.setAttribute('data-code', String(updatedNode.attrs.code || ''))
      if (editing && textarea) {
        const nextCode = String(updatedNode.attrs.code || '')
        if (textarea.value !== nextCode) textarea.value = nextCode
        return true
      }
      if (prevCode !== String(updatedNode.attrs.code || '')) {
        if (!revealed) prime()
        else render()
      }
      return true
    },
    selectNode() {
      dom.classList.add('is-selected')
    },
    deselectNode() {
      dom.classList.remove('is-selected')
    },
    stopEvent(event) {
      // Let textarea / inline buttons behave natively; keep everything else away from ProseMirror.
      const target = event && event.target
      if (target && target.closest && target.closest('.dn-mermaid-editor')) return false
      return true
    },
    ignoreMutation() {
      return true
    },
    destroy() {
      destroyed = true
      token += 1
      disconnectObserver()
      clearTimeout(copiedTimer)
      clearTimeout(retryTimer)
      if (themeObserver) {
        try {
          themeObserver.disconnect()
        } catch {
          // ignore
        }
        themeObserver = null
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Code block NodeView: language <select> + copy button above the highlighted
// <pre><code> that lowlight decorates. The Markdown fence keeps attrs.language.
// ---------------------------------------------------------------------------

function createCodeBlockView(node, editor, getPos, options) {
  const dom = createEl('div', 'dn-codeblock')
  dom.setAttribute('data-dn-codeblock', '')

  const bar = createEl('div', 'dn-codeblock-bar')
  bar.contentEditable = 'false'
  const langSelect = createEl('select', 'dn-codeblock-lang')
  langSelect.setAttribute('aria-label', '代码语言')
  langSelect.title = '选择代码语言'
  langSelect.tabIndex = -1
  for (const item of CODE_LANGUAGES) {
    const option = document.createElement('option')
    option.value = item.value
    option.textContent = item.label
    langSelect.appendChild(option)
  }
  const copyBtn = createButton('dn-codeblock-copy', 'copy', '复制', '复制代码')
  bar.append(langSelect, copyBtn)

  const pre = createEl('pre', 'dn-codeblock-pre')
  const code = createEl('code', 'dn-codeblock-code')
  pre.appendChild(code)
  dom.append(bar, pre)

  let current = node
  let destroyed = false
  let copiedTimer = 0

  function syncLanguage() {
    const raw = String(current.attrs.language || '')
    const canonical = canonicalLanguage(raw)
    let extra = null
    for (const option of Array.from(langSelect.options)) {
      if (option.dataset && option.dataset.extra === '1') extra = option
    }
    const hasCanonical = Array.from(langSelect.options).some(
      (option) => option.dataset && option.dataset.extra !== '1' && option.value === canonical,
    )
    if (!hasCanonical && raw) {
      if (!extra) {
        extra = document.createElement('option')
        extra.dataset.extra = '1'
        langSelect.appendChild(extra)
      }
      extra.value = raw
      extra.textContent = raw
    } else if (extra) {
      extra.remove()
      extra = null
    }
    langSelect.value = !hasCanonical && raw ? raw : canonical
    code.className = 'dn-codeblock-code' + (raw ? ' language-' + raw.replace(/[^a-zA-Z0-9_+-]/g, '') : '')
  }

  langSelect.addEventListener('mousedown', (event) => event.stopPropagation())
  langSelect.addEventListener('click', (event) => event.stopPropagation())
  langSelect.addEventListener('change', () => {
    const pos = getPos()
    if (typeof pos !== 'number') return
    const language = langSelect.value ? langSelect.value : null
    if ((current.attrs.language || null) === language) return
    try {
      editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, language }))
    } catch (error) {
      if (typeof options.onError === 'function') {
        options.onError(error && error.message ? error.message : '修改代码语言失败')
      }
    }
  })

  function copyCode() {
    const text = current.textContent || ''
    copyTextToClipboard(text).then((ok) => {
      if (destroyed) return
      if (!ok) {
        if (typeof options.onError === 'function') options.onError('复制失败，请手动选择代码复制')
        return
      }
      copyBtn.textContent = '已复制'
      copyBtn.classList.add('is-copied')
      clearTimeout(copiedTimer)
      copiedTimer = setTimeout(() => {
        if (destroyed) return
        copyBtn.textContent = '复制'
        copyBtn.classList.remove('is-copied')
      }, 1400)
    })
  }

  bar.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  bar.addEventListener('click', (event) => {
    const button = event.target && event.target.closest ? event.target.closest('button[data-act]') : null
    if (!button) return
    event.preventDefault()
    event.stopPropagation()
    if (button.dataset.act === 'copy') copyCode()
  })

  syncLanguage()

  return {
    dom,
    contentDOM: code,
    update(updatedNode) {
      if (updatedNode.type.name !== 'codeBlock') return false
      current = updatedNode
      syncLanguage()
      return true
    },
    stopEvent(event) {
      const target = event && event.target
      return Boolean(target && target.closest && target.closest('.dn-codeblock-bar'))
    },
    ignoreMutation(mutation) {
      if (!mutation) return false
      const target = mutation.target
      if (target === bar || (bar.contains && bar.contains(target))) return true
      if (mutation.type === 'attributes' && (target === code || target === pre || target === dom)) return true
      return false
    },
    destroy() {
      destroyed = true
      clearTimeout(copiedTimer)
    },
  }
}

// ---------------------------------------------------------------------------
// Extensions
// ---------------------------------------------------------------------------

function buildImageExtension() {
  return Image.extend({
    addOptions() {
      return {
        ...this.parent?.(),
        inline: false,
        allowBase64: true,
        HTMLAttributes: { class: 'dn-image' },
        notesDir: '',
        imageUrlFor: null,
        onAnnotate: null,
        onError: null,
        onNotice: null,
        uploadImage: null,
      }
    },
    addAttributes() {
      const options = this.options || {}
      return {
        ...this.parent?.(),
        src: {
          default: null,
          parseHTML: (element) => logicalImageSrc(element.getAttribute('src') || '', options.notesDir),
          renderHTML: (attributes) => {
            if (!attributes.src) return {}
            const display = resolveImageDisplay(attributes.src, options.imageUrlFor, options.notesDir)
            return display ? { src: display } : {}
          },
        },
        // Transient editor-only flags (never serialized to Markdown; renderHTML omits them).
        uploading: { default: false, parseHTML: () => false, renderHTML: () => ({}) },
        uploadId: { default: null, parseHTML: () => null, renderHTML: () => ({}) },
      }
    },
    parseHTML() {
      return [{ tag: 'img[src]' }]
    },
    renderHTML({ HTMLAttributes }) {
      return ['img', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)]
    },
    addStorage() {
      return { markdown: { serialize: serializeImage } }
    },
    addNodeView() {
      if (this.options && this.options.disableNodeViews) return null
      return (props) => createImageView(props.node, props.editor, props.getPos, this.options)
    },
  })
}

function buildMermaidExtension() {
  return Node.create({
    name: 'mermaid',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,
    priority: 200,
    addOptions() {
      return { notesDir: '', onError: null, disableNodeViews: false }
    },
    addAttributes() {
      return {
        code: {
          default: '',
          parseHTML: (element) => {
            if (element.tagName === 'PRE') {
              const codeEl = element.querySelector('code')
              return (codeEl ? codeEl.textContent : element.textContent) || ''
            }
            const attr = element.getAttribute('data-code')
            return attr != null ? attr : element.textContent || ''
          },
          renderHTML: (attributes) => ({ 'data-code': attributes.code || '' }),
        },
      }
    },
    parseHTML() {
      return [
        {
          tag: 'pre',
          priority: 1000,
          getAttrs: (element) => {
            const codeEl = Array.from(element.children || []).find((child) => child.tagName === 'CODE') || element.querySelector('code')
            if (!codeEl) return false
            const className = codeEl.getAttribute('class') || ''
            if (!/(?:^|\s)language-mermaid(?:\s|$)/.test(className)) return false
            return { code: codeEl.textContent || '' }
          },
        },
        { tag: 'div[data-type="mermaid"]', priority: 1000 },
      ]
    },
    renderHTML({ HTMLAttributes }) {
      return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'mermaid' })]
    },
    addStorage() {
      return { markdown: { serialize: serializeMermaid } }
    },
    addNodeView() {
      if (this.options && this.options.disableNodeViews) return null
      return (props) => createMermaidView(props.node, props.editor, props.getPos, this.options)
    },
  })
}

function buildTableExtension() {
  return Table.extend({
    addOptions() {
      return {
        ...this.parent?.(),
        resizable: false,
        renderWrapper: true,
        View: null,
        HTMLAttributes: { class: 'dn-table' },
      }
    },
    addStorage() {
      return { markdown: { serialize: serializeTable } }
    },
  })
}

function buildCodeBlockExtension() {
  return CodeBlockLowlight.extend({
    addOptions() {
      return { ...this.parent?.(), onError: null, disableNodeViews: false }
    },
    addStorage() {
      return { ...(this.parent?.() || {}), markdown: { serialize: serializeCodeBlock } }
    },
    addNodeView() {
      if (this.options && this.options.disableNodeViews) return null
      return (props) => createCodeBlockView(props.node, props.editor, props.getPos, this.options)
    },
  })
}

/**
 * Build the TipTap extension list shared by NoteEditor and the round-trip test.
 *
 * @param {object} [options]
 * @param {string} [options.notesDir] absolute notes directory (for resolving uploaded images)
 * @param {string} [options.placeholder] placeholder text for empty docs / empty blocks
 * @param {(src: string, notesDir: string) => string} [options.imageUrlFor] display URL resolver
 * @param {(src: string) => void} [options.onAnnotate] called when an image is clicked / 标注 clicked
 * @param {(message: string) => void} [options.onError] user-facing error sink
 * @param {(message: string) => void} [options.onNotice] user-facing success/info sink
 * @param {(file: File) => Promise<string>} [options.uploadImage] uploads a File, resolves logical assets path
 * @param {boolean} [options.disableNodeViews] skip browser NodeViews (headless tests)
 */
export function createEditorExtensions(options = {}) {
  const {
    notesDir = '',
    placeholder = DEFAULT_PLACEHOLDER,
    imageUrlFor = null,
    onAnnotate = null,
    onError = null,
    onNotice = null,
    uploadImage = null,
    disableNodeViews = false,
  } = options

  return [
    MarkdownRuntime,
    Markdown.configure({
      html: true,
      tightLists: true,
      bulletListMarker: '-',
      linkify: false,
      breaks: false,
      transformPastedText: true,
      transformCopiedText: true,
    }),
    StarterKit.configure({
      codeBlock: false,
      link: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
    }),
    Link.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
      defaultProtocol: 'https',
      HTMLAttributes: { class: 'dn-link', rel: 'noopener noreferrer nofollow', target: '_blank' },
    }),
    Placeholder.configure({
      placeholder,
      emptyEditorClass: 'is-editor-empty',
      emptyNodeClass: 'is-empty',
      showOnlyWhenEditable: true,
      showOnlyCurrent: true,
    }),
    TaskListTight,
    TaskList.configure({ HTMLAttributes: { class: 'dn-task-list' } }),
    TaskItem.configure({ nested: true, HTMLAttributes: { class: 'dn-task-item' } }),
    buildImageExtension().configure({
      notesDir,
      imageUrlFor,
      onAnnotate,
      onError,
      onNotice,
      uploadImage,
      disableNodeViews,
    }),
    buildTableExtension(),
    TableRow,
    TableHeader,
    TableCell,
    buildCodeBlockExtension().configure({
      lowlight,
      defaultLanguage: null,
      languageClassPrefix: 'language-',
      onError,
      disableNodeViews,
    }),
    buildMermaidExtension().configure({ notesDir, onError, disableNodeViews }),
  ]
}

/** Convenience for the editor: read the current Markdown out of an editor. */
export function getMarkdownFromEditor(editor) {
  if (!editor || editor.isDestroyed) return ''
  try {
    return editor.storage.markdown.getMarkdown()
  } catch {
    return ''
  }
}

/** Convenience for the editor: replace content from Markdown without emitting an update. */
export function setMarkdownOnEditor(editor, markdown) {
  if (!editor || editor.isDestroyed) return
  const value = markdown == null ? '' : String(markdown)
  try {
    editor.commands.setContent(value, { emitUpdate: false })
  } catch {
    editor.commands.setContent(value)
  }
}

export { tableToHTML }
