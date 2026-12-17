// Block-level actions used by the drag-handle menu.
//
// Kept free of React/DOM so the same functions can be exercised headlessly by
// tests/block-actions.test.mjs. Every operation works on a top-level block
// identified by its ProseMirror position (the `pos` reported by DragHandle's
// onNodeChange callback).

import { NodeSelection, TextSelection } from '@tiptap/pm/state'

/** Conversion targets offered for text-like blocks. `id` doubles as the menu key. */
export const BLOCK_CONVERT_OPTIONS = [
  { id: 'paragraph', label: '正文', icon: 'paragraph' },
  { id: 'heading1', label: '标题 1', icon: 'heading1' },
  { id: 'heading2', label: '标题 2', icon: 'heading2' },
  { id: 'heading3', label: '标题 3', icon: 'heading3' },
  { id: 'heading4', label: '标题 4', icon: 'heading4' },
  { id: 'heading5', label: '标题 5', icon: 'heading5' },
  { id: 'heading6', label: '标题 6', icon: 'heading6' },
  { id: 'bulletList', label: '列表', icon: 'bulletList' },
  { id: 'orderedList', label: '编号', icon: 'orderedList' },
  { id: 'taskList', label: '待办', icon: 'taskList' },
  { id: 'blockquote', label: '引用', icon: 'blockquote' },
  { id: 'codeBlock', label: '代码', icon: 'codeBlock' },
]

const CONVERT_IDS = new Set(BLOCK_CONVERT_OPTIONS.map((option) => option.id))
const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList'])
const TEXT_BLOCK_TYPES = new Set(['paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock'])

/** Return the top-level block that starts at `pos`, or null. */
export function blockAt(editor, pos) {
  if (!editor || editor.isDestroyed || typeof pos !== 'number' || !Number.isFinite(pos)) return null
  let found = null
  editor.state.doc.forEach((node, offset) => {
    if (offset === pos) {
      found = { pos: offset, node, end: offset + node.nodeSize }
      return false
    }
    return true
  })
  return found
}

/** The conversion id matching this block's current format, or null for non-text blocks. */
export function convertTargetId(node) {
  if (!node || !node.type) return null
  switch (node.type.name) {
    case 'paragraph':
      return 'paragraph'
    case 'heading': {
      const level = Number(node.attrs && node.attrs.level)
      return level >= 1 && level <= 6 ? `heading${level}` : null
    }
    case 'bulletList':
      return 'bulletList'
    case 'orderedList':
      return 'orderedList'
    case 'taskList':
      return 'taskList'
    case 'blockquote':
      return 'blockquote'
    case 'codeBlock':
      return 'codeBlock'
    default:
      return null
  }
}

export function isConvertible(node) {
  return Boolean(node && TEXT_BLOCK_TYPES.has(node.type.name))
}

/** Human-readable current block type for the menu header. */
export function blockLabel(node) {
  if (!node || !node.type) return ''
  switch (node.type.name) {
    case 'paragraph':
      return '正文'
    case 'heading':
      return `标题 ${(node.attrs && node.attrs.level) || 1}`
    case 'bulletList':
      return '项目符号列表'
    case 'orderedList':
      return '编号列表'
    case 'taskList':
      return '任务清单'
    case 'blockquote':
      return '引用'
    case 'codeBlock':
      return '代码块'
    case 'image':
      return '图片'
    case 'mermaid':
      return 'Mermaid 图表'
    case 'table':
      return '表格'
    case 'horizontalRule':
      return '分割线'
    default:
      return node.type.name
  }
}

/** Position of the first textblock inside a block (start of its inline content). */
function firstTextPos(node, pos) {
  let found = null
  node.descendants((child, offset) => {
    if (found !== null) return false
    if (child.isTextblock) {
      found = pos + 1 + offset
      return false
    }
    return true
  })
  return found === null ? pos + 1 : found
}

/** End of the last textblock inside a block (used for selecting multi-item lists). */
function lastTextEnd(node, pos) {
  let found = null
  node.descendants((child, offset) => {
    if (child.isTextblock) found = pos + 1 + offset + child.content.size
    return true
  })
  return found === null ? pos + node.nodeSize - 1 : found
}

