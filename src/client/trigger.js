// Chat-composer `@` reference source for notes, plus the tiny runtime bridge
// that lets a clicked note link open the right sidebar and jump to a note.
import { encodeNoteMention, rpc } from './api.js'
import { NoteIcon } from './icons.jsx'

export const runtime = {
  ctx: null,
  openNotes: null,
  openNote: null,
  listeners: new Set(),
  pendingNoteId: null,
  noteTitles: new Map(),
}

export function mentionForId(id) {
  const title = String(runtime.noteTitles.get(String(id)) || '笔记')
    .replace(/[\[\]\r\n]/g, ' ')
    .trim() || '笔记'
  return '[@' + title + '](dsh-note:' + String(id) + ')'
}

/** Ask the panel to open a note; falls back to opening the sidebar tab first. */
export function popNote(id) {
  if (!id) return
  const noteId = String(id)
  runtime.pendingNoteId = noteId
  for (const listener of runtime.listeners) {
    try {
      listener(noteId)
    } catch {
      // a stale listener must not block the others
    }
  }
  if (typeof runtime.openNotes === 'function') {
    try {
      runtime.openNotes()
    } catch {
      // the tab may already be open or registering; the pending id stays queued
    }
  }
}

export function createNotesSource() {
  return {
    trigger: '@',
    name: 'dsh-notes',
    order: -1,
    showGroupTitle: false,
    candidates(_session, context) {
      const query = String((context && context.query) || '').trim()
      const signal = context && context.signal
      if (signal && signal.aborted) return Promise.resolve([])
      const payload = { status: 'active' }
      if (query) payload.query = query
      return rpc('list', payload, signal)
        .then((result) => {
          if (signal && signal.aborted) return []
          const notes = result && Array.isArray(result.notes) ? result.notes.slice(0, 8) : []
          for (const note of notes) runtime.noteTitles.set(note.id, note.title)
          return notes.map((note) => ({
            name: note.id,
            label: note.title || '未命名笔记',
            description: note.tags && note.tags.length
              ? '#' + note.tags.join(' #')
              : (note.excerpt || '笔记'),
            icon: NoteIcon,
            section: '笔记',
            value: note.id,
          }))
        })
        .catch(() => [])
    },
    onPick(pick) {
      const candidate = pick && pick.candidate
      if (!candidate) return 'handled'
      const id = candidate.value || candidate.name
      if (!id) return 'handled'
      const label = candidate.label || '笔记'
      runtime.noteTitles.set(String(id), label)
      return {
        insert: {
          source: 'dsh-notes',
          ref: String(id),
          label,
          appearance: 'file',
          clipboardText: '[@' + label + '](dsh-note:' + id + ')',
        },
      }
    },
    openReference(_session, reference) {
      const id = reference && (reference.ref || reference.id)
      if (!id) return false
      popNote(String(id))
      return true
    },
    codec: {
      clipboardText(ref) {
        const id = typeof ref === 'string' ? ref : (ref && (ref.ref || ref.id))
        return id ? mentionForId(String(id)) : ''
      },
      async serialize(ref, signal) {
        const id = typeof ref === 'string' ? ref : (ref && (ref.ref || ref.id))
        if (!id) return '[@笔记](dsh-note:)'
        try {
          const note = await rpc('get', { id: String(id) }, signal)
          runtime.noteTitles.set(note.id, note.title)
          return encodeNoteMention(note)
        } catch {
          return mentionForId(String(id))
        }
      },
    },
  }
}
