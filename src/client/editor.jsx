// editor.jsx — dsh-notes WYSIWYG Markdown editor component.
//
// NoteEditor renders a Notion-style TipTap surface whose only storage format is Markdown
// (initialMarkdown -> editor -> onChange(markdown)). The extension list, custom image /
// mermaid / code-block nodes and the Markdown (de)serialization live in
// ./editor-extensions.jsx so the same code can be exercised headlessly by
// tests/editor-roundtrip.mjs. This file only adds the React shell: toolbar, bubble menu,
// slash command menu, drag handle, image upload plumbing and the imperative ref.

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { DragHandle } from '@tiptap/extension-drag-handle-react'
import editorCss from './editor.css'
import { MAX_IMAGE_BYTES, imageUrlFor, isSupportedImage, uploadImageFile } from './api.js'
import {
  DEFAULT_PLACEHOLDER,
  IMAGE_ACCEPT,
  MERMAID_DEFAULT_CODE,
  createEditorExtensions,
  getMarkdownFromEditor,
  setMarkdownOnEditor,
} from './editor-extensions.jsx'
import {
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
} from './block-actions.js'
import { Icon } from './icons.jsx'
import { TABLE_ACTIONS, canTableAction, runTableAction } from './table-actions.js'

const STYLE_ID = 'dsh-notes-editor-style'
const SLASH_MENU_WIDTH = 268
const SLASH_MENU_EST_HEIGHT = 320
const BLOCK_MENU_WIDTH = 236
const BLOCK_MENU_EST_HEIGHT = 360
const TABLE_GRID_SIZE = 8

// Paragraph-style dropdown at the start of the toolbar (WPS-style: one button holds
// 正文 + 标题 1–6 instead of seven separate buttons).
const BLOCK_TYPE_OPTIONS = [
  { id: 'paragraph', label: '正文', hint: '普通段落', icon: 'paragraph' },
  { id: 'heading1', label: '标题 1', hint: '一级标题', icon: 'heading1' },
  { id: 'heading2', label: '标题 2', hint: '二级标题', icon: 'heading2' },
  { id: 'heading3', label: '标题 3', hint: '三级标题', icon: 'heading3' },
  { id: 'heading4', label: '标题 4', hint: '四级标题', icon: 'heading4' },
  { id: 'heading5', label: '标题 5', hint: '五级标题', icon: 'heading5' },
  { id: 'heading6', label: '标题 6', hint: '六级标题', icon: 'heading6' },
]

// Insert dropdown: media/tables/code/diagrams/quote/divider live here instead of
// occupying their own toolbar buttons.
const INSERT_GROUPS = [
  {
    label: '媒体与表格',
    items: [
      { id: 'image', label: '图片', hint: '上传本地图片', icon: 'image' },
      { id: 'table', label: '表格', hint: '选择行列数插入', icon: 'table' },
    ],
  },
  {
    label: '代码与图表',
    items: [
      { id: 'codeBlock', label: '代码块', hint: '带语法高亮', icon: 'codeBlock' },
      { id: 'mermaid', label: 'Mermaid 图表', hint: '流程图 / 时序图', icon: 'mermaid' },
    ],
  },
  {
    label: '布局',
    items: [
      { id: 'blockquote', label: '引用', hint: '引用段落', icon: 'blockquote' },
      { id: 'horizontalRule', label: '分割线', hint: '水平分隔', icon: 'horizontalRule' },
    ],
  },
]

// Slash command catalog. `keywords` carries pinyin + English aliases so both `/h1`,
// `/biaoti` and `/heading` find the same command.
const SLASH_ITEMS = [
  { id: 'paragraph', label: '正文', hint: '普通段落', icon: 'paragraph', keywords: 'zhengwen text paragraph p' },
  { id: 'heading1', label: '标题 1', hint: '大标题', icon: 'heading1', keywords: 'biaoti heading h1 title' },
  { id: 'heading2', label: '标题 2', hint: '中标题', icon: 'heading2', keywords: 'biaoti heading h2 subtitle' },
  { id: 'heading3', label: '标题 3', hint: '小标题', icon: 'heading3', keywords: 'biaoti heading h3 subtitle' },
  { id: 'bulletList', label: '项目符号列表', hint: '无序列表', icon: 'bulletList', keywords: 'xiangmu bullet list ul wuxu' },
  { id: 'orderedList', label: '编号列表', hint: '有序列表', icon: 'orderedList', keywords: 'bianhao ordered list ol youxu' },
  { id: 'taskList', label: '任务清单', hint: '待办事项', icon: 'taskList', keywords: 'renwu task todo checklist checkbox' },
  { id: 'blockquote', label: '引用', hint: '引用段落', icon: 'blockquote', keywords: 'yinyong quote blockquote' },
  { id: 'codeBlock', label: '代码块', hint: '带语法高亮', icon: 'codeBlock', keywords: 'daima code block codeblock fence' },
  { id: 'table', label: '表格', hint: '3 × 3 表格', icon: 'table', keywords: 'biaoge table grid' },
  { id: 'horizontalRule', label: '分割线', hint: '水平分隔', icon: 'horizontalRule', keywords: 'fengexian divider hr separator' },
  { id: 'image', label: '图片', hint: '上传本地图片', icon: 'image', keywords: 'tupian image picture photo upload' },
  { id: 'mermaid', label: 'Mermaid 图表', hint: '流程图 / 时序图', icon: 'mermaid', keywords: 'mermaid chart diagram liuchengtu flow' },
]

const BUBBLE_OPTIONS = {
  strategy: 'absolute',
  placement: 'top',
  offset: 8,
  flip: true,
  shift: true,
}

function filterSlashItems(query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return SLASH_ITEMS
  const scored = []
  for (const item of SLASH_ITEMS) {
    const label = item.label.toLowerCase()
    const hay = `${label} ${item.hint} ${item.keywords} ${item.id}`.toLowerCase()
    let score = -1
    if (label.startsWith(q)) score = 0
    else if (hay.includes(q)) score = 1
    if (score >= 0) scored.push({ item, score })
  }
  scored.sort((a, b) => a.score - b.score)
  return scored.map((entry) => entry.item)
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max)
}

/** Add a sensible protocol to bare URLs typed into the link prompt. */
function normalizeHref(raw) {
  const value = String(raw || '').trim()
  if (!value) return ''
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value
  if (value.startsWith('/') || value.startsWith('#') || value.startsWith('./') || value.startsWith('../')) return value
  return `https://${value}`
}

/**
 * Detect a slash-command trigger at the caret. Only fires for `/` at the start of a
 * textblock or after whitespace so URLs and paths ("a/b") never open the menu.
 */
function detectSlash(editor) {
  if (!editor || editor.isDestroyed || !editor.isEditable) return null
  const { selection } = editor.state
  if (!selection.empty) return null
  const { $from } = selection
  if (!$from.parent || !$from.parent.isTextblock) return null
  const parentName = $from.parent.type.name
  if (parentName === 'codeBlock' || parentName === 'mermaid') return null
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
  const match = /(?:^|[\s\u00a0])\/([^\s/]*)$/.exec(textBefore)
  if (!match) return null
  const query = match[1]
  if (query.length > 24) return null
  return { from: $from.pos - query.length - 1, to: $from.pos, query }
}