function setSelectionNear(tr, pos) {
  const size = tr.doc.content.size
  const $pos = tr.doc.resolve(Math.max(0, Math.min(pos, size)))
  let selection = null
  try {
    selection = TextSelection.near($pos, 1)
  } catch {
    selection = null
  }
  if (selection) tr.setSelection(selection)
}

function applyTarget(editor, targetId, range) {
  const option = BLOCK_CONVERT_OPTIONS.find((item) => item.id === targetId)
  if (!option) return false
  const chain = editor.chain().focus()
  if (range) chain.setTextSelection(range)
  switch (targetId) {
    case 'paragraph':
      chain.setParagraph().run()
      break
    case 'heading1':
      chain.setHeading({ level: 1 }).run()
      break
    case 'heading2':
      chain.setHeading({ level: 2 }).run()
      break
    case 'heading3':
      chain.setHeading({ level: 3 }).run()
      break
    case 'heading4':
      chain.setHeading({ level: 4 }).run()
      break
    case 'heading5':
      chain.setHeading({ level: 5 }).run()
      break
    case 'heading6':
      chain.setHeading({ level: 6 }).run()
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
    default:
      return false
  }
  return true
}

/**
 * Convert the block at `pos` to another text-like format.
 *
 * Blocks are normalized to a paragraph first (headings/code unwrapped, quotes
 * lifted, list items lifted) so "heading -> quote" becomes `> H` rather than
 * `> # H`. Lists are lifted as a whole range so "list -> paragraph/heading"
 * converts every item, matching the user's mental model of one list block.
 */
export function convertBlock(editor, pos, targetId) {
  if (!editor || editor.isDestroyed || !editor.isEditable || !CONVERT_IDS.has(targetId)) return false
  const info = blockAt(editor, pos)
  if (!info) return false
  const node = info.node
  const name = node.type.name
  if (convertTargetId(node) === targetId) return false

  if (LIST_TYPES.has(name)) {
    if (LIST_TYPES.has(targetId)) {
      // Switching list flavour keeps the list structure; a caret in the first
      // item is enough for toggleBulletList/toggleOrderedList/toggleTaskList.
      return applyTarget(editor, targetId, { from: firstTextPos(node, pos), to: firstTextPos(node, pos) })
    }
    const itemType = name === 'taskList' ? 'taskItem' : 'listItem'
    const from = firstTextPos(node, pos)
    const to = lastTextEnd(node, pos)
    const chain = editor.chain().focus()
    if (to > from) chain.setTextSelection({ from, to })
    chain.liftListItem(itemType).run()
    if (targetId === 'paragraph') return true
    // After lifting, the selection spans the resulting paragraphs, so heading /
    // quote / code commands apply to every lifted item. StarterKit's trailingNode
    // may keep an empty paragraph at the end of the document; that is editing UX,
    // not part of the conversion.
    return applyTarget(editor, targetId)
  }

  const first = firstTextPos(node, pos)
  const chain = editor.chain().focus().setTextSelection(first)
  if (name === 'heading' || name === 'codeBlock') chain.setParagraph()
  else if (name === 'blockquote') chain.toggleBlockquote()
  chain.run()
  if (targetId === 'paragraph') return true
  return applyTarget(editor, targetId)
}

/** Index of the top-level block starting at `pos`, or -1. */
export function blockIndexAt(editor, pos) {
  if (!editor || editor.isDestroyed || typeof pos !== 'number' || !Number.isFinite(pos)) return -1
  let index = -1
  editor.state.doc.forEach((_node, offset, i) => {
    if (offset === pos) index = i
  })
  return index
}

/**
 * Move the top-level block at `sourceIndex` so it sits before `insertIndex` in the
 * list of the *remaining* blocks (0..remaining.length; remaining.length means "at
 * the end"). `insertIndex === sourceIndex` is the block's current gap and is a no-op.
 *
 * This is deliberately index-based rather than coordinate-based: the drag UI computes
 * the gap from DOM rects, and the actual move is a simple delete + insert transaction,
 * so it is deterministic and can be tested headlessly.
 */
