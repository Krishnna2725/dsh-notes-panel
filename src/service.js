import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

const MAX_CONTENT_CHARS = 200_000
const MAX_IMAGE_BYTES = 12 * 1024 * 1024
const MAX_ANNOTATION_BYTES = 3 * 1024 * 1024
const MAX_TAGS = 30
const MAX_TAG_CHARS = 40
const REV_LENGTH = 16
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i

const IMAGE_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

export class NotesError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'NotesError'
    this.code = code
    this.details = details
  }
}

function fail(code, message, details = {}) {
  throw new NotesError(code, message, details)
}

function nowIso() {
  return new Date().toISOString()
}

/**
 * Stable content revision: the same title/content/tags always hash to the same
 * rev, and any edit to one of them changes it. `updatedAt` is deliberately not
 * part of the hash so reading the same content always yields the same rev.
 */
export function noteRev(note) {
  return crypto
    .createHash('sha1')
    .update(JSON.stringify({ title: note.title ?? '', content: note.content ?? '', tags: note.tags ?? [] }))
    .digest('hex')
    .slice(0, REV_LENGTH)
}

/**
 * Normalize an image reference from note Markdown / client input to `assets/...`.
 * Returns null for absolute paths, `..` traversal or anything outside
 * `notes/assets`, so annotation metadata can only ever be keyed to safe paths.
 */
function normalizeAssetPath(input) {
  let raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return null
  const fileUrl = /[?&]path=([^&#]+)/.exec(raw)
  if (/api\/file\?/.test(raw) && fileUrl) {
    try {
      raw = decodeURIComponent(fileUrl[1])
    } catch {
      return null
    }
  } else if (/%[0-9A-Fa-f]{2}/.test(raw)) {
    try {
      raw = decodeURIComponent(raw)
    } catch {
      // keep the literal path when it is not valid percent-encoding
    }
  }
  let s = raw.replace(/\\/g, '/').replace(/^\.\//, '')
  if (s.startsWith('notes/')) s = s.slice('notes/'.length)
  if (!s || s.startsWith('/') || /^[A-Za-z]:/.test(s)) return null
  const parts = s.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) return null
  if (parts[0] !== 'assets' || parts.length < 2) return null
  return parts.join('/')
}

function cleanText(value, max = MAX_CONTENT_CHARS) {
  const text = typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : ''
  if (text.length > max) fail('too_large', `内容过长（最多 ${max} 字符）`, { max })
  return text
}

function cleanTitle(value, fallback = '未命名笔记') {
  const title = String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
  return title || fallback
}

export function cleanTag(value) {
  let tag = String(value ?? '').trim().replace(/^#+/, '').replace(/\s+/g, ' ')
  tag = tag.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!tag) return ''
  return toArray(tag).slice(0, MAX_TAG_CHARS).join('')
}

function toArray(value) {
  return Array.from(value)
}

function tagKey(tag) {
  return tag.toLocaleLowerCase()
}

function normalizeTags(values, fallback = []) {
  const raw = values === undefined || values === null ? fallback : values
  if (!Array.isArray(raw)) fail('bad_request', 'tags 必须是字符串数组')
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const tag = cleanTag(item)
    if (!tag) continue
    const key = tagKey(tag)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
  }
  if (out.length > MAX_TAGS) fail('bad_request', `一篇笔记最多 ${MAX_TAGS} 个标签`)
  return out
}

function slugify(title) {
  const slug = String(title ?? '')
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40)
  return slug || 'note'
}

function shortId(id) {
  return String(id).replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'note'
}

function parseDate(value, fallback) {
  if (typeof value === 'string') {
    const t = Date.parse(value)
    if (!Number.isNaN(t)) return new Date(t).toISOString()
  }
  return fallback
}

function unquote(raw) {
  const s = raw.trim()
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s)
    } catch {
      return s.slice(1, -1)
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1)
  return s
}

