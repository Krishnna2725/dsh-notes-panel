// Shared icon set for the notes panel, backed by Lucide (lucide-react, ISC).
// Keeping the small `Icon({ name })` facade means every existing call site picks up
// the modern stroke icons without changing, while the editor can use the same set
// for its toolbar, insert menu, table menu and slash commands.

import React from 'react'
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRight,
  ArrowRightToLine,
  ArrowUp,
  ArrowUpDown,
  ArrowUpToLine,
  Bold,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Code,
  Columns3,
  Copy,
  Eraser,
  Folder,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Image,
  ImageOff,
  Info,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  MoreHorizontal,
  NotebookPen,
  PencilLine,
  PenLine,
  Plus,
  Quote,
  RefreshCw,
  Redo2,
  RotateCcw,
  Rows3,
  Search,
  Sparkles,
  SquareCode,
  StickyNote,
  Strikethrough,
  Table2,
  TableProperties,
  Tag,
  Trash2,
  TriangleAlert,
  Type,
  Undo2,
  Workflow,
  X,
} from 'lucide-react'

/** Name -> Lucide component. Extra aliases let older call sites keep working. */
const ICONS = {
  // shell / panel / notes list (existing names)
  alert: TriangleAlert,
  arrowRight: ArrowRight,
  check: Check,
  chevronDown: ChevronDown,
  chevronLeft: ChevronLeft,
  chevronRight: ChevronRight,
  clock: Clock,
  close: X,
  copy: Copy,
  edit: PencilLine,
  folder: Folder,
  image: Image,
  imageOff: ImageOff,
  info: Info,
  link: Link,
  more: MoreHorizontal,
  note: StickyNote,
  plus: Plus,
  refresh: RefreshCw,
  restore: RotateCcw,
  search: Search,
  sort: ArrowUpDown,
  sparkle: Sparkles,
  tag: Tag,
  text: Type,
  trash: Trash2,
  warning: TriangleAlert,

  // annotator
  eraser: Eraser,
  pen: PenLine,
  redo: Redo2,
  undo: Undo2,

  // editor toolbar / insert menu / slash menu
  bold: Bold,
  italic: Italic,
  strike: Strikethrough,
  strikethrough: Strikethrough,
  code: Code,
  codeBlock: SquareCode,
  bulletList: List,
  orderedList: ListOrdered,
  taskList: ListTodo,
  blockquote: Quote,
  mermaid: Workflow,
  horizontalRule: Minus,
  heading1: Heading1,
  heading2: Heading2,
  heading3: Heading3,
  heading4: Heading4,
  heading5: Heading5,
  heading6: Heading6,
  paragraph: Type,
  table: Table2,
  tableProperties: TableProperties,
  insert: Plus,

  // block menu actions
  annotate: PenLine,
  moveUp: ArrowUp,
  moveDown: ArrowDown,
  duplicate: Copy,

  // table menu
  arrowLeftToLine: ArrowLeftToLine,
  arrowRightToLine: ArrowRightToLine,
  arrowUpToLine: ArrowUpToLine,
  arrowDownToLine: ArrowDownToLine,
  rows3: Rows3,
  columns3: Columns3,
}

export function Icon({ name, size = 16, className = '', strokeWidth = 1.75, ...rest }) {
  const Component = ICONS[name]
  if (!Component) return null
  return (
    <Component
      className={`dn-icon ${className}`.trim()}
      width={size}
      height={size}
      strokeWidth={strokeWidth}
      aria-hidden="true"
      focusable="false"
      {...rest}
    />
  )
}

/** Brand mark for the guide card, panel header and note rows. */
export function NoteIcon({ size = 18, className = '', ...rest }) {
  return (
    <NotebookPen
      className={`dn-icon dn-note-mark ${className}`.trim()}
      width={size}
      height={size}
      strokeWidth={1.8}
      aria-hidden="true"
      focusable="false"
      {...rest}
    />
  )
}

export default Icon