/** Viewport coordinates (position: fixed) for the slash menu near a document position. */
function slashPosition(editor, pos, fallbackRect) {
  let left = null
  let top = null
  let bottom = null
  try {
    const coords = editor.view.coordsAtPos(pos)
    left = coords.left
    top = coords.top
    bottom = coords.bottom
  } catch {
    // coordsAtPos can throw for detached views; fall through to the fallback rect
  }
  if (left == null && fallbackRect) {
    left = fallbackRect.left
    top = fallbackRect.top
    bottom = fallbackRect.bottom
  }
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const x = clamp((left == null ? 24 : left) - 8, 8, Math.max(8, vw - SLASH_MENU_WIDTH - 8))
  let y = (bottom == null ? 80 : bottom) + 6
  if (y + SLASH_MENU_EST_HEIGHT > vh - 8) y = Math.max(8, (top == null ? 80 : top) - SLASH_MENU_EST_HEIGHT - 6)
  return { x: Math.round(x), y: Math.round(y) }
}

/** Viewport coordinates (position: fixed) for the block menu, anchored beside the grip. */
function blockMenuPosition(anchor, estimate = BLOCK_MENU_EST_HEIGHT) {
  let rect
  try {
    rect = anchor.getBoundingClientRect()
  } catch {
    rect = null
  }
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const left = rect ? rect.left : 24
  const right = rect ? rect.right : 44
  const top = rect ? rect.top : 80
  let x = right + 8
  if (x + BLOCK_MENU_WIDTH > vw - 8) x = Math.max(8, left - BLOCK_MENU_WIDTH - 8)
  let y = top - 6
  if (y + estimate > vh - 8) y = Math.max(8, vh - estimate - 8)
  return { x: Math.round(x), y: Math.round(y) }
}