function parseInlineList(raw) {
  const s = raw.trim()
  if (!s) return []
  if (!s.startsWith('[') || !s.endsWith(']')) return [unquote(s)]
  const inner = s.slice(1, -1)
  const out = []
  let cur = ''
  let quote = null
  let escaped = false
  for (const ch of inner) {
    if (quote) {
      if (escaped) {
        cur += ch
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quote) {
        quote = null
      } else {
        cur += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === ',') {
      out.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur.trim())
  return out.filter(Boolean)
}

/**
 * Parse the small, human-editable YAML-ish front matter we write.
 * Anything that does not look like our header is treated as plain Markdown.
 */
export function parseNoteText(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '')
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  if (lines[0] !== '---') return { meta: {}, body: source }
  let close = -1
  let valid = true
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (line === '---') {
      close = i
      break
    }
    if (line.trim() === '') continue
    if (/^[A-Za-z][A-Za-z0-9_-]*:\s?/.test(line)) continue
    valid = false
    break
  }
  if (close < 0 || !valid) return { meta: {}, body: source }
  const meta = {}
  for (let i = 1; i < close; i += 1) {
    const m = /^([A-Za-z][A-Za-z0-9_-]*):\s?(.*)$/.exec(lines[i])
    if (!m) continue
    meta[m[1]] = m[2].trim()
  }
  return { meta, body: lines.slice(close + 1).join('\n') }
}

