// Tiny formatting helpers shared by the panel and its dialog components.
export const TAG_TONE_COUNT = 9

function hashString(text) {
  let hash = 0
  const value = String(text || '')
  for (let i = 0; i < value.length; i += 1) {
    hash = ((hash * 31) + value.charCodeAt(i)) >>> 0
  }
  return hash
}

/** Stable pastel tone for a tag name; CSS handles light/dark palettes via data-tone. */
export function tagTone(name) {
  return hashString(name) % TAG_TONE_COUNT
}

export function cleanTagName(value) {
  return String(value || '')
    .replace(/^#+/, '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 40)
}

export function formatFull(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  try {
    return date.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return date.toLocaleString()
  }
}

/** Compact Chinese relative time for list rows; falls back to a date for old notes. */
export function formatRelative(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const diff = now.getTime() - date.getTime()
  if (diff >= 0 && diff < 60 * 1000) return '刚刚'
  if (diff >= 0 && diff < 60 * 60 * 1000) return `${Math.max(1, Math.floor(diff / 60000))} 分钟前`
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (date.getTime() >= startOfToday) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000
  if (date.getTime() >= startOfYesterday) {
    return '昨天 ' + date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
  }
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' })
}

export function wordCount(markdown) {
  const text = String(markdown || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~\-|]/g, ' ')
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length
  const words = (text.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length
  return cjk + words
}

export function sortNotes(notes, sort) {
  const list = Array.isArray(notes) ? notes.slice() : []
  if (sort === 'created') {
    return list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
  }
  if (sort === 'title') {
    return list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN'))
  }
  return list.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
}

/** Build the `dsh-note:<id>` link the chat handler and skill recognise. */
export function noteLink(note) {
  return `dsh-note:${note && note.id ? note.id : ''}`
}