function TbButton({ active, title, onClick, wide, disabled, className = '', children }) {
  const cls = `dn-tb-btn${active ? ' is-active' : ''}${wide ? ' is-wide' : ''}${className ? ` ${className}` : ''}`
  return (
    <button
      type="button"
      className={cls}
      title={title}
      aria-label={title}
      disabled={disabled || undefined}
      aria-pressed={active === undefined ? undefined : active ? 'true' : 'false'}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

export const NoteEditor = forwardRef(function NoteEditor(props, ref) {
  const {
    noteId = '',
    initialMarkdown = '',
    readOnly = false,
    placeholder = DEFAULT_PLACEHOLDER,
    notesDir = '',
    onChange,
    onAnnotate,
    onError,
    onNotice,
    onReady,
  } = props

  // Callback refs: the editor instance (and the extension options) are created once and
  // must always call the most recent parent callbacks without being recreated.
  const onChangeRef = useRef(onChange)
  const onAnnotateRef = useRef(onAnnotate)
  const onErrorRef = useRef(onError)
  const onNoticeRef = useRef(onNotice)
  const onReadyRef = useRef(onReady)
  onChangeRef.current = onChange
  onAnnotateRef.current = onAnnotate
  onErrorRef.current = onError
  onNoticeRef.current = onNotice
  onReadyRef.current = onReady

  const editorRef = useRef(null)
  const initialRef = useRef(initialMarkdown == null ? '' : String(initialMarkdown))
  const markdownRef = useRef(initialRef.current)
  const lastEmittedRef = useRef(null)
  const suppressRef = useRef(false)
  const noteIdRef = useRef(noteId)
  const readyRef = useRef(false)
  const lastMountedEditorRef = useRef(null)

  // Slash menu state. Refs mirror state so ProseMirror key handlers (registered once) and
  // document-level listeners always observe the current menu.
  const [slash, setSlash] = useState(null)
  const slashRef = useRef(null)
  slashRef.current = slash
  const [slashIndex, setSlashIndex] = useState(0)
  const slashIndexRef = useRef(0)
  const slashMenuRef = useRef(null)
  const slashItems = useMemo(() => filterSlashItems(slash ? slash.query : ''), [slash ? slash.query : ''])
  const slashItemsRef = useRef(slashItems)
  slashItemsRef.current = slashItems

  const closeSlash = useCallback(() => {
    slashRef.current = null
    setSlash(null)
  }, [])
  const closeSlashRef = useRef(closeSlash)
  closeSlashRef.current = closeSlash

  const updateSlashFromEditor = useCallback((editor) => {
    if (!editor || editor.isDestroyed) return
    const next = detectSlash(editor)
    const prev = slashRef.current
    if (prev && prev.mode === 'insert') {
      // "在下方插入内容" opens a synthetic insert menu right after inserting the empty
      // paragraph. The queued onUpdate/onSelectionUpdate for that insertion must not
      // dismiss it; leave it open while the caret stays in the new block and no text has
      // been typed. Once the user types "/" it becomes a normal slash menu, and moving
      // the caret away or typing plain text closes it as usual.
      const selection = editor.state.selection
      if (!next && selection.empty && selection.from === prev.from) return
    }
    if (!next || !filterSlashItems(next.query).length) {
      if (prev) closeSlash()
      return
    }
    const pos = slashPosition(editor, next.to)
    const merged = { ...next, mode: 'slash', x: pos.x, y: pos.y }
    if (!prev || prev.mode !== 'slash' || prev.query !== merged.query) {
      slashIndexRef.current = 0
      setSlashIndex(0)
    }
    slashRef.current = merged
    setSlash(merged)
  }, [closeSlash])

  const dragPosRef = useRef(-1)
  const handleNodeChange = useCallback(({ pos }) => {
    dragPosRef.current = typeof pos === 'number' ? pos : -1
  }, [])

  // Block menu state: opened from the drag-handle grip (a click, never a drag). It
  // carries the top-level block position plus fixed viewport coordinates; the node
  // itself is always re-read from the editor state so actions never run on stale data.
  const [blockMenu, setBlockMenu] = useState(null)
  const blockMenuRef = useRef(null)
  blockMenuRef.current = blockMenu
  const blockMenuElRef = useRef(null)
  const closeBlockMenu = useCallback(() => {
    blockMenuRef.current = null
    setBlockMenu(null)
  }, [])

  const openBlockMenu = useCallback((anchor) => {
    const current = editorRef.current
    if (!current || current.isDestroyed || !current.isEditable) return
    const pos = dragPosRef.current
    const info = blockAt(current, pos)
    if (!info) return
    if (slashRef.current) closeSlash()
    if (blockMenuRef.current && blockMenuRef.current.pos === pos) {
      closeBlockMenu()
      return
    }
    const estimate = isConvertible(info.node) ? BLOCK_MENU_EST_HEIGHT : 300
    const { x, y } = blockMenuPosition(anchor, estimate)
    const next = { pos, x, y }
    blockMenuRef.current = next
    setBlockMenu(next)
  }, [closeSlash, closeBlockMenu])

  // Toolbar dropdowns: 'type' (正文 / 标题 1–6), 'insert' (图片 / 表格 / 代码块 /
  // Mermaid / 引用 / 分割线) and 'table' (contextual row & column actions). Only one
  // popover is open at a time. `insertView` switches the insert popover between its
  // command list and the 8×8 table-size picker.
  const [toolbarMenu, setToolbarMenu] = useState(null)
  const [insertView, setInsertView] = useState('root')
  const [tableHover, setTableHover] = useState({ rows: 3, cols: 3 })
  const toolbarRef = useRef(null)
  const closeToolbarMenu = useCallback(() => {
    setToolbarMenu(null)
    setInsertView('root')
  }, [])
  const toggleToolbarMenu = useCallback((menu) => {
    if (toolbarMenu === menu) {
      closeToolbarMenu()
      return
    }
    if (menu === 'insert') {
      setInsertView('root')
      setTableHover({ rows: 3, cols: 3 })
    }
    setToolbarMenu(menu)
  }, [toolbarMenu, closeToolbarMenu])

  // Custom pointer drag for the grip. Tiptap's DragHandle uses HTML5 drag & drop inside
  // the Electron webview, which proved unreliable here (drops computed the wrong range
  // and could leave an empty paragraph behind). The extension still positions and shows
  // the handle; we take over the grip's mousedown, compute the target gap from the
  // top-level block rects, and perform an index-based transaction on mouseup.
  const [dropIndicator, setDropIndicator] = useState(null)
  const suppressGripClickRef = useRef(false)
  const dragCleanupRef = useRef(null)

  useEffect(() => () => {
    if (dragCleanupRef.current) dragCleanupRef.current()
    if (typeof document !== 'undefined') document.body.classList.remove('dn-block-dragging')
  }, [])

  const handleGripMouseDown = useCallback((event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return
    const current = editorRef.current
    if (!current || current.isDestroyed || !current.isEditable) return
    const pos = dragPosRef.current
    if (blockIndexAt(current, pos) < 0) return
    // Cancelling mousedown prevents the native HTML5 drag from starting; click still fires.
    event.preventDefault()
    event.stopPropagation()
    if (blockMenuRef.current) closeBlockMenu()

    const state = { pos, startX: event.clientX, startY: event.clientY, active: false, target: null }
    let lastIndicatorKey = ''

    const targetFor = (mouseY) => {
      const ed = editorRef.current
      if (!ed || ed.isDestroyed) return null
      const sourceIndex = blockIndexAt(ed, pos)
      if (sourceIndex < 0) return null
      const blocks = []
      ed.state.doc.forEach((_node, offset, index) => {
        if (index === sourceIndex) return
        let rect = null
        try {
          const dom = ed.view.nodeDOM(offset)
          if (dom && dom.getBoundingClientRect) rect = dom.getBoundingClientRect()
        } catch {
          rect = null
        }
        if (rect && rect.height > 0) blocks.push({ top: rect.top, bottom: rect.bottom, height: rect.height })
      })
      if (!blocks.length) return null
      const bodyRect = ed.view.dom.getBoundingClientRect()
      let insertIndex = blocks.length
      let top = blocks[blocks.length - 1].bottom + 5
      for (let i = 0; i < blocks.length; i += 1) {
        if (mouseY < blocks[i].top + blocks[i].height / 2) {
          insertIndex = i
          top = blocks[i].top - 5
          break
        }
      }
      return { insertIndex, indicator: { left: bodyRect.left, width: bodyRect.width, top: Math.round(top) } }
    }

    const finish = (commit) => {
      window.removeEventListener('mousemove', onMove, true)
      window.removeEventListener('mouseup', onUp, true)
      window.removeEventListener('keydown', onKey, true)
      if (typeof document !== 'undefined') document.body.classList.remove('dn-block-dragging')
      dragCleanupRef.current = null
      setDropIndicator(null)
      if (!commit || !state.active) return
      // If the browser still dispatches a click after a drag, do not open the menu.
      suppressGripClickRef.current = true
      window.setTimeout(() => {
        suppressGripClickRef.current = false
      }, 0)
      const ed = editorRef.current
      if (!ed || ed.isDestroyed || !state.target) return
      const sourceIndex = blockIndexAt(ed, pos)
      if (sourceIndex < 0 || state.target.insertIndex === sourceIndex) return
      moveBlockToIndex(ed, sourceIndex, state.target.insertIndex)
      try {
        ed.commands.focus()
      } catch {
        // the view may have been detached between the drop and the focus call
      }
    }

    const onMove = (ev) => {
      const dx = ev.clientX - state.startX
      const dy = ev.clientY - state.startY
      if (!state.active) {
        if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return
        state.active = true
        if (typeof document !== 'undefined') document.body.classList.add('dn-block-dragging')
      }
      const target = targetFor(ev.clientY)
      if (!target) return
      state.target = target
      const key = `${target.insertIndex}:${target.indicator.top}:${target.indicator.left}:${target.indicator.width}`
      if (key !== lastIndicatorKey) {
        lastIndicatorKey = key
        setDropIndicator(target.indicator)
      }
    }
    const onUp = () => finish(true)
    const onKey = (ev) => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      finish(false)
    }
    dragCleanupRef.current = () => finish(false)
    window.addEventListener('mousemove', onMove, true)
    window.addEventListener('mouseup', onUp, true)
    window.addEventListener('keydown', onKey, true)
  }, [closeBlockMenu])

  const handleGripClick = useCallback((event) => {
    event.preventDefault()
    if (suppressGripClickRef.current) {
      suppressGripClickRef.current = false
      return
    }
    openBlockMenu(event.currentTarget)
  }, [openBlockMenu])

  const fileInputRef = useRef(null)
  const openImagePicker = useCallback(() => {
    const input = fileInputRef.current
    if (!input) return
    try {
      input.value = ''
    } catch {
      // ignore: some browsers disallow setting value on file inputs
    }
    input.click()
  }, [])
  const openImagePickerRef = useRef(openImagePicker)
  openImagePickerRef.current = openImagePicker

  const uploadCountRef = useRef(0)
  const findImagePos = useCallback((editor, uploadId) => {
    let found = -1
    editor.state.doc.descendants((node, pos) => {
      if (found !== -1) return false
      if (node.type.name === 'image' && node.attrs && node.attrs.uploadId === uploadId) {
        found = pos
        return false
      }
      return true
    })
    return found
  }, [])

  const handleImageFile = useCallback(async (file, options = {}) => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed || !file) return
    const reportError = (message) => {
      const cb = onErrorRef.current
      if (typeof cb === 'function') cb(message)
    }
    if (!isSupportedImage(file)) {
      reportError('仅支持 PNG / JPG / WebP / GIF 图片')
      return
    }
    if (file.size > MAX_IMAGE_BYTES) {
      reportError('图片不能超过 12MB')
      return
    }
    if (!editor.isEditable) return

    const uploadId = `upload-${Date.now().toString(36)}-${++uploadCountRef.current}`
    const docSize = editor.state.doc.content.size
    const at = typeof options.at === 'number' && options.at >= 0 && options.at <= docSize
      ? options.at
      : editor.state.selection.from

    // Insert a loading placeholder without emitting a bogus empty image in onChange.
    suppressRef.current = true
    try {
      editor
        .chain()
        .focus()
        .insertContentAt(at, { type: 'image', attrs: { src: '', alt: '', uploading: true, uploadId } })
        .run()
    } finally {
      suppressRef.current = false
    }

    try {
      const saved = await uploadImageFile(file)
      const src = saved && (saved.src || saved.path)
      if (!src) throw new Error('图片保存失败')
      if (editor.isDestroyed) return
      const pos = findImagePos(editor, uploadId)
      if (pos < 0) return
      const node = editor.state.doc.nodeAt(pos)
      if (!node) return
      const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, src, uploading: false, uploadId: null })
      editor.view.dispatch(tr)
    } catch (error) {
      if (editor.isDestroyed) return
      const pos = findImagePos(editor, uploadId)
      if (pos >= 0) {
        const node = editor.state.doc.nodeAt(pos)
        const tr = editor.state.tr.delete(pos, pos + (node ? node.nodeSize : 1))
        editor.view.dispatch(tr)
      }
      reportError(error && error.message ? error.message : '图片上传失败')
    }
  }, [findImagePos])
  const handleImageFileRef = useRef(handleImageFile)
  handleImageFileRef.current = handleImageFile

  const handleFileInputChange = useCallback((event) => {
    const file = event.target && event.target.files && event.target.files[0]
    try {
      event.target.value = ''
    } catch {
      // ignore
    }
    if (file) handleImageFileRef.current(file)
  }, [])

  // Mermaid insertion: insert the atom node, then make sure a paragraph follows it so the
  // caret never gets trapped after a trailing diagram.
  const insertMermaidNode = useCallback(() => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed || !editor.isEditable) return
    editor.chain().focus().insertContent({ type: 'mermaid', attrs: { code: MERMAID_DEFAULT_CODE } }).run()
    if (editor.isDestroyed) return
    const last = editor.state.doc.lastChild
    if (last && last.type.name === 'mermaid') {
      editor.chain().focus().insertContentAt(editor.state.doc.content.size, { type: 'paragraph' }).run()
    }
  }, [])
  const insertMermaidNodeRef = useRef(insertMermaidNode)
  insertMermaidNodeRef.current = insertMermaidNode

  // Slash item execution. `mode: 'slash'` removes the typed `/query` first; `mode: 'insert'`
  // (opened from the block "+" handle) applies the command at the caret as-is.
  const chooseSlashItem = useCallback((item) => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed || !item) return
    const current = slashRef.current
    slashRef.current = null
    setSlash(null)
    if (!editor.isEditable) return

    const chain = editor.chain().focus()
    if (current && current.mode === 'slash' && typeof current.from === 'number' && current.to >= current.from) {
      chain.deleteRange({ from: current.from, to: current.to })
    }

    switch (item.id) {
      case 'paragraph':
        chain.setParagraph().run()
        break
      case 'heading1':
        chain.toggleHeading({ level: 1 }).run()
        break
      case 'heading2':
        chain.toggleHeading({ level: 2 }).run()
        break
      case 'heading3':
        chain.toggleHeading({ level: 3 }).run()
        break
      case 'bulletList':
        chain.toggleBulletList().run()
        break
      case 'orderedList':
        chain.toggleOrderedList().run()
        break
      case 'taskList':
        chain.toggleTaskList().run()
        break
      case 'blockquote':
        chain.toggleBlockquote().run()
        break
      case 'codeBlock':
        chain.toggleCodeBlock().run()
        break
      case 'table':
        chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
        break
      case 'horizontalRule':
        chain.setHorizontalRule().run()
        break
      case 'image':
        chain.run()
        openImagePickerRef.current()
        break
      case 'mermaid':
        chain.run()
        insertMermaidNodeRef.current()
        break
      default:
        chain.run()
    }
  }, [])
  const chooseSlashItemRef = useRef(chooseSlashItem)
  chooseSlashItemRef.current = chooseSlashItem

  // Open the slash menu at a caret position (used by "在下方插入内容" in the block menu).
  const openSlashInsert = useCallback((cursorPos) => {
    const current = editorRef.current
    if (!current || current.isDestroyed) return
    const posInfo = slashPosition(current, cursorPos)
    const synthetic = { mode: 'insert', from: cursorPos, to: cursorPos, query: '', x: posInfo.x, y: posInfo.y }
    slashIndexRef.current = 0
    setSlashIndex(0)
    slashRef.current = synthetic
    setSlash(synthetic)
  }, [])

  // Run a block operation from the menu. The menu closes first; the action then mutates
  // the document through its own transaction, so onUpdate fires and the note autosaves.
  const runBlockOperation = useCallback((action) => {
    const current = editorRef.current
    const pos = blockMenuRef.current ? blockMenuRef.current.pos : -1
    closeBlockMenu()
    if (!current || current.isDestroyed || !current.isEditable || pos < 0) return
    let ok = false
    try {
      ok = Boolean(action(current, pos))
    } catch {
      ok = false
    }
    if (ok && !current.isDestroyed) {
      try {
        current.commands.focus()
      } catch {
        // the view may have been detached between the action and the focus call
      }
    }
  }, [closeBlockMenu])

  // "在下方插入内容": add an empty paragraph after the block, put the caret in it and
  // open the slash menu in insert mode. The paragraph insertion is suppressed so an
  // abandoned slash menu does not emit a stray change; picking an item emits normally.
  const handleInsertBelow = useCallback(() => {
    const current = editorRef.current
    const pos = blockMenuRef.current ? blockMenuRef.current.pos : -1
    closeBlockMenu()
    if (!current || current.isDestroyed || !current.isEditable || pos < 0) return
    suppressRef.current = true
    let cursorPos = null
    try {
      cursorPos = insertBlockBelow(current, pos)
    } finally {
      suppressRef.current = false
    }
    if (cursorPos == null) return
    openSlashInsert(cursorPos)
  }, [closeBlockMenu, openSlashInsert])

  const annotateFromBlockMenu = useCallback((src) => {
    closeBlockMenu()
    if (!src) return
    const cb = onAnnotateRef.current
    if (typeof cb === 'function') cb(src)
  }, [closeBlockMenu])

  // Editor-level event handlers registered on the ProseMirror view. They are captured once
  // by useEditor, so everything they touch goes through refs.
  const editorProps = useMemo(() => ({
    attributes: {
      class: 'dn-editor-body',
      spellcheck: 'false',
      'aria-label': '笔记正文',
      'aria-multiline': 'true',
    },
    handlePaste(view, event) {
      const files = Array.from((event.clipboardData && event.clipboardData.files) || [])
      if (!files.length) return false
      const images = files.filter((file) => isSupportedImage(file))
      if (!images.length) return true // ignore pasted non-image files
      event.preventDefault()
      images.forEach((file) => handleImageFileRef.current(file))
      return true
    },
    handleDrop(view, event, slice, moved) {
      if (moved) return false
      const files = Array.from((event.dataTransfer && event.dataTransfer.files) || [])
      if (!files.length) return false
      const images = files.filter((file) => isSupportedImage(file))
      event.preventDefault()
      if (!images.length) return true // ignore dropped non-image files
      let at = null
      try {
        const coords = view.posAtCoords({ left: event.clientX, top: event.clientY })
        if (coords && typeof coords.pos === 'number') at = coords.pos
      } catch {
        at = null
      }
      images.forEach((file, index) => {
        handleImageFileRef.current(file, index === 0 && at != null ? { at } : {})
      })
      return true
    },
    handleKeyDown(view, event) {
      const current = slashRef.current
      if (!current) return false
      const items = slashItemsRef.current
      const key = event.key
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        if (!items.length) return false
        event.preventDefault()
        const delta = key === 'ArrowDown' ? 1 : -1
        const next = (slashIndexRef.current + delta + items.length) % items.length
        slashIndexRef.current = next
        setSlashIndex(next)
        return true
      }
      if (key === 'Enter') {
        event.preventDefault()
        const item = items[slashIndexRef.current] || items[0]
        if (item) chooseSlashItemRef.current(item)
        else closeSlashRef.current()
        return true
      }
      if (key === 'Escape') {
        event.preventDefault()
        closeSlashRef.current()
        return true
      }
      return false
    },
  }), [])

  const extensions = useMemo(
    () =>
      createEditorExtensions({
        notesDir,
        placeholder,
        imageUrlFor,
        onAnnotate: (src) => {
          const cb = onAnnotateRef.current
          if (typeof cb === 'function') cb(src)
        },
        onError: (message) => {
          const cb = onErrorRef.current
          if (typeof cb === 'function') cb(message)
        },
        onNotice: (message) => {
          const cb = onNoticeRef.current
          if (typeof cb === 'function') cb(message)
        },
        uploadImage: async (file) => {
          const saved = await uploadImageFile(file)
          return saved && (saved.src || saved.path) ? saved.src || saved.path : ''
        },
      }),
    [notesDir, placeholder],
  )

  const editor = useEditor(
    {
      extensions,
      content: initialRef.current,
      editable: !readOnly,
      immediatelyRender: true,
      shouldRerenderOnTransaction: true,
      editorProps,
      onUpdate: ({ editor: currentEditor }) => {
        if (suppressRef.current) return
        const markdown = getMarkdownFromEditor(currentEditor)
        markdownRef.current = markdown
        lastEmittedRef.current = markdown
        const cb = onChangeRef.current
        if (typeof cb === 'function') cb(markdown)
        // Defer until the transaction (and its selection) has settled. Pasting over a
        // selection fires onUpdate while the old range selection is still current;
        // probing synchronously would see a non-empty selection and close the menu.
        queueMicrotask(() => {
          if (!currentEditor.isDestroyed) updateSlashFromEditor(currentEditor)
        })
      },
      onSelectionUpdate: ({ editor: currentEditor }) => {
        queueMicrotask(() => {
          if (!currentEditor.isDestroyed) updateSlashFromEditor(currentEditor)
        })
      },
      onBlur: () => {
        if (slashRef.current) closeSlash()
      },
    },
    [extensions],
  )

  editorRef.current = editor

  // Inject the scoped stylesheet once (esbuild text loader hands us the CSS as a string).
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    let style = document.getElementById(STYLE_ID)
    if (!style) {
      style = document.createElement('style')
      style.id = STYLE_ID
      document.head.appendChild(style)
    }
    if (style.textContent !== editorCss) style.textContent = editorCss
    return undefined
  }, [])

  // readOnly toggles (recycle bin): flip editability without remounting or emitting.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    const wantEditable = !readOnly
    if (editor.isEditable !== wantEditable) {
      try {
        editor.setEditable(wantEditable, false)
      } catch {
        // ignore: editing remains governed by the previous state if this fails
      }
    }
    if (readOnly && slashRef.current) {
      closeSlash()
      try {
        editor.commands.blur()
      } catch {
        // ignore
      }
    }
  }, [editor, readOnly, closeSlash])

  // First mount (and any editor recreation, e.g. notesDir changed): restore the current
  // Markdown and fire onReady once.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    const previous = lastMountedEditorRef.current
    if (previous && previous !== editor) {
      const markdown = markdownRef.current
      suppressRef.current = true
      try {
        setMarkdownOnEditor(editor, markdown)
      } finally {
        suppressRef.current = false
      }
    }
    lastMountedEditorRef.current = editor
    if (!readyRef.current) {
      readyRef.current = true
      const cb = onReadyRef.current
      if (typeof cb === 'function') {
        try {
          cb()
        } catch {
          // ignore onReady errors; never break mounting because of a listener
        }
      }
    }
  }, [editor])

  // External document swaps (parent reloads the note, applies an annotation, …): replace the
  // content without echoing it back through onChange. Unrelated parent re-renders that pass
  // the same seed, or the echo of our own last emission, are ignored.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    const next = initialMarkdown == null ? '' : String(initialMarkdown)
    if (next === markdownRef.current) return
    if (lastEmittedRef.current !== null && next === lastEmittedRef.current) {
      markdownRef.current = next
      return
    }
    markdownRef.current = next
    lastEmittedRef.current = null
    suppressRef.current = true
    try {
      setMarkdownOnEditor(editor, next)
    } finally {
      suppressRef.current = false
    }
    if (slashRef.current) closeSlash()
  }, [editor, initialMarkdown, closeSlash])

  // Switching noteId while mounted: load the new note's seed, never emit the old content.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (noteIdRef.current === noteId) return
    noteIdRef.current = noteId
    const next = initialMarkdown == null ? '' : String(initialMarkdown)
    markdownRef.current = next
    lastEmittedRef.current = null
    suppressRef.current = true
    try {
      setMarkdownOnEditor(editor, next)
    } finally {
      suppressRef.current = false
    }
    if (slashRef.current) closeSlash()
  }, [editor, noteId, initialMarkdown, closeSlash])

  // Close the slash menu when clicking anywhere outside it (capture phase so the click
  // still reaches toolbar buttons; the menu itself is excluded).
  useEffect(() => {
    if (!slash || typeof document === 'undefined') return undefined
    const onMouseDown = (event) => {
      const menu = slashMenuRef.current
      if (menu && menu.contains(event.target)) return
      const target = event.target
      if (target && target.closest && target.closest('.dn-drag-handle')) return
      closeSlash()
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') closeSlash()
    }
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [slash, closeSlash])

  // Close the block menu on an outside press, Escape, scroll or resize. Presses on a drag
  // handle are excluded so its click handler can open/toggle/reposition the menu.
  useEffect(() => {
    if (!blockMenu || typeof document === 'undefined') return undefined
    const onMouseDown = (event) => {
      const menu = blockMenuElRef.current
      if (menu && menu.contains(event.target)) return
      const target = event.target
      if (target && target.closest && target.closest('.dn-drag-handle')) return
      closeBlockMenu()
    }
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeBlockMenu()
    }
    const onScroll = (event) => {
      const menu = blockMenuElRef.current
      const target = event.target
      if (menu && target && menu.contains(target)) return
      // Only the notes editor scrolling moves the menu's anchor. Unrelated scrolls
      // (the streaming chat, the notes list, …) must not dismiss an open menu.
      if (target && target.nodeType === 1 && !target.closest('.dn-editor-shell')) return
      closeBlockMenu()
    }
    const onResize = () => closeBlockMenu()
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [blockMenu, closeBlockMenu])

  // Toolbar popovers close on an outside press, Escape, or window resize. Presses inside
  // the toolbar are left alone so trigger buttons can switch between menus and so item
  // buttons run before their menu unmounts.
  useEffect(() => {
    if (!toolbarMenu || typeof document === 'undefined') return undefined
    const onMouseDown = (event) => {
      const bar = toolbarRef.current
      if (bar && event.target && bar.contains(event.target)) return
      closeToolbarMenu()
    }
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeToolbarMenu()
    }
    const onResize = () => closeToolbarMenu()
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onResize)
    }
  }, [toolbarMenu, closeToolbarMenu])

  // The table popover is contextual: if the caret (or undo) leaves the table while
  // it is open, drop the menu state so the trigger's next click opens it cleanly.
  useEffect(() => {
    if (toolbarMenu !== 'table' || !editor || editor.isDestroyed) return
    if (!editor.isActive('table')) closeToolbarMenu()
  }, [toolbarMenu, editor, editor && editor.state, closeToolbarMenu])

  const runCommand = useCallback((fn) => {
    const current = editorRef.current
    if (!current || current.isDestroyed || !current.isEditable) return
    const chain = current.chain().focus()
    fn(chain)
    chain.run()
  }, [])

  const chooseBlockType = useCallback((id) => {
    closeToolbarMenu()
    const level = id === 'paragraph' ? 0 : Number(String(id).replace('heading', ''))
    runCommand((chain) => {
      if (!level) chain.setParagraph()
      else chain.setHeading({ level })
    })
  }, [closeToolbarMenu, runCommand])

  const chooseInsertItem = useCallback((id) => {
    if (id === 'table') {
      setInsertView('table')
      setTableHover({ rows: 3, cols: 3 })
      return
    }
    closeToolbarMenu()
    if (id === 'image') {
      openImagePickerRef.current()
      return
    }
    if (id === 'mermaid') {
      insertMermaidNodeRef.current()
      return
    }
    if (id === 'codeBlock') {
      runCommand((chain) => chain.toggleCodeBlock())
      return
    }
    if (id === 'blockquote') {
      runCommand((chain) => chain.toggleBlockquote())
      return
    }
    if (id === 'horizontalRule') {
      runCommand((chain) => chain.setHorizontalRule())
    }
  }, [closeToolbarMenu, runCommand])

  const insertTableAtSize = useCallback((rows, cols) => {
    closeToolbarMenu()
    runCommand((chain) => chain.insertTable({ rows, cols, withHeaderRow: true }))
  }, [closeToolbarMenu, runCommand])

  const handleTableAction = useCallback((actionId) => {
    const current = editorRef.current
    if (!current || current.isDestroyed || !current.isEditable) return
    runTableAction(current, actionId)
    if (actionId === 'deleteTable') closeToolbarMenu()
  }, [closeToolbarMenu])

  const applyLink = useCallback(() => {
    const current = editorRef.current
    if (!current || current.isDestroyed || !current.isEditable) return
    if (typeof window === 'undefined' || typeof window.prompt !== 'function') return
    const { empty } = current.state.selection
    const previous = (current.getAttributes('link') || {}).href || ''
    const input = window.prompt('链接地址（留空则移除链接）', previous || 'https://')
    if (input === null) return
    const trimmed = String(input).trim()
    if (!trimmed) {
      current.chain().focus().extendMarkRange('link').unsetLink().run()
      return
    }
    const href = normalizeHref(trimmed)
    if (empty) {
      const labelInput = window.prompt('链接文字', href)
      if (labelInput === null) return
      const label = String(labelInput).trim() || href
      current.chain().focus().insertContent({ type: 'text', text: label, marks: [{ type: 'link', attrs: { href } }] }).run()
    } else {
      current.chain().focus().extendMarkRange('link').setLink({ href }).run()
    }
  }, [])

  const bubbleShouldShow = useCallback(({ editor: currentEditor, from, to }) => {
    if (!currentEditor || currentEditor.isDestroyed || !currentEditor.isEditable) return false
    if (from === to) return false
    // Only show the text-format bubble for a real text selection. A selected image /
    // node (NodeSelection) is not a text range and must not pop the bubble over the
    // toolbar or the image itself.
    const selection = currentEditor.state.selection
    if (!selection || !selection.$from || !selection.$from.parent || !selection.$from.parent.isTextblock) return false
    if (currentEditor.isActive('codeBlock') || currentEditor.isActive('mermaid')) return false
    return true
  }, [])

  useImperativeHandle(ref, () => ({
    getMarkdown() {
      const current = editorRef.current
      if (!current || current.isDestroyed) return markdownRef.current || ''
      try {
        return getMarkdownFromEditor(current)
      } catch {
        return markdownRef.current || ''
      }
    },
    setMarkdown(markdown) {
      const next = markdown == null ? '' : String(markdown)
      markdownRef.current = next
      lastEmittedRef.current = null
      const current = editorRef.current
      if (!current || current.isDestroyed) return
      suppressRef.current = true
      try {
        setMarkdownOnEditor(current, next)
      } finally {
        suppressRef.current = false
      }
      if (slashRef.current) closeSlash()
    },
    focus() {
      const current = editorRef.current
      if (current && !current.isDestroyed) current.commands.focus()
    },
  }), [closeSlash])

  const editable = Boolean(editor) && !readOnly

  // Derived block-menu data. `blockMenu` only stores a position; if the block no longer
  // exists (external doc swap, undo, deletion) the menu simply does not render.
  const menuInfo = blockMenu && editor && !editor.isDestroyed ? blockAt(editor, blockMenu.pos) : null
  const menuNode = menuInfo ? menuInfo.node : null
  const menuImageSrc = menuNode && menuNode.type.name === 'image' && menuNode.attrs ? menuNode.attrs.src : ''
  const menuConvertible = Boolean(menuNode && isConvertible(menuNode))
  const menuCurrentConvert = menuNode ? convertTargetId(menuNode) : null
  const menuCanMoveUp = menuInfo ? canMoveBlock(editor, blockMenu.pos, -1) : false
  const menuCanMoveDown = menuInfo ? canMoveBlock(editor, blockMenu.pos, 1) : false

  // Current paragraph-style label for the toolbar dropdown. Falls back to 正文 for
  // list / quote / code blocks (their structure is controlled by the list buttons or
  // the block handle menu).
  let currentBlockType = 'paragraph'
  if (editor && !editor.isDestroyed) {
    for (let level = 1; level <= 6; level++) {
      if (editor.isActive('heading', { level })) {
        currentBlockType = `heading${level}`
        break
      }
    }
  }
  const currentBlockLabel = (BLOCK_TYPE_OPTIONS.find((option) => option.id === currentBlockType) || BLOCK_TYPE_OPTIONS[0]).label
  const inTable = Boolean(editor && !editor.isDestroyed && editor.isActive('table'))
  const showTableMenu = toolbarMenu === 'table' && inTable
  const tableHoverRows = tableHover.rows
  const tableHoverCols = tableHover.cols

  return (
    <div
      className={`dn-editor dn-editor-shell${readOnly ? ' is-readonly' : ''}`}
      data-readonly={readOnly ? 'true' : 'false'}
    >
      {editable ? (
        <div
          ref={toolbarRef}
          className="dn-tb dn-editor-toolbar"
          role="toolbar"
          aria-label="格式工具栏"
          onMouseDown={(event) => {
            // Keep the editor selection when pressing a button, but let the horizontal
            // scrollbar / empty toolbar area behave natively.
            const target = event.target
            if (target && typeof target.closest === 'function' && target.closest('button')) event.preventDefault()
          }}
          onClick={(event) => {
            if (!toolbarMenu) return
            const target = event.target
            if (target && target.closest && (target.closest('.dn-tb-popover') || target.closest('.dn-tb-trigger'))) return
            closeToolbarMenu()
          }}
        >
          <div className="dn-tb-menu-wrap">
            <TbButton
              className="dn-tb-trigger dn-tb-type-btn"
              title="段落样式"
              active={toolbarMenu === 'type'}
              onClick={() => toggleToolbarMenu('type')}
            >
              <span className="dn-tb-type-label">{currentBlockLabel}</span>
              <Icon name="chevronDown" size={13} />
            </TbButton>
            {toolbarMenu === 'type' ? (
              <div className="dn-tb-popover dn-tb-type-menu" role="menu" aria-label="段落样式">
                {BLOCK_TYPE_OPTIONS.map((option) => {
                  const active = currentBlockType === option.id
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active ? 'true' : 'false'}
                      className={`dn-tb-menu-item${active ? ' is-active' : ''}`}
                      title={`${option.label} · ${option.hint}`}
                      onClick={() => chooseBlockType(option.id)}
                    >
                      <span className="dn-tb-menu-icon" aria-hidden="true"><Icon name={option.icon} size={16} /></span>
                      <span className="dn-tb-menu-label">{option.label}</span>
                      {active ? <Icon name="check" size={14} className="dn-tb-menu-check" /> : null}
                    </button>
                  )
                })}
              </div>
            ) : null}
          </div>

          <span className="dn-tb-sep" aria-hidden="true" />

          <div className="dn-tb-group" role="group" aria-label="文字格式">
            <TbButton title="粗体" active={editor.isActive('bold')} onClick={() => runCommand((c) => c.toggleBold())}>
              <Icon name="bold" size={16} />
            </TbButton>
            <TbButton title="斜体" active={editor.isActive('italic')} onClick={() => runCommand((c) => c.toggleItalic())}>
              <Icon name="italic" size={16} />
            </TbButton>
            <TbButton title="删除线" active={editor.isActive('strike')} onClick={() => runCommand((c) => c.toggleStrike())}>
              <Icon name="strike" size={16} />
            </TbButton>
            <TbButton title="行内代码" active={editor.isActive('code')} onClick={() => runCommand((c) => c.toggleCode())}>
              <Icon name="code" size={16} />
            </TbButton>
            <TbButton title="链接" active={editor.isActive('link')} onClick={applyLink}>
              <Icon name="link" size={16} />
            </TbButton>
          </div>

          <span className="dn-tb-sep" aria-hidden="true" />

          <div className="dn-tb-group" role="group" aria-label="列表">
            <TbButton title="项目符号列表" active={editor.isActive('bulletList')} onClick={() => runCommand((c) => c.toggleBulletList())}>
              <Icon name="bulletList" size={16} />
            </TbButton>
            <TbButton title="编号列表" active={editor.isActive('orderedList')} onClick={() => runCommand((c) => c.toggleOrderedList())}>
              <Icon name="orderedList" size={16} />
            </TbButton>
            <TbButton title="任务清单" active={editor.isActive('taskList')} onClick={() => runCommand((c) => c.toggleTaskList())}>
              <Icon name="taskList" size={16} />
            </TbButton>
          </div>

          {inTable ? (
            <>
              <span className="dn-tb-sep" aria-hidden="true" />
              <div className="dn-tb-menu-wrap">
                <TbButton
                  className="dn-tb-trigger dn-tb-table-btn"
                  title="表格操作"
                  active={showTableMenu}
                  onClick={() => toggleToolbarMenu('table')}
                >
                  <Icon name="tableProperties" size={15} />
                  <span>表格</span>
                  <Icon name="chevronDown" size={12} />
                </TbButton>
                {showTableMenu ? (
                  <div className="dn-tb-popover dn-tb-table-menu" role="menu" aria-label="表格操作">
                    <div className="dn-tb-menu-caption">插入行 / 列</div>
                    <div className="dn-tb-table-actions">
                      {TABLE_ACTIONS.filter((action) => action.group === 'insert').map((action) => (
                        <button
                          key={action.id}
                          type="button"
                          role="menuitem"
                          className="dn-tb-table-action"
                          title={action.hint}
                          onClick={() => handleTableAction(action.id)}
                        >
                          <Icon name={action.icon} size={16} />
                          <span>{action.label}</span>
                        </button>
                      ))}
                    </div>
                    <div className="dn-tb-menu-sep" role="separator" />
                    {TABLE_ACTIONS.filter((action) => action.group !== 'insert').map((action) => {
                      const disabled = action.group === 'delete' ? !canTableAction(editor, action.id) : false
                      return (
                        <button
                          key={action.id}
                          type="button"
                          role="menuitem"
                          className={`dn-tb-menu-item${action.group === 'danger' ? ' is-danger' : ''}`}
                          title={action.hint}
                          disabled={disabled}
                          onClick={() => handleTableAction(action.id)}
                        >
                          <span className="dn-tb-menu-icon" aria-hidden="true"><Icon name={action.icon} size={16} /></span>
                          <span className="dn-tb-menu-label">{action.label}</span>
                        </button>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}

          <span className="dn-tb-sep" aria-hidden="true" />

          <div className="dn-tb-menu-wrap">
            <TbButton
              className="dn-tb-trigger dn-tb-insert-btn"
              title="插入内容"
              active={toolbarMenu === 'insert'}
              onClick={() => toggleToolbarMenu('insert')}
            >
              <Icon name="insert" size={15} />
              <span>插入</span>
              <Icon name="chevronDown" size={12} />
            </TbButton>
            {toolbarMenu === 'insert' ? (
              <div className={`dn-tb-popover dn-tb-insert-menu${insertView === 'table' ? ' is-picker' : ''}`} role="menu" aria-label="插入内容">
                {insertView === 'table' ? (
                  <div className="dn-tb-table-picker">
                    <div className="dn-tb-table-picker-head">
                      <button
                        type="button"
                        className="dn-tb-back"
                        title="返回插入菜单"
                        aria-label="返回插入菜单"
                        onClick={() => setInsertView('root')}
                      >
                        <Icon name="chevronLeft" size={15} />
                      </button>
                      <span className="dn-tb-table-picker-title">插入表格</span>
                      <span className="dn-tb-table-size">{tableHoverRows} × {tableHoverCols}</span>
                    </div>
                    <div className="dn-tb-table-picker-grid" onMouseLeave={() => setTableHover({ rows: 3, cols: 3 })}>
                      {Array.from({ length: TABLE_GRID_SIZE }, (_, rowIndex) => (
                        <div className="dn-tb-table-picker-row" key={rowIndex}>
                          {Array.from({ length: TABLE_GRID_SIZE }, (_, colIndex) => {
                            const active = rowIndex < tableHoverRows && colIndex < tableHoverCols
                            return (
                              <button
                                key={colIndex}
                                type="button"
                                className={`dn-tb-table-cell${active ? ' is-active' : ''}`}
                                title={`${rowIndex + 1} 行 × ${colIndex + 1} 列`}
                                aria-label={`插入 ${rowIndex + 1} 行 ${colIndex + 1} 列`}
                                onMouseEnter={() => setTableHover({ rows: rowIndex + 1, cols: colIndex + 1 })}
                                onClick={() => insertTableAtSize(rowIndex + 1, colIndex + 1)}
                              />
                            )
                          })}
                        </div>
                      ))}
                    </div>
                    <div className="dn-tb-table-picker-foot">点击插入表格，首行为表头</div>
                  </div>
                ) : (
                  <>
                    <div className="dn-tb-menu-caption">插入内容</div>
                    {INSERT_GROUPS.map((group) => (
                      <div className="dn-tb-insert-group" key={group.label}>
                        <div className="dn-tb-insert-group-label">{group.label}</div>
                        {group.items.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            role="menuitem"
                            className="dn-tb-insert-item"
                            title={item.hint}
                            onClick={() => chooseInsertItem(item.id)}
                          >
                            <span className="dn-tb-insert-icon" aria-hidden="true"><Icon name={item.icon} size={17} /></span>
                            <span className="dn-tb-insert-text">
                              <span className="dn-tb-insert-label">{item.label}</span>
                              <span className="dn-tb-insert-hint">{item.hint}</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    ))}
                  </>
                )}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="dn-editor-content">
        <EditorContent editor={editor} className="dn-editor-content-inner" />
      </div>

      {editable ? (
        <>
          <DragHandle editor={editor} className="dn-drag-handle" onNodeChange={handleNodeChange}>
            <span
              className="dn-drag-handle-grip"
              role="button"
              tabIndex={0}
              title="拖动调整顺序；点击打开块菜单"
              aria-label="块操作：点击打开菜单，拖动调整顺序"
              aria-haspopup="menu"
              onMouseDown={handleGripMouseDown}
              onClick={handleGripClick}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                openBlockMenu(event.currentTarget)
              }}
            >
              <svg width="15" height="15" viewBox="0 0 15 15" aria-hidden="true" focusable="false">
                <path d="M2.5 4h10M2.5 7.5h10M2.5 11h10" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              </svg>
            </span>
          </DragHandle>

          {blockMenu && menuInfo ? (
            <div
              ref={blockMenuElRef}
              className="dn-block-menu"
              role="menu"
              aria-label={`块操作：${blockLabel(menuNode)}`}
              style={{ left: `${blockMenu.x}px`, top: `${blockMenu.y}px` }}
              onMouseDown={(event) => event.preventDefault()}
            >
              <div className="dn-block-menu-head">
                <span>块操作</span>
                <span className="dn-block-menu-kind">{blockLabel(menuNode)}</span>
              </div>

              {menuConvertible ? (
                <>
                  <div className="dn-block-menu-caption">转换为</div>
                  <div className="dn-block-convert-grid" role="group" aria-label="转换为">
                    {BLOCK_CONVERT_OPTIONS.map((option) => {
                      const active = option.id === menuCurrentConvert
                      return (
                        <button
                          key={option.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active ? 'true' : 'false'}
                          disabled={active}
                          className={`dn-block-convert${active ? ' is-active' : ''}`}
                          title={option.label}
                          onClick={() => runBlockOperation((current, pos) => convertBlock(current, pos, option.id))}
                        >
                          <span className="dn-block-convert-icon" aria-hidden="true"><Icon name={option.icon} size={15} /></span>
                          <span className="dn-block-convert-label">{option.label}</span>
                        </button>
                      )
                    })}
                  </div>
                  <div className="dn-block-menu-sep" role="separator" />
                </>
              ) : null}

              {menuImageSrc ? (
                <button type="button" role="menuitem" className="dn-block-action" onClick={() => annotateFromBlockMenu(menuImageSrc)}>
                  <span className="dn-block-action-icon" aria-hidden="true"><Icon name="annotate" size={15} /></span>
                  <span>标注图片</span>
                </button>
              ) : null}
              <button type="button" role="menuitem" className="dn-block-action" onClick={() => runBlockOperation(duplicateBlock)}>
                <span className="dn-block-action-icon" aria-hidden="true"><Icon name="duplicate" size={15} /></span>
                <span>复制块</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="dn-block-action"
                disabled={!menuCanMoveUp}
                onClick={() => runBlockOperation((current, pos) => moveBlock(current, pos, -1))}
              >
                <span className="dn-block-action-icon" aria-hidden="true"><Icon name="moveUp" size={15} /></span>
                <span>上移</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="dn-block-action"
                disabled={!menuCanMoveDown}
                onClick={() => runBlockOperation((current, pos) => moveBlock(current, pos, 1))}
              >
                <span className="dn-block-action-icon" aria-hidden="true"><Icon name="moveDown" size={15} /></span>
                <span>下移</span>
              </button>
              <button type="button" role="menuitem" className="dn-block-action" onClick={handleInsertBelow}>
                <span className="dn-block-action-icon" aria-hidden="true"><Icon name="plus" size={15} /></span>
                <span>在下方插入内容</span>
              </button>
              <div className="dn-block-menu-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="dn-block-action is-danger"
                onClick={() => runBlockOperation(deleteBlock)}
              >
                <span className="dn-block-action-icon" aria-hidden="true"><Icon name="trash" size={15} /></span>
                <span>删除块</span>
              </button>
            </div>
          ) : null}

          {dropIndicator ? (
            <div
              className="dn-block-drop-line"
              aria-hidden="true"
              style={{
                left: `${dropIndicator.left}px`,
                top: `${dropIndicator.top}px`,
                width: `${dropIndicator.width}px`,
              }}
            />
          ) : null}
        </>
      ) : null}

      {editable ? (
        <BubbleMenu
          editor={editor}
          pluginKey="dnBubbleMenu"
          className="dn-bubble"
          role="toolbar"
          aria-label="文本格式"
          shouldShow={bubbleShouldShow}
          options={BUBBLE_OPTIONS}
        >
          <button
            type="button"
            className={`dn-bubble-btn${editor.isActive('bold') ? ' is-active' : ''}`}
            title="粗体"
            aria-label="粗体"
            aria-pressed={editor.isActive('bold') ? 'true' : 'false'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => runCommand((c) => c.toggleBold())}
          >
            <Icon name="bold" size={15} />
          </button>
          <button
            type="button"
            className={`dn-bubble-btn${editor.isActive('italic') ? ' is-active' : ''}`}
            title="斜体"
            aria-label="斜体"
            aria-pressed={editor.isActive('italic') ? 'true' : 'false'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => runCommand((c) => c.toggleItalic())}
          >
            <Icon name="italic" size={15} />
          </button>
          <button
            type="button"
            className={`dn-bubble-btn${editor.isActive('strike') ? ' is-active' : ''}`}
            title="删除线"
            aria-label="删除线"
            aria-pressed={editor.isActive('strike') ? 'true' : 'false'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => runCommand((c) => c.toggleStrike())}
          >
            <Icon name="strike" size={15} />
          </button>
          <button
            type="button"
            className={`dn-bubble-btn${editor.isActive('code') ? ' is-active' : ''}`}
            title="行内代码"
            aria-label="行内代码"
            aria-pressed={editor.isActive('code') ? 'true' : 'false'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => runCommand((c) => c.toggleCode())}
          >
            <Icon name="code" size={15} />
          </button>
          <span className="dn-bubble-sep" aria-hidden="true" />
          <button
            type="button"
            className={`dn-bubble-btn${editor.isActive('link') ? ' is-active' : ''}`}
            title="链接"
            aria-label="链接"
            aria-pressed={editor.isActive('link') ? 'true' : 'false'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={applyLink}
          >
            <Icon name="link" size={15} />
          </button>
        </BubbleMenu>
      ) : null}

      {editable && slash ? (
        <div
          ref={slashMenuRef}
          className="dn-slash"
          role="listbox"
          aria-label="插入内容"
          style={{ left: `${slash.x}px`, top: `${slash.y}px` }}
        >
          {slashItems.length ? (
            slashItems.map((item, index) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={index === slashIndex ? 'true' : 'false'}
                className={`dn-slash-item${index === slashIndex ? ' is-active' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => {
                  slashIndexRef.current = index
                  setSlashIndex(index)
                }}
                onClick={() => chooseSlashItem(item)}
              >
                <span className="dn-slash-icon" aria-hidden="true"><Icon name={item.icon} size={17} /></span>
                <span className="dn-slash-text">
                  <span className="dn-slash-label">{item.label}</span>
                  <span className="dn-slash-hint">{item.hint}</span>
                </span>
              </button>
            ))
          ) : (
            <div className="dn-slash-empty">没有匹配的命令</div>
          )}
        </div>
      ) : null}

      <input
        ref={fileInputRef}
        className="dn-editor-file"
        type="file"
        accept={IMAGE_ACCEPT}
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleFileInputChange}
      />
    </div>
  )
})

export default NoteEditor