export function moveBlockToIndex(editor, sourceIndex, insertIndex) {
  if (!editor || editor.isDestroyed || !editor.isEditable) return false
  if (!Number.isInteger(sourceIndex) || !Number.isInteger(insertIndex)) return false
  const blocks = []
  editor.state.doc.forEach((node, offset) => blocks.push({ node, pos: offset, end: offset + node.nodeSize }))
  if (sourceIndex < 0 || sourceIndex >= blocks.length) return false
  if (insertIndex < 0 || insertIndex > blocks.length - 1) return false
  if (insertIndex === sourceIndex) return false

  const remaining = blocks.filter((_block, i) => i !== sourceIndex)
  const source = blocks[sourceIndex]
  const targetPos = insertIndex >= remaining.length ? editor.state.doc.content.size : remaining[insertIndex].pos

  const tr = editor.state.tr.delete(source.pos, source.end)
  const mapped = tr.mapping.map(targetPos, -1)
  tr.insert(mapped, source.node)
  if (source.node.isAtom) {
    tr.setSelection(NodeSelection.create(tr.doc, mapped))
  } else {
    setSelectionNear(tr, mapped + 1)
  }
  editor.view.dispatch(tr)
  return true
}

/** Whether the block can move one slot up (-1) or down (+1). */
export function canMoveBlock(editor, pos, direction) {
  if (!editor || editor.isDestroyed) return false
  const index = blockIndexAt(editor, pos)
  if (index < 0) return false
  const next = index + (direction < 0 ? -1 : 1)
  return next >= 0 && next < editor.state.doc.childCount
}

/** Swap the block at `pos` with its previous (-1) or next (+1) sibling. */
export function moveBlock(editor, pos, direction) {
  if (!editor || editor.isDestroyed || !editor.isEditable) return false
  const index = blockIndexAt(editor, pos)
  if (index < 0) return false
  return moveBlockToIndex(editor, index, index + (direction < 0 ? -1 : 1))
}

/** Insert a copy of the block right after itself. */
export function duplicateBlock(editor, pos) {
  if (!editor || editor.isDestroyed || !editor.isEditable) return false
  const info = blockAt(editor, pos)
  if (!info) return false
  const tr = editor.state.tr.insert(info.end, info.node.copy(info.node.content))
  if (info.node.isAtom) {
    tr.setSelection(NodeSelection.create(tr.doc, info.end))
  } else {
    setSelectionNear(tr, info.end + 1)
  }
  editor.view.dispatch(tr)
  return true
}

/** Delete the block. The document always keeps at least one paragraph. */
export function deleteBlock(editor, pos) {
  if (!editor || editor.isDestroyed || !editor.isEditable) return false
  const info = blockAt(editor, pos)
  if (!info) return false
  const tr = editor.state.tr.delete(info.pos, info.end)
  if (tr.doc.childCount === 0) {
    tr.insert(0, editor.schema.nodes.paragraph.create())
  }
  const $pos = tr.doc.resolve(Math.max(0, Math.min(info.pos, tr.doc.content.size)))
  let selection = null
  try {
    selection = TextSelection.near($pos, -1)
  } catch {
    selection = null
  }
  if (selection) tr.setSelection(selection)
  editor.view.dispatch(tr)
  return true
}

/**
 * Insert an empty paragraph after the block and place the caret in it.
 * Returns the caret position so the caller can open the slash menu there.
 */
export function insertBlockBelow(editor, pos) {
  if (!editor || editor.isDestroyed || !editor.isEditable) return null
  const info = blockAt(editor, pos)
  const insertAt = info ? Math.min(info.end, editor.state.doc.content.size) : editor.state.doc.content.size
  editor
    .chain()
    .focus()
    .insertContentAt(insertAt, { type: 'paragraph' })
    .setTextSelection(insertAt + 1)
    .run()
  if (editor.isDestroyed) return null
  return editor.state.selection.from
}