function firstHeading(body) {
  const m = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(body || '')
  if (!m) return ''
  return m[1].replace(/[*_`~]/g, '').trim().slice(0, 200)
}

function serializeNote(note) {
  const lines = [
    '---',
    `id: ${note.id}`,
    `title: ${JSON.stringify(note.title)}`,
    `tags: [${note.tags.map((t) => JSON.stringify(t)).join(', ')}]`,
    `created: ${note.createdAt}`,
    `updated: ${note.updatedAt}`,
  ]
  if (note.trashedAt) lines.push(`trashed: ${note.trashedAt}`)
  lines.push('---', '')
  return lines.join('\n') + (note.content ?? '')
}

// Summarize a note body for the list / @ menu. Plain text and heading text
// come first; code/mermaid blocks and images are counted separately so a note
// that only contains an image or a diagram never reads as "空白笔记".
function excerptOf(content) {
  const SUMMARY_MAX = 120
  let rest = String(content ?? '').replace(/\r\n?/g, '\n')
  if (!rest.trim()) return ''

  // Pull out fenced blocks before counting images / flattening text so code
  // samples and Mermaid labels do not leak into the preview.
  let mermaidCount = 0
  rest = rest.replace(
    /(^|\n)(```|~~~)mermaid[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g,
    (_match, lead) => {
      mermaidCount += 1
      return lead + ' '
    },
  )
  let codeCount = 0
  rest = rest.replace(
    /(^|\n)(```|~~~)[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g,
    (_match, lead) => {
      codeCount += 1
      return lead + ' '
    },
  )

  const imageCount = (rest.match(/!\[[^\]]*\]\([^)\n]*\)/g) || []).length
    + (rest.match(/<img\b[^>]*>/gi) || []).length

  const text = rest
    .replace(/!\[[^\]]*\]\([^)\n]*\)/g, ' ')
    .replace(/<img\b[^>]*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote)>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const media = []
  if (mermaidCount) media.push('Mermaid 图表')
  if (codeCount) media.push('代码块')
  if (imageCount) media.push(`${imageCount} 张图片`)
  if (!text) return media.join(' · ').slice(0, SUMMARY_MAX)
  if (!media.length) return text.slice(0, SUMMARY_MAX)

  const suffix = ` · ${media.join(' · ')}`
  const room = Math.max(8, SUMMARY_MAX - suffix.length - 1)
  const head = text.length > room ? `${text.slice(0, room).trimEnd()}…` : text
  return `${head}${suffix}`.slice(0, SUMMARY_MAX)
}

export function extractNoteId(input) {
  const s = String(input ?? '').trim()
  const patterns = [
    /dsh-note:([A-Za-z0-9_-]{4,64})/,
    /\(id:\s*([A-Za-z0-9_-]{4,64})\)/i,
    /(?:note[_\s-]?id|笔记\s*id)\s*[:：]\s*([A-Za-z0-9_-]{4,64})/i,
  ]
  for (const pattern of patterns) {
    const m = pattern.exec(s)
    if (m) return m[1]
  }
  return s
}

function validId(id) {
  return /^[A-Za-z0-9_-]{4,64}$/.test(id)
}

async function exists(file) {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}

export class NotesService {
  constructor(workspace) {
    this.workspace = path.resolve(workspace)
    this.notesDir = path.join(this.workspace, 'notes')
    this.trashDir = path.join(this.notesDir, 'trash')
    this.assetsDir = path.join(this.notesDir, 'assets')
    this.filesDir = path.join(this.notesDir, 'files')
    this.annotationsDir = path.join(this.notesDir, 'annotations')
  }

  async init() {
    for (const dir of [this.notesDir, this.trashDir, this.assetsDir, this.filesDir]) {
      await fs.mkdir(dir, { recursive: true })
    }
    await this._recover()
  }

  async _recover() {
    for (const dir of [this.notesDir, this.trashDir]) {
      let entries = []
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue
        const name = entry.name
        if (!/\.md\.[A-Za-z0-9]+\.tmp$/.test(name)) continue
        const tmp = path.join(dir, name)
        const target = path.join(dir, name.replace(/\.[A-Za-z0-9]+\.tmp$/, ''))
        try {
          if (await exists(target)) await fs.unlink(tmp)
          else await fs.rename(tmp, target)
        } catch {
          // A leftover temp file is harmless; never block startup for it.
        }
      }
    }
    // Annotation metadata is written lazily; only sweep stale temp files when
    // the directory already exists (never create it during recovery).
    try {
      const entries = await fs.readdir(this.annotationsDir, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isFile() || !/\.json\.[A-Za-z0-9]+\.tmp$/.test(entry.name)) continue
        try {
          await fs.unlink(path.join(this.annotationsDir, entry.name))
        } catch {
          // ignore stale annotation temp files
        }
      }
    } catch {
      // annotations dir absent: nothing to recover
    }
  }

  _areaDir(area) {
    return area === 'trash' ? this.trashDir : this.notesDir
  }

  _rel(abs) {
    return path.relative(this.workspace, abs).split(path.sep).join('/')
  }

  async _loadArea(area) {
    const dir = this._areaDir(area)
    let entries = []
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return []
    }
    const notes = []
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.') || !entry.name.endsWith('.md')) continue
      const abs = path.join(dir, entry.name)
      let stat
      let text
      try {
        stat = await fs.stat(abs)
        text = await fs.readFile(abs, 'utf8')
      } catch {
        continue
      }
      const { meta, body } = parseNoteText(text)
      let id = typeof meta.id === 'string' ? meta.id.trim() : ''
      if (!validId(id)) {
        const hash = crypto.createHash('sha1').update(`${area}/${entry.name}`).digest('hex').slice(0, 12)
        id = `file-${hash}`
      }
      const created = parseDate(meta.created, stat.birthtime?.toISOString?.() || stat.mtime.toISOString())
      const updated = parseDate(meta.updated, stat.mtime.toISOString())
      const trashedAt = parseDate(meta.trashed, undefined)
      const title = cleanTitle(unquote(meta.title || '') || firstHeading(body) || path.basename(entry.name, '.md').replace(/-[A-Za-z0-9]{8}$/, '') || '未命名笔记')
      const tags = normalizeTags(parseInlineList(meta.tags || ''))
      // A titled note with no readable body (e.g. only a title) is not a blank
      // note; reserve "空白笔记" for notes that still have the default title.
      const excerpt = excerptOf(body) || (title !== '未命名笔记' ? '暂无正文' : '')
      notes.push({
        id,
        title,
        tags,
        content: body,
        createdAt: created,
        updatedAt: updated,
        trashedAt: trashedAt || undefined,
        area,
        filename: entry.name,
        path: this._rel(abs),
        excerpt,
      })
    }
    return notes
  }

  async _loadAll() {
    const [active, trashed] = await Promise.all([
      this._loadArea('active'),
      this._loadArea('trash'),
    ])
    // A duplicate id should be impossible in normal use; keep the first file
    // (active, then trash) so links stay deterministic.
    const seen = new Set()
    const out = []
    for (const note of [...active, ...trashed]) {
      if (seen.has(note.id)) continue
      seen.add(note.id)
      out.push(note)
    }
    return out
  }

  _toPublic(note, { content = true } = {}) {
    const out = {
      id: note.id,
      rev: noteRev(note),
      title: note.title,
      tags: note.tags,
      excerpt: note.excerpt,
      status: note.area === 'active' ? 'active' : 'trashed',
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      path: note.path,
      trashedAt: note.trashedAt || null,
    }
    if (content) out.content = note.content
    return out
  }

  async list({ query = '', tag = '', status = 'active' } = {}) {
    const all = await this._loadAll()
    const q = String(query ?? '').trim().toLocaleLowerCase()
    const tagFilter = cleanTag(tag)
    const tagFilterKey = tagKey(tagFilter)
    const wantStatus = status === 'all' || status === 'active' || status === 'trashed' ? status : 'active'
    const notes = []
    for (const note of all) {
      const noteStatus = note.area === 'active' ? 'active' : 'trashed'
      if (wantStatus !== 'all' && noteStatus !== wantStatus) continue
      if (tagFilter && !note.tags.some((t) => tagKey(t) === tagFilterKey)) continue
      if (q) {
        const haystack = `${note.title}\n${note.tags.join(' ')}\n${note.content}`.toLocaleLowerCase()
        if (!haystack.includes(q)) continue
      }
      notes.push(this._toPublic(note, { content: false }))
    }
    notes.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    const counts = new Map()
    const names = new Map()
    for (const note of all) {
      if (note.area === 'trash') continue
      for (const tag of note.tags) {
        const key = tagKey(tag)
        counts.set(key, (counts.get(key) || 0) + 1)
        if (!names.has(key)) names.set(key, tag)
      }
    }
    const tags = Array.from(counts.entries())
      .map(([key, count]) => ({ name: names.get(key), count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
    return { notes, tags, workspace: this.workspace, notesDir: this.notesDir }
  }

  async get(input) {
    const id = extractNoteId(input)
    if (!validId(id)) fail('bad_id', '笔记 id 格式不正确')
    const all = await this._loadAll()
    const note = all.find((n) => n.id === id)
    if (!note) fail('not_found', `找不到笔记：${id}`, { id })
    return this._toPublic(note)
  }

  async _findMutable(input) {
    const id = extractNoteId(input)
    if (!validId(id)) fail('bad_id', '笔记 id 格式不正确')
    const dirs = ['active', 'trash']
    for (const area of dirs) {
      const notes = await this._loadArea(area)
      const note = notes.find((n) => n.id === id)
      if (note) return { note, abs: path.join(this._areaDir(area), note.filename) }
    }
    fail('not_found', `找不到笔记：${id}`, { id })
  }

  async _writeAt(dir, filename, note) {
    await fs.mkdir(dir, { recursive: true })
    const abs = path.join(dir, filename)
    const tmp = `${abs}.${crypto.randomBytes(4).toString('hex')}.tmp`
    await fs.writeFile(tmp, serializeNote(note), 'utf8')
    await fs.rename(tmp, abs)
    return abs
  }

  async _uniqueName(dir, title, id) {
    const base = `${slugify(title)}-${shortId(id)}.md`
    if (!(await exists(path.join(dir, base)))) return base
    for (let i = 2; i < 1000; i += 1) {
      const candidate = `${slugify(title)}-${shortId(id)}-${i}.md`
      if (!(await exists(path.join(dir, candidate)))) return candidate
    }
    fail('conflict', '无法为笔记生成唯一文件名')
  }

  async create({ title, content, tags } = {}) {
    const id = crypto.randomUUID()
    const ts = nowIso()
    const note = {
      id,
      title: cleanTitle(title),
      tags: normalizeTags(tags),
      content: cleanText(content),
      createdAt: ts,
      updatedAt: ts,
      trashedAt: undefined,
    }
    const filename = await this._uniqueName(this.notesDir, note.title, note.id)
    await this._writeAt(this.notesDir, filename, note)
    return this.get(id)
  }

  _assertBaseRev(note, baseRev) {
    if (baseRev === undefined || baseRev === null) return
    if (typeof baseRev !== 'string' || baseRev !== noteRev(note)) {
      fail('conflict', '这条笔记刚刚被更新过，请先查看最新内容再保存。', { current: this._toPublic(note) })
    }
  }

  async update(input, patch = {}) {
    const changes = patch && typeof patch === 'object' ? patch : {}
    const { note, abs } = await this._findMutable(input)
    if (note.area === 'trash') fail('bad_state', '回收站里的笔记不能直接编辑，请先恢复')
    // Validate the base revision BEFORE touching the note or the disk.
    this._assertBaseRev(note, changes.baseRev)
    const next = {
      title: changes.title !== undefined ? cleanTitle(changes.title, note.title) : note.title,
      content: changes.content !== undefined ? cleanText(changes.content) : note.content,
      tags: changes.tags !== undefined ? normalizeTags(changes.tags) : note.tags,
    }
    note.title = next.title
    note.content = next.content
    note.tags = next.tags
    note.updatedAt = nowIso()
    const dir = path.dirname(abs)
    // The title is the human-readable part of the file name; keep it in sync
    // when a title changes (the id suffix keeps the file unique).
    if (changes.title !== undefined) {
      const base = `${slugify(note.title)}-${shortId(note.id)}.md`
      if (base !== note.filename) {
        const target = await this._uniqueName(dir, note.title, note.id)
        if (target !== note.filename) {
          await fs.rename(abs, path.join(dir, target))
          note.filename = target
        }
      }
    }
    await this._writeAt(dir, note.filename, note)
    return this.get(note.id)
  }

  async append(input, addition, options = {}) {
    const { note, abs } = await this._findMutable(input)
    if (note.area === 'trash') fail('bad_state', '回收站里的笔记不能追加内容，请先恢复')
    const baseRev = options && typeof options === 'object' ? options.baseRev : undefined
    this._assertBaseRev(note, baseRev)
    const extra = cleanText(addition)
    if (!extra.trim()) fail('bad_request', '追加内容不能为空')
    const base = note.content || ''
    const sep = base && !base.endsWith('\n') ? '\n' : ''
    note.content = base + sep + extra
    note.updatedAt = nowIso()
    await this._writeAt(path.dirname(abs), note.filename, note)
    return this.get(note.id)
  }

  async restore(input) {
    const { note, abs } = await this._findMutable(input)
    if (note.area === 'active') return this.get(note.id)
    const target = await this._uniqueName(this.notesDir, note.title, note.id)
    await fs.rename(abs, path.join(this.notesDir, target))
    note.area = 'active'
    note.filename = target
    note.trashedAt = undefined
    note.updatedAt = nowIso()
    await this._writeAt(this.notesDir, target, note)
    return this.get(note.id)
  }

  async delete(input, { permanent = false } = {}) {
    const { note, abs } = await this._findMutable(input)
    if (permanent) {
      // Permanent deletion is only allowed from the trash: an active note must
      // first be moved to the trash so an accidental permanent delete is harder.
      if (note.area !== 'trash') {
        fail('bad_state', '只能彻底删除回收站里的笔记', { id: note.id, status: 'active' })
      }
      await fs.unlink(abs)
      return { id: note.id, deleted: 'permanent' }
    }
    if (note.area === 'trash') return { id: note.id, deleted: 'trash', trashed: true }
    note.trashedAt = nowIso()
    note.updatedAt = note.trashedAt
    const target = await this._uniqueName(this.trashDir, note.title, note.id)
    await fs.rename(abs, path.join(this.trashDir, target))
    note.area = 'trash'
    note.filename = target
    await this._writeAt(this.trashDir, target, note)
    return { id: note.id, deleted: 'trash', trashed: true }
  }

  async tag(input, { add = [], remove = [] } = {}) {
    const { note, abs } = await this._findMutable(input)
    if (note.area === 'trash') fail('bad_state', '回收站里的笔记不能改标签，请先恢复')
    const addList = Array.isArray(add) ? add : add ? [add] : []
    const removeList = Array.isArray(remove) ? remove : remove ? [remove] : []
    const removed = new Set(removeList.map((t) => tagKey(cleanTag(t))).filter(Boolean))
    let tags = note.tags.filter((t) => !removed.has(tagKey(t)))
    for (const raw of addList) {
      const tag = cleanTag(raw)
      if (!tag) continue
      if (!tags.some((t) => tagKey(t) === tagKey(tag))) tags.push(tag)
    }
    note.tags = normalizeTags(tags)
    note.updatedAt = nowIso()
    await this._writeAt(path.dirname(abs), note.filename, note)
    return this.get(note.id)
  }

  async renameTag(oldName, newName) {
    const from = cleanTag(oldName)
    const to = cleanTag(newName)
    if (!from) fail('bad_request', '原标签名不能为空')
    if (!to) fail('bad_request', '新标签名不能为空')
    const all = await this._loadAll()
    let changed = 0
    for (const note of all) {
      if (note.area === 'trash') continue
      if (!note.tags.some((t) => tagKey(t) === tagKey(from))) continue
      const next = []
      for (const t of note.tags) {
        const v = tagKey(t) === tagKey(from) ? to : t
        if (!next.some((x) => tagKey(x) === tagKey(v))) next.push(v)
      }
      note.tags = normalizeTags(next)
      note.updatedAt = nowIso()
      const abs = path.join(this._areaDir(note.area), note.filename)
      await this._writeAt(path.dirname(abs), note.filename, note)
      changed += 1
    }
    return { changed, name: to }
  }

  async deleteTag(name) {
    const target = cleanTag(name)
    if (!target) fail('bad_request', '标签名不能为空')
    const all = await this._loadAll()
    let changed = 0
    for (const note of all) {
      if (note.area === 'trash') continue
      if (!note.tags.some((t) => tagKey(t) === tagKey(target))) continue
      note.tags = note.tags.filter((t) => tagKey(t) !== tagKey(target))
      note.updatedAt = nowIso()
      const abs = path.join(this._areaDir(note.area), note.filename)
      await this._writeAt(path.dirname(abs), note.filename, note)
      changed += 1
    }
    return { changed, name: target }
  }

  async saveImage({ dataUrl } = {}) {
    const m = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([\s\S]+)$/i.exec(String(dataUrl ?? ''))
    if (!m) fail('bad_request', '只支持 PNG、JPG、WebP、GIF 图片')
    const mime = m[1].toLowerCase().replace('image/jpg', 'image/jpeg')
    const ext = IMAGE_TYPES[mime]
    if (!ext) fail('bad_request', '不支持的图片类型')
    let buf
    try {
      buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64')
    } catch {
      fail('bad_request', '图片数据无法解码')
    }
    if (!buf || buf.length === 0) fail('bad_request', '图片内容为空')
    if (buf.length > MAX_IMAGE_BYTES) fail('too_large', `图片太大了（上限 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB）`)
    const now = new Date()
    const yyyy = String(now.getFullYear())
    const mm = String(now.getMonth() + 1).padStart(2, '0')
    const dir = path.join(this.assetsDir, yyyy, mm)
    await fs.mkdir(dir, { recursive: true })
    const name = `${crypto.randomUUID()}.${ext}`
    const abs = path.join(dir, name)
    await fs.writeFile(abs, buf)
    return { path: `assets/${yyyy}/${mm}/${name}`, absPath: abs, bytes: buf.length }
  }

  async resolveImage({ src } = {}) {
    const raw = String(src ?? '').trim()
    if (!raw) return null
    if (raw.startsWith('data:')) return { kind: 'data', src: raw }
    if (/^https?:\/\//i.test(raw)) return { kind: 'remote', src: raw }
    let rel = raw
    const fileUrl = /[?&]path=([^&#]+)/.exec(raw)
    if (/api\/file\?/.test(raw) && fileUrl) {
      try {
        rel = decodeURIComponent(fileUrl[1])
      } catch {
        return null
      }
    } else {
      try {
        rel = decodeURIComponent(raw)
      } catch {
        rel = raw
      }
    }
    rel = rel.replace(/\\/g, '/').replace(/^\.\//, '')
    if (rel.startsWith('notes/')) rel = rel.slice('notes/'.length)
    let abs = path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(this.notesDir, rel)
    const root = this.notesDir.endsWith(path.sep) ? this.notesDir : this.notesDir + path.sep
    if (!abs.startsWith(root)) return null
    if (!(await exists(abs))) return null
    const stat = await fs.stat(abs)
    if (!stat.isFile()) return null
    return { kind: 'file', absPath: abs }
  }

  // ---- Image annotation metadata sidecar ---------------------------------
  // Annotated pixels may be written to a new image asset; the editable Fabric
  // JSON is kept beside the notes (never inside the image), so metadata writes
  // never touch the original image file. Keys are content-addressed by the
  // normalized asset path, so renaming a note keeps annotations attached.

  _annotationFile(rel) {
    const key = crypto.createHash('sha1').update(rel).digest('hex')
    return path.join(this.annotationsDir, `${key}.json`)
  }

  async _readAnnotationMeta(rel) {
    let text
    try {
      text = await fs.readFile(this._annotationFile(rel), 'utf8')
    } catch {
      return null
    }
    try {
      const meta = JSON.parse(text)
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null
      return meta
    } catch {
      return null
    }
  }

  async _assertAnnotationAsset(input, field) {
    const rel = normalizeAssetPath(input)
    if (!rel || !IMAGE_EXT_RE.test(rel)) {
      fail('bad_request', `${field} 必须是 notes/assets 下的图片相对路径（PNG/JPG/WebP/GIF）`, { field })
    }
    const abs = path.resolve(this.notesDir, ...rel.split('/'))
    const root = this.assetsDir.endsWith(path.sep) ? this.assetsDir : this.assetsDir + path.sep
    if (!abs.startsWith(root)) {
      fail('bad_request', `${field} 越界：只能是 notes/assets 下的图片`, { field })
    }
    let stat = null
    try {
      stat = await fs.stat(abs)
    } catch {
      stat = null
    }
    if (!stat || !stat.isFile()) fail('bad_request', `图片文件不存在：${rel}`, { field, src: rel })
    return rel
  }

  async getAnnotation(input) {
    const src = typeof input === 'object' && input !== null ? input.src : input
    const rel = normalizeAssetPath(src)
    if (!rel || !IMAGE_EXT_RE.test(rel)) return null
    // Look up the sidecar first; even if the original image was overwritten in
    // place (src === original), its annotation record stays readable.
    const meta = await this._readAnnotationMeta(rel)
    if (!meta) return null
    const original = typeof meta.original === 'string' && meta.original ? meta.original : rel
    return { src: rel, original, annotation: meta.annotation ?? null }
  }

  async saveAnnotation({ src, original, annotation } = {}) {
    const relSrc = await this._assertAnnotationAsset(src, 'src')
    let relOriginal = null
    if (original !== undefined && original !== null && original !== '') {
      relOriginal = await this._assertAnnotationAsset(original, 'original')
    }
    if (!annotation || typeof annotation !== 'object' || Array.isArray(annotation)) {
      fail('bad_request', 'annotation 必须是 Fabric 标注 JSON 对象', { field: 'annotation' })
    }
    let serialized
    try {
      serialized = JSON.stringify(annotation)
    } catch {
      fail('bad_request', 'annotation 无法序列化为 JSON（可能包含循环引用或非法值）', { field: 'annotation' })
    }
    if (typeof serialized !== 'string') fail('bad_request', 'annotation 无法序列化为 JSON', { field: 'annotation' })
    if (Buffer.byteLength(serialized, 'utf8') > MAX_ANNOTATION_BYTES) {
      fail('too_large', `标注数据过大（上限 ${Math.round(MAX_ANNOTATION_BYTES / 1024 / 1024)} MB）`, { max: MAX_ANNOTATION_BYTES })
    }
    // An already recorded `original` is sticky: re-saving (including after the
    // original was overwritten) never loses where the untouched image came from.
    const existing = await this._readAnnotationMeta(relSrc)
    const previousOriginal =
      existing && typeof existing.original === 'string' && existing.original ? existing.original : ''
    const resolvedOriginal = previousOriginal || relOriginal || relSrc
    const record = {
      version: 1,
      src: relSrc,
      original: resolvedOriginal,
      annotation,
      updatedAt: nowIso(),
    }
    const file = this._annotationFile(relSrc)
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`
    await fs.writeFile(tmp, JSON.stringify(record), 'utf8')
    await fs.rename(tmp, file)
    return { src: relSrc, original: resolvedOriginal }
  }

  async deleteAnnotation(input) {
    const src = typeof input === 'object' && input !== null ? input.src : input
    const rel = normalizeAssetPath(src)
    if (!rel || !IMAGE_EXT_RE.test(rel)) {
      fail('bad_request', 'src 必须是 notes/assets 下的图片相对路径', { src: input ?? null })
    }
    try {
      await fs.unlink(this._annotationFile(rel))
      return { removed: true }
    } catch (error) {
      if (error && error.code === 'ENOENT') return { removed: false }
      throw error
    }
  }

}
