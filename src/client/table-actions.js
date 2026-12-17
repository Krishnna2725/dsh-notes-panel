// Table editing actions used by the editor toolbar.
//
// Kept free of React/DOM so tests/table-actions.test.mjs can drive a real TipTap
// editor headlessly. GFM only has a header row + body rows, while TipTap lets any
// row hold tableHeader / tableCell nodes independently. After every structural
// command we therefore normalize the table: first row = tableHeader, all other
// rows = tableCell. Without that, inserting a row above the header or deleting the
// header row would make the strict Markdown serializer fall back to raw HTML.

export const TABLE_ACTIONS = [
  { id: 'addRowBefore', command: 'addRowBefore', label: '上方插入行', hint: '在当前行上方插入一行', icon: 'arrowUpToLine', group: 'insert' },
  { id: 'addRowAfter', command: 'addRowAfter', label: '下方插入行', hint: '在当前行下方插入一行', icon: 'arrowDownToLine', group: 'insert' },
  { id: 'addColumnBefore', command: 'addColumnBefore', label: '左侧插入列', hint: '在当前列左侧插入一列', icon: 'arrowLeftToLine', group: 'insert' },
  { id: 'addColumnAfter', command: 'addColumnAfter', label: '右侧插入列', hint: '在当前列右侧插入一列', icon: 'arrowRightToLine', group: 'insert' },
  { id: 'deleteRow', command: 'deleteRow', label: '删除当前行', hint: '删除光标所在的行', icon: 'rows3', group: 'delete' },
  { id: 'deleteColumn', command: 'deleteColumn', label: '删除当前列', hint: '删除光标所在的列', icon: 'columns3', group: 'delete' },
  { id: 'deleteTable', command: 'deleteTable', label: '删除表格', hint: '移除整个表格', icon: 'trash', group: 'danger' },
]

/** Find the innermost table containing the current selection. */
function currentTable(editor) {
  const { selection } = editor.state
  if (!selection || !selection.$from) return null
  for (let depth = selection.$from.depth; depth > 0; depth--) {
    if (selection.$from.node(depth).type.name === 'table') {
      return { node: selection.$from.node(depth), pos: selection.$from.before(depth) }
    }
  }
  return null
}

/**
 * Make the table under the caret Markdown-serializable again: first row cells are
 * tableHeader, every following row is tableCell. Cell content and attrs stay put.
 * Returns true when a transaction was dispatched.
 */
export function normalizeTableHeaderRows(editor) {
  if (!editor || editor.isDestroyed) return false
  const { state } = editor
  const table = currentTable(editor)
  if (!table) return false
  const headerType = state.schema.nodes.tableHeader
  const cellType = state.schema.nodes.tableCell
  if (!headerType || !cellType) return false
  const tr = state.tr
  let rowIndex = 0
  table.node.forEach((row, rowOffset) => {
    if (row.type.name !== 'tableRow') {
      rowIndex += 1
      return
    }
    const rowPos = table.pos + 1 + rowOffset
    let cellIndex = 0
    row.forEach((cell, cellOffset) => {
      const targetType = rowIndex === 0 ? headerType : cellType
      if (cell.type !== targetType) {
        // Header cells and body cells have the same content expression, so the node
        // size is unchanged and the original positions remain valid for the whole loop.
        tr.setNodeMarkup(rowPos + 1 + cellOffset, targetType, cell.attrs)
      }
      cellIndex += 1
    })
    rowIndex += 1
  })
  if (!tr.docChanged) return false
  editor.view.dispatch(tr)
  return true
}

/** Whether a table action is currently allowed (e.g. deleteRow needs a deletable row). */
export function canTableAction(editor, actionId) {
  const action = TABLE_ACTIONS.find((item) => item.id === actionId)
  if (!action || !editor || editor.isDestroyed || !editor.isEditable) return false
  try {
    return Boolean(editor.can().chain().focus()[action.command]().run())
  } catch {
    return false
  }
}

/** Run a table action and keep the header row normalized for Markdown. */
export function runTableAction(editor, actionId) {
  const action = TABLE_ACTIONS.find((item) => item.id === actionId)
  if (!action || !editor || editor.isDestroyed || !editor.isEditable) return false
  let ok = false
  try {
    ok = Boolean(editor.chain().focus()[action.command]().run())
  } catch {
    return false
  }
  if (!ok) return false
  if (actionId !== 'deleteTable') normalizeTableHeaderRows(editor)
  return true
}
