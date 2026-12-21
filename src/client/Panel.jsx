// Right-sidebar notes panel: list / editor shell, autosave + conflict UX,
// tags, trash flow, image annotation orchestration and presence reporting.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  deleteAnnotationMeta,
  encodeNoteMention,
  getAnnotation,
  imageUrlFor,
  rpc,
  saveAnnotationMeta,
  uploadImageDataUrl,
} from './api.js'
import { NoteEditor } from './editor.jsx'
import { ImageAnnotator } from './annotator.jsx'
import { ConfirmDialog, NoteMenu, TagManager, TagPicker, Toast } from './components.jsx'
import { Icon, NoteIcon } from './icons.jsx'
import { runtime } from './trigger.js'
import {
  cleanTagName,
  formatFull,
  formatRelative,
  sortNotes,
  tagTone,
  wordCount,
} from './utils.js'

const AUTOSAVE_MS = 700
const POLL_MS = 4000
const SORTS = [
  { id: 'updated', label: '最近更新' },
  { id: 'created', label: '最近创建' },
  { id: 'title', label: '按标题' },
]

function readTheme() {
  try {
    const root = document.documentElement
    const body = document.body
    // DSH toggles `data-ds-dark-theme` on <body> (and marks the source on <html>).
    // When DSH owns the theme, trust it instead of the OS preference.
    if (root.hasAttribute('data-ds-theme-source') || root.hasAttribute('data-ds-dark-theme')
      || (body && body.hasAttribute('data-ds-dark-theme'))) {
      return root.hasAttribute('data-ds-dark-theme') || (body && body.hasAttribute('data-ds-dark-theme'))
        ? 'dark'
        : 'light'
    }
    const explicit = root.getAttribute('data-theme') || root.getAttribute('data-color-scheme')
      || (body && body.getAttribute('data-theme')) || ''
    if (/dark/i.test(explicit)) return 'dark'
    if (/light/i.test(explicit)) return 'light'
    if (root.classList.contains('dark') || root.classList.contains('theme-dark')
      || (body && (body.classList.contains('dark') || body.classList.contains('theme-dark')))) return 'dark'
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    }
  } catch {
    // fall through
  }
  return 'light'
}

function normalizeImageDest(raw) {
  let value = String(raw || '').trim().replace(/^<|>$/g, '')
  try {
    value = decodeURIComponent(value)
  } catch {
    // keep encoded form
  }
  if (/^api\/file\?/i.test(value) || /^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value, 'http://local.invalid/')
      const path = url.searchParams.get('path')
      if (path) value = path
    } catch {
      // keep original
    }
  }
  value = value.replace(/\\/g, '/')
  const marked = value.lastIndexOf('/notes/assets/')
  if (marked >= 0) value = value.slice(marked + '/notes/'.length)
  if (value.startsWith('notes/')) value = value.slice('notes/'.length)
  const assetsAt = value.indexOf('assets/')
  if (assetsAt > 0) value = value.slice(assetsAt)
  return value
}

/** Replace every Markdown image destination matching oldSrc (preserves alt/title). */
function replaceImageDestination(markdown, oldSrc, newSrc) {
  const oldNorm = normalizeImageDest(oldSrc)
  let changed = false
  const next = String(markdown || '').replace(/(!\[[^\]]*\]\()([^)\n]+)(\))/g, (full, before, inner, after) => {
    const match = inner.match(/^\s*(<[^>]*>|[^\s]+)([\s\S]*)$/)
    if (!match) return full
    if (normalizeImageDest(match[1]) !== oldNorm) return full
    changed = true
    return before + newSrc + (match[2] || '') + after
  })
  return changed ? next : markdown
}

async function copyText(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall back to execCommand
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

function emptyDraft() {
  return { note: null, title: '', content: '', tags: [], dirty: false, rev: '', conflict: false }
}

export function NotesPanel({ sessionId, visible = true }) {
  const [theme, setTheme] = useState(readTheme)
  const [view, setView] = useState('list') // 'list' | 'editor'
  const [status, setStatus] = useState('active') // 'active' | 'trashed'
  const [notes, setNotes] = useState([])
  const [tags, setTags] = useState([])
  const [notesDir, setNotesDir] = useState('')
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [queryInput, setQueryInput] = useState('')
  const [query, setQuery] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [sort, setSort] = useState('updated')
  const [sortOpen, setSortOpen] = useState(false)
  const [sortPos, setSortPos] = useState({ left: 0, top: 0 })
  const [menu, setMenu] = useState(null)
  const [editorMenu, setEditorMenu] = useState(null)
  const [toast, setToast] = useState(null)

  // Editor state. `latest` mirrors the fields that async saves need so timers
  // and event handlers never read stale React closures.
  const [note, setNote] = useState(null)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [tagsDraft, setTagsDraft] = useState([])
  const [dirty, setDirty] = useState(false)
  const [saveState, setSaveState] = useState('saved') // saved | dirty | saving | error | conflict
  const [saveError, setSaveError] = useState('')
  const [savedAt, setSavedAt] = useState(null)
  const [conflict, setConflict] = useState(null) // { current: fullNote }
  const [editorSeed, setEditorSeed] = useState('')
  const [editorEpoch, setEditorEpoch] = useState(0)
  const [annotate, setAnnotate] = useState(null)
  const [tagPickerOpen, setTagPickerOpen] = useState(false)
  const [tagManagerOpen, setTagManagerOpen] = useState(false)
  const [confirm, setConfirm] = useState(null)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [annSaving, setAnnSaving] = useState(false)
  const [tabCounts, setTabCounts] = useState({ active: 0, trashed: 0 })
  const [isNewDraft, setIsNewDraft] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [recentOpen, setRecentOpen] = useState(false)
  const [recentNotes, setRecentNotes] = useState([])
  const [recentLoading, setRecentLoading] = useState(false)
  const [recentError, setRecentError] = useState('')

  const latest = useRef(emptyDraft())
  const savingRef = useRef(false)
  const savePromiseRef = useRef(null)
  const saveTimerRef = useRef(null)
  const editorRef = useRef(null)
  const titleInputRef = useRef(null)
  const listScrollRef = useRef(null)
  const listSeqRef = useRef(0)
  const recentWrapRef = useRef(null)
  const recentHoverRef = useRef(null)
  const recentCloseRef = useRef(null)
  const recentByHoverRef = useRef(false)
  const recentOpenRef = useRef(false)
  const recentSeqRef = useRef(0)
  const notesDirRef = useRef('')
  const listParamsRef = useRef({ status: 'active', query: '', tagFilter: '' })
  const openNoteRef = useRef(null)
  const conflictRef = useRef(null)
  const refreshingRef = useRef(false)
  const autoReloadingRef = useRef(false)
  const toastSeqRef = useRef(0)
  const visibleRef = useRef(visible)
  visibleRef.current = visible

  notesDirRef.current = notesDir
  listParamsRef.current = { status, query, tagFilter }
  conflictRef.current = conflict

  const displayNotes = useMemo(() => sortNotes(notes, sort), [notes, sort])
  const activeTagFilter = tagFilter && tags.some((tag) => tag.name === tagFilter) ? tagFilter : ''
  const isTrash = note?.status === 'trashed'
  const readOnly = view === 'editor' && isTrash

  // ---- theme -------------------------------------------------------------
  useEffect(() => {
    const update = () => setTheme(readTheme())
    update()
    const observer = new MutationObserver(update)
    try {
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-ds-theme-source', 'data-ds-dark-theme', 'style'],
      })
      if (document.body) {
        observer.observe(document.body, {
          attributes: true,
          attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-ds-dark-theme', 'style'],
        })
      }
    } catch {
      // observation is best-effort
    }
    let media
    try {
      media = window.matchMedia('(prefers-color-scheme: dark)')
      media.addEventListener?.('change', update)
    } catch {
      // ignore
    }
    return () => {
      observer.disconnect()
      try {
        media?.removeEventListener?.('change', update)
      } catch {
        // ignore
      }
    }
  }, [])

  // ---- list loading ------------------------------------------------------
  async function loadList({ silent = false } = {}) {
    const seq = ++listSeqRef.current
    if (!silent) {
      setLoading(true)
      setListError('')
    }
    try {
      const result = await rpc('list', { status, query, tag: tagFilter })
      if (seq !== listSeqRef.current) return
      setNotes(Array.isArray(result?.notes) ? result.notes : [])
      setTags(Array.isArray(result?.tags) ? result.tags : [])
      if (result?.notesDir) {
        notesDirRef.current = result.notesDir
        setNotesDir(result.notesDir)
      }
      setListError('')
    } catch (error) {
      if (seq !== listSeqRef.current) return
      if (!silent) {
        setListError(error?.message || '加载笔记列表失败')
        setNotes([])
        setTags([])
      }
    } finally {
      if (seq === listSeqRef.current && !silent) setLoading(false)
    }
  }

  async function refreshList() {
    const params = listParamsRef.current
    const seq = ++listSeqRef.current
    try {
      const result = await rpc('list', { status: params.status, query: params.query, tag: params.tagFilter })
      if (seq !== listSeqRef.current) return
      setNotes(Array.isArray(result?.notes) ? result.notes : [])
      setTags(Array.isArray(result?.tags) ? result.tags : [])
      if (result?.notesDir) {
        notesDirRef.current = result.notesDir
        setNotesDir(result.notesDir)
      }
      setListError('')
    } catch {
      // Keep whatever is already on screen; the explicit refresh button reports errors.
    }
  }

  useEffect(() => {
    loadList()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, query, tagFilter])

  useEffect(() => {
    const timer = setTimeout(() => setQuery(queryInput.trim()), 260)
    return () => clearTimeout(timer)
  }, [queryInput])

  useEffect(() => {
    if (!tagFilter || loading) return
    if (!tags.some((tag) => tag.name === tagFilter)) setTagFilter('')
  }, [tags, tagFilter, loading])

  useEffect(() => {
    listScrollRef.current?.scrollTo?.({ top: 0 })
  }, [status, query, tagFilter])

  // ---- toast -------------------------------------------------------------
  function showToast(message, options = {}) {
    const seq = ++toastSeqRef.current
    setToast({ id: seq, message, ...options })
  }

  useEffect(() => {
    if (!toast) return undefined
    const timer = setTimeout(() => setToast(null), toast.duration || 6000)
    return () => clearTimeout(timer)
  }, [toast])

  // ---- draft helpers -----------------------------------------------------
  function resetLatest() {
    latest.current = emptyDraft()
    conflictRef.current = null
  }

  function applyNote(fresh, { focusTitle = false, isNew = false } = {}) {
    const next = {
      note: fresh,
      title: fresh.title || '',
      content: fresh.content || '',
      tags: Array.isArray(fresh.tags) ? [...fresh.tags] : [],
      dirty: false,
      rev: fresh.rev || '',
      conflict: false,
    }
    latest.current = next
    conflictRef.current = null
    setNote(fresh)
    setTitle(next.title)
    setContent(next.content)
    setTagsDraft(next.tags)
    setDirty(false)
    setSaveState('saved')
    setSaveError('')
    setSavedAt(fresh.updatedAt || null)
    setConflict(null)
    setTagPickerOpen(false)
    setAnnotate(null)
    setEditorSeed(next.content)
    setEditorEpoch((value) => value + 1)
    setIsNewDraft(Boolean(isNew))
    setView('editor')
    if (focusTitle) {
      setTimeout(() => {
        try {
          titleInputRef.current?.focus()
          titleInputRef.current?.select()
        } catch {
          // ignore
        }
      }, 80)
    }
  }

  function markDirty(patch = {}) {
    if (Object.keys(patch).length) Object.assign(latest.current, patch)
    latest.current.dirty = true
    setDirty(true)
    setSaveError('')
    if (latest.current.conflict) setSaveState('conflict')
    else setSaveState('dirty')
  }

  function changeTitle(value) {
    latest.current.title = value
    setTitle(value)
    markDirty()
  }

  function changeContent(value) {
    latest.current.content = value
    setContent(value)
    if (latest.current.note && latest.current.note.status === 'active') markDirty()
  }

  function changeTags(next) {
    latest.current.tags = next
    setTagsDraft(next)
    markDirty()
  }

  // ---- saving ------------------------------------------------------------
  async function runSave(override) {
    const current = latest.current
    if (!current.note || current.note.status !== 'active') return { ok: true }
    const noteId = current.note.id
    const snapshot = {
      title: override.title !== undefined ? override.title : current.title,
      content: override.content !== undefined ? override.content : current.content,
      tags: override.tags !== undefined ? override.tags : current.tags,
    }
    const baseRev = override.baseRev !== undefined ? override.baseRev : current.rev
    setSaveState('saving')
    setSaveError('')
    try {
      const updated = await rpc('update', {
        id: noteId,
        title: snapshot.title,
        content: snapshot.content,
        tags: snapshot.tags,
        baseRev,
      })
      if (latest.current.note && latest.current.note.id === noteId) {
        latest.current.rev = updated.rev || latest.current.rev
        latest.current.note = { ...latest.current.note, ...updated }
        latest.current.conflict = false
        conflictRef.current = null
        setConflict(null)
        setNote((previous) => (previous && previous.id === noteId ? { ...previous, ...updated } : previous))
        setSavedAt(new Date().toISOString())
        if (snapshot.title.trim() || snapshot.content.trim()) {
          // The first edit turns a freshly-created draft into a real note.
          setIsNewDraft(false)
        }
        const sameContent = latest.current.title === snapshot.title
          && latest.current.content === snapshot.content
          && JSON.stringify(latest.current.tags) === JSON.stringify(snapshot.tags)
        const stillDirty = !sameContent
        latest.current.dirty = stillDirty
        setDirty(stillDirty)
        setSaveState(stillDirty ? 'dirty' : 'saved')
        refreshList()
      }
      return { ok: true, note: updated }
    } catch (error) {
      if (error?.code === 'conflict') {
        const currentNote = error.details?.current || null
        latest.current.conflict = true
        latest.current.dirty = true
        conflictRef.current = { current: currentNote }
        setConflict({ current: currentNote })
        setDirty(true)
        setSaveState('conflict')
        setSaveError('')
        return { ok: false, conflict: true, current: currentNote }
      }
      setSaveState('error')
      setSaveError(error?.message || '保存失败，请稍后重试')
      return { ok: false, error: error || new Error('保存失败') }
    }
  }

  function saveNow(override = {}) {
    if (savingRef.current) return Promise.resolve({ ok: false, busy: true })
    if (latest.current.conflict && override.baseRev === undefined) {
      return Promise.resolve({ ok: false, conflict: true, current: conflictRef.current?.current || null })
    }
    savingRef.current = true
    setSaveState('saving')
    const promise = runSave(override).finally(() => {
      savingRef.current = false
      savePromiseRef.current = null
    })
    savePromiseRef.current = promise
    return promise
  }

  async function flushNow(override = {}) {
    clearTimeout(saveTimerRef.current)
    saveTimerRef.current = null
    if (savePromiseRef.current) {
      try {
        await savePromiseRef.current
      } catch {
        // saveNow reports failures through state
      }
    }
    if (latest.current.conflict && override.baseRev === undefined) {
      return { ok: false, conflict: true, current: conflictRef.current?.current || null }
    }
    const hasOverride = ['title', 'content', 'tags', 'baseRev'].some((key) => override[key] !== undefined)
    if (!latest.current.dirty && !hasOverride) return { ok: true }
    return saveNow(override)
  }

  // Debounced autosave. Stops while a conflict or a failed save needs the
  // user's decision; editing again clears the error and re-arms it.
  useEffect(() => {
    if (view !== 'editor' || !note || note.status !== 'active') return undefined
    if (!dirty || conflict || saveState === 'saving' || saveState === 'error' || savingRef.current) return undefined
    const timer = setTimeout(() => {
      saveNow()
    }, AUTOSAVE_MS)
    saveTimerRef.current = timer
    return () => {
      clearTimeout(timer)
      if (saveTimerRef.current === timer) saveTimerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, note, title, content, tagsDraft, dirty, conflict, saveState])

  // Best-effort save on tab hide / unload. sendBeacon survives teardown and
  // uses the same authenticated /api/dsh-notes channel.
  useEffect(() => {
    if (view !== 'editor' || !note || note.status !== 'active') return undefined
    const beacon = () => {
      if (!latest.current.dirty || latest.current.conflict || savingRef.current) return
      try {
        const base = (typeof document !== 'undefined' && document.baseURI) || location.href
        const url = new URL('api/dsh-notes', base).href
        const body = JSON.stringify({
          endpoint: 'update',
          payload: {
            id: latest.current.note.id,
            title: latest.current.title,
            content: latest.current.content,
            tags: latest.current.tags,
            baseRev: latest.current.rev,
          },
        })
        if (navigator.sendBeacon) navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))
      } catch {
        // best effort only
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (latest.current.dirty && !latest.current.conflict) flushNow()
        else beacon()
      }
    }
    window.addEventListener('pagehide', beacon)
    window.addEventListener('beforeunload', beacon)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', beacon)
      window.removeEventListener('beforeunload', beacon)
      document.removeEventListener('visibilitychange', onVisibility)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, note?.id, note?.status])

  // ---- navigation --------------------------------------------------------
  function closeEditor() {
    resetLatest()
    setIsNewDraft(false)
    clearTimeout(saveTimerRef.current)
    saveTimerRef.current = null
    setNote(null)
    setTitle('')
    setContent('')
    setTagsDraft([])
    setDirty(false)
    setSaveState('saved')
    setSaveError('')
    setSavedAt(null)
    setConflict(null)
    setAnnotate(null)
    setTagPickerOpen(false)
    setEditorSeed('')
    setEditorEpoch((value) => value + 1)
    setView('list')
    refreshList()
  }

  async function flushForNavigation() {
    if (!note || note.status !== 'active') return { ok: true }
    if (conflict) {
      showToast('请先处理保存冲突，再切换笔记', { tone: 'error' })
      return { ok: false, conflict: true }
    }
    if (!dirty && !savingRef.current) return { ok: true }
    const result = await flushNow()
    if (!result.ok) {
      if (result.conflict) showToast('保存冲突：请先处理冲突，再切换笔记', { tone: 'error' })
      else showToast(result.error?.message || '保存失败，请稍后重试', { tone: 'error' })
      return result
    }
    return { ok: true }
  }

  async function openNote(id) {
    if (!id || creating) return
    if (runtime.pendingNoteId === id) runtime.pendingNoteId = null
    if (view === 'editor' && note && note.id === id) return
    const current = latest.current
    if (current.note && current.note.status === 'active' && (current.dirty || savingRef.current)) {
      const result = await flushForNavigation()
      if (!result.ok) return
    }
    try {
      const fresh = await rpc('get', { id })
      runtime.noteTitles.set(fresh.id, fresh.title)
      applyNote(fresh)
    } catch (error) {
      showToast(error?.message || '打开笔记失败', { tone: 'error' })
    }
  }

  // ---- recent notes dropdown --------------------------------------------
  async function loadRecentNotes() {
    const seq = ++recentSeqRef.current
    setRecentLoading(true)
    setRecentError('')
    try {
      const result = await rpc('list', { status: 'active' })
      if (seq !== recentSeqRef.current) return
      const list = Array.isArray(result?.notes) ? result.notes : []
      setRecentNotes(list.slice(0, 10))
    } catch (error) {
      if (seq !== recentSeqRef.current) return
      setRecentNotes([])
      setRecentError(error?.message || '加载最近笔记失败')
    } finally {
      if (seq === recentSeqRef.current) setRecentLoading(false)
    }
  }

  function clearRecentHover() {
    if (recentHoverRef.current) {
      clearTimeout(recentHoverRef.current)
      recentHoverRef.current = null
    }
  }

  function closeRecent() {
    clearRecentHover()
    if (recentCloseRef.current) {
      clearTimeout(recentCloseRef.current)
      recentCloseRef.current = null
    }
    recentByHoverRef.current = false
    recentOpenRef.current = false
    recentSeqRef.current += 1
    setRecentOpen(false)
    setRecentLoading(false)
  }

  function openRecent({ byHover = false } = {}) {
    if (creating) return
    clearRecentHover()
    if (recentCloseRef.current) {
      clearTimeout(recentCloseRef.current)
      recentCloseRef.current = null
    }
    recentByHoverRef.current = byHover
    recentOpenRef.current = true
    setRecentOpen(true)
    loadRecentNotes()
  }

  function toggleRecent() {
    if (creating) return
    if (recentOpenRef.current) closeRecent()
    else openRecent()
  }

  function handleRecentEnter() {
    if (creating || recentOpenRef.current) return
    clearRecentHover()
    recentHoverRef.current = setTimeout(() => {
      recentHoverRef.current = null
      if (!recentOpenRef.current) openRecent({ byHover: true })
    }, 1000)
  }

  function handleRecentLeave() {
    clearRecentHover()
    if (!recentByHoverRef.current) return
    if (recentCloseRef.current) clearTimeout(recentCloseRef.current)
    recentCloseRef.current = setTimeout(() => {
      recentCloseRef.current = null
      if (recentByHoverRef.current) closeRecent()
    }, 160)
  }

  async function handleBack() {
    if (view !== 'editor' || creating) return
    const result = await flushForNavigation()
    if (!result.ok) {
      if (result.error?.code === 'not_found') {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
        showToast('原笔记已不存在，已返回笔记列表', { tone: 'error' })
        closeEditor()
      }
      return
    }
    closeEditor()
  }

  async function createNote() {
    if (creating) return
    if (view === 'editor' && note) {
      const result = await flushForNavigation()
      if (!result.ok) return
    }
    setCreating(true)
    try {
      const fresh = await rpc('create', {})
      setStatus('active')
      setQueryInput('')
      setQuery('')
      setTagFilter('')
      applyNote(fresh, { focusTitle: true, isNew: true })
      refreshList()
    } catch (error) {
      showToast(error?.message || '新建笔记失败', { tone: 'error' })
    } finally {
      setCreating(false)
    }
  }

  // Links / @ mentions and the toolbar's "open notes" both funnel here.
  useEffect(() => {
    const listener = (id) => {
      openNoteRef.current?.(id)
    }
    runtime.listeners.add(listener)
    return () => {
      runtime.listeners.delete(listener)
    }
  }, [])

  useEffect(() => {
    openNoteRef.current = openNote
    if (runtime.pendingNoteId && view === 'list') {
      const id = runtime.pendingNoteId
      runtime.pendingNoteId = null
      openNoteRef.current?.(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, note?.id])

  useEffect(() => {
    openNoteRef.current = openNote
  })

  // Close the recent-notes dropdown whenever the editor is left; the header
  // (and the dropdown) only exists in the editor view.
  useEffect(() => {
    if (view === 'editor') return undefined
    clearRecentHover()
    if (recentCloseRef.current) {
      clearTimeout(recentCloseRef.current)
      recentCloseRef.current = null
    }
    recentByHoverRef.current = false
    recentOpenRef.current = false
    recentSeqRef.current += 1
    setRecentOpen(false)
    setRecentLoading(false)
    return undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  useEffect(() => {
    if (!recentOpen) return undefined
    const onPointerDown = (event) => {
      const wrap = recentWrapRef.current
      if (wrap && event.target instanceof Node && wrap.contains(event.target)) return
      closeRecent()
    }
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeRecent()
    }
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recentOpen])

  useEffect(() => () => {
    if (recentHoverRef.current) clearTimeout(recentHoverRef.current)
    if (recentCloseRef.current) clearTimeout(recentCloseRef.current)
  }, [])

  // ---- presence ----------------------------------------------------------
  useEffect(() => {
    if (!sessionId) return undefined
    const open = view === 'editor' && Boolean(note)
    const payload = {
      sessionId,
      open,
      noteId: note?.id || null,
      status: note?.status === 'trashed' ? 'trashed' : 'active',
      view: view === 'editor' ? 'editor' : 'list',
      mode: open && note?.status !== 'trashed' ? 'edit' : 'preview',
      isNew: Boolean(isNewDraft),
      dirty: Boolean(open && note?.status === 'active' && dirty),
      visible: Boolean(visible),
      title: latest.current.title || title || '',
    }
    let cancelled = false
    const send = () => {
      if (cancelled) return
      rpc('presence', payload).catch(() => {})
    }
    send()
    if (!open) return () => { cancelled = true }
    const timer = setInterval(send, 8000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, view, note?.id, note?.status, isNewDraft, dirty, visible, title])

  useEffect(() => {
    if (!sessionId) return undefined
    return () => {
      rpc('presence', { sessionId, clear: true }).catch(() => {})
    }
  }, [sessionId])

  // Refresh the list and note metadata while the panel is visible (AI writes
  // show up without the user pressing refresh; the editor's own draft is never
  // overwritten by polling).
  useEffect(() => {
    if (!visible) return undefined
    const onFocus = () => {
      if (document.visibilityState === 'hidden') return
      refreshList()
      if (view === 'list') loadList({ silent: true })
      autoReloadNote()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onFocus()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, view])

  useEffect(() => {
    if (!visible) return undefined
    const timer = setInterval(() => {
      if (view === 'list' || !note || note.status !== 'active' || (!dirty && !conflict && !savingRef.current)) {
        refreshList()
      }
      autoReloadNote()
    }, POLL_MS)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, view, note?.id, note?.status, dirty, conflict])

  // ---- note actions ------------------------------------------------------
  async function copyLink(target) {
    const link = encodeNoteMention(target)
    const ok = await copyText(link)
    if (ok) showToast('已复制笔记链接')
    else showToast('复制失败，请手动复制：' + link, { tone: 'error' })
  }

  async function moveToTrash(target) {
    try {
      await rpc('delete', { id: target.id })
      if (note && note.id === target.id) closeEditor()
      else refreshList()
      const undo = target
      showToast('已移入回收站', {
        actionLabel: '撤销',
        onAction: async () => {
          try {
            await rpc('restore', { id: undo.id })
            await refreshList()
            showToast('已恢复到笔记列表')
          } catch (error) {
            showToast(error?.message || '撤销失败', { tone: 'error' })
          }
        },
      })
    } catch (error) {
      showToast(error?.message || '删除失败', { tone: 'error' })
    }
  }

  async function restoreNote(target) {
    try {
      const restored = await rpc('restore', { id: target.id })
      if (note && note.id === target.id) {
        const fresh = await rpc('get', { id: target.id })
        setStatus('active')
        setTagFilter('')
        applyNote({ ...fresh, status: 'active' })
        showToast('已恢复到笔记列表')
      } else {
        await refreshList()
        showToast('已恢复到笔记列表')
      }
    } catch (error) {
      showToast(error?.message || '恢复失败', { tone: 'error' })
    }
  }

  function askDeleteForever(target) {
    setConfirm({
      type: 'deleteForever',
      note: target,
      title: '彻底删除这篇笔记？',
      message: `「${target.title || '未命名笔记'}」将被永久删除，正文、标签和关联的图片标注都无法恢复。`,
    })
  }

  async function handleConfirm() {
    if (!confirm || confirmBusy) return
    const target = confirm.note
    setConfirmBusy(true)
    try {
      if (confirm.type === 'reload') {
        setConfirm(null)
        setConfirmBusy(false)
        reloadNote()
        return
      }
      if (confirm.type === 'deleteForever') {
        await rpc('delete', { id: target.id, permanent: true })
        if (note && note.id === target.id) closeEditor()
        else refreshList()
        showToast('已彻底删除')
      }
    } catch (error) {
      showToast(error?.message || '删除失败', { tone: 'error' })
    } finally {
      setConfirmBusy(false)
      setConfirm(null)
    }
  }

  function openNoteMenu(target, event) {
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    setMenu({
      note: target,
      x: Math.min(rect.right - 214, window.innerWidth - 222),
      y: Math.min(rect.bottom + 6, window.innerHeight - 190),
    })
  }

  // ---- tags --------------------------------------------------------------
  function addTagToDraft(name) {
    const clean = cleanTagName(name)
    if (!clean || tagsDraft.includes(clean)) return
    if (!tags.some((tag) => tag.name === clean)) {
      setTags((existing) => [...existing, { name: clean, count: 0 }])
    }
    changeTags([...tagsDraft, clean])
  }

  function removeTagFromDraft(name) {
    if (!tagsDraft.includes(name)) return
    changeTags(tagsDraft.filter((tag) => tag !== name))
  }

  function toggleDraftTag(name) {
    if (tagsDraft.includes(name)) removeTagFromDraft(name)
    else addTagToDraft(name)
  }

  async function handleRenameTag(oldName, newName) {
    if (note && note.status === 'active' && (dirty || savingRef.current)) {
      const result = await flushNow()
      if (!result.ok) throw new Error('当前笔记有未保存的改动，请先保存或解决冲突')
    }
    await rpc('renameTag', { oldName, newName })
    if (tagFilter === oldName) setTagFilter(newName)
    const next = tags.map((tag) => (tag.name === oldName ? { ...tag, name: newName } : tag))
    setTags(next)
    if (note && tagsDraft.includes(oldName)) {
      const renamedTags = tagsDraft.map((name) => (name === oldName ? newName : name))
      changeTags(renamedTags)
      try {
        const fresh = await rpc('get', { id: note.id })
        syncCurrentNote(fresh)
      } catch {
        // the next list refresh will reconcile the tag chip
      }
    } else if (note && note.id) {
      try {
        const fresh = await rpc('get', { id: note.id })
        syncCurrentNote(fresh)
      } catch {
        // ignore
      }
    }
    await refreshList()
    showToast('已重命名标签')
  }

  async function handleDeleteTag(name) {
    if (note && note.status === 'active' && (dirty || savingRef.current)) {
      const result = await flushNow()
      if (!result.ok) throw new Error('当前笔记有未保存的改动，请先保存或解决冲突')
    }
    await rpc('deleteTag', { name })
    if (tagFilter === name) setTagFilter('')
    setTags((existing) => existing.filter((tag) => tag.name !== name))
    if (note && tagsDraft.includes(name)) changeTags(tagsDraft.filter((tag) => tag !== name))
    if (note && note.id) {
      try {
        const fresh = await rpc('get', { id: note.id })
        syncCurrentNote(fresh)
      } catch {
        // ignore
      }
    }
    await refreshList()
    showToast('已删除标签')
  }

  function syncCurrentNote(fresh) {
    latest.current.note = fresh
    latest.current.title = fresh.title || ''
    latest.current.content = fresh.content || ''
    latest.current.tags = Array.isArray(fresh.tags) ? [...fresh.tags] : []
    latest.current.rev = fresh.rev || latest.current.rev
    latest.current.conflict = false
    conflictRef.current = null
    setNote(fresh)
    setTitle(fresh.title || '')
    setContent(fresh.content || '')
    setTagsDraft(Array.isArray(fresh.tags) ? [...fresh.tags] : [])
    setConflict(null)
    setSavedAt(fresh.updatedAt || savedAt)
  }

  // ---- refresh / load latest ---------------------------------------------
  // Auto-refresh: on the same 4s cadence as the list, fetch the open note and
  // apply it when its content revision moved. Only a clean draft is touched;
  // an unsaved draft is never overwritten (the refresh button asks first).
  async function autoReloadNote() {
    if (view !== 'editor') return
    if (autoReloadingRef.current || refreshingRef.current || savingRef.current) return
    const target = latest.current.note
    if (!target || target.status !== 'active') return
    if (latest.current.dirty || latest.current.conflict || conflictRef.current) return
    autoReloadingRef.current = true
    try {
      const fresh = await rpc('get', { id: target.id })
      const current = latest.current
      if (!current.note || current.note.id !== target.id) return
      if (current.note.status !== 'active') return
      if (current.dirty || current.conflict || savingRef.current || refreshingRef.current) return
      if (fresh.rev === current.rev) return
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
      runtime.noteTitles.set(fresh.id, fresh.title)
      applyNote(fresh)
      refreshList()
      showToast('检测到 AI 修改，已自动载入最新内容')
    } catch (error) {
      if (error?.code === 'not_found') {
        const current = latest.current
        if (current.note?.id === target.id && !current.dirty && !savingRef.current) {
          showToast('这篇笔记已被删除或移入回收站', { tone: 'error' })
          closeEditor()
        }
      }
      // Background polling stays quiet on transient errors.
    } finally {
      autoReloadingRef.current = false
    }
  }

  // AI edits the note files directly. Refresh re-reads the current note from
  // disk and remounts the editor (also picking up a changed title or trash
  // state) without leaving the editor and losing the list/scroll context.
  async function reloadNote() {
    const target = latest.current.note
    if (!target || refreshingRef.current) return
    refreshingRef.current = true
    setRefreshing(true)
    try {
      const fresh = await rpc('get', { id: target.id })
      if (!latest.current.note || latest.current.note.id !== target.id) return
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
      runtime.noteTitles.set(fresh.id, fresh.title)
      applyNote(fresh)
      refreshList()
      showToast('已载入最新内容')
    } catch (error) {
      if (error?.code === 'not_found') {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
        showToast('这篇笔记已不存在，可能已被删除或移入回收站', { tone: 'error' })
        closeEditor()
      } else {
        showToast(error?.message || '刷新失败，请稍后重试', { tone: 'error' })
      }
    } finally {
      refreshingRef.current = false
      setRefreshing(false)
    }
  }

  function requestReload() {
    if (refreshingRef.current || creating) return
    const current = latest.current
    if (!current.note) return
    if (savingRef.current) {
      showToast('正在保存当前修改，请稍候再刷新')
      return
    }
    if (current.dirty || current.conflict || conflictRef.current) {
      setConfirm({
        type: 'reload',
        note: current.note,
        title: '刷新笔记内容？',
        message: '当前有未保存的修改。刷新会丢弃这些修改，并载入磁盘上的最新内容。',
        confirmLabel: '丢弃修改并刷新',
        danger: true,
      })
      return
    }
    reloadNote()
  }

  // ---- conflict actions --------------------------------------------------
  async function reloadFromConflict() {
    const target = conflictRef.current?.current
    if (!target) return
    try {
      const fresh = await rpc('get', { id: target.id })
      applyNote(fresh)
      showToast('已载入最新内容')
    } catch (error) {
      showToast(error?.message || '载入失败', { tone: 'error' })
    }
  }

  async function overwriteConflict() {
    const current = conflictRef.current?.current
    if (!current) return
    const result = await saveNow({ baseRev: current.rev })
    if (result.ok) {
      showToast('已用右侧内容覆盖保存')
      refreshList()
    } else if (result.conflict) {
      showToast('保存期间又有新改动，请重新选择', { tone: 'error' })
    } else {
      showToast(result.error?.message || '保存失败', { tone: 'error' })
    }
  }

  async function saveAsNew() {
    try {
      const fresh = await rpc('create', {
        title: (latest.current.title || '未命名笔记') + '（副本）',
        content: latest.current.content,
        tags: latest.current.tags,
      })
      applyNote(fresh, { isNew: true })
      refreshList()
      showToast('已另存为新笔记，原笔记保持不变')
    } catch (error) {
      showToast(error?.message || '另存失败', { tone: 'error' })
    }
  }

  // ---- annotation --------------------------------------------------------
  async function openAnnotator(src) {
    try {
      const meta = await getAnnotation(src)
      setAnnotate({
        src,
        annotation: meta?.annotation || null,
        original: meta?.original || src,
      })
    } catch (error) {
      showToast(error?.message || '读取标注失败', { tone: 'error' })
    }
  }

  function applyAnnotatedContent(next) {
    latest.current.content = next
    latest.current.dirty = true
    setContent(next)
    setDirty(true)
    setSaveState('dirty')
    setEditorSeed(next)
    setEditorEpoch((value) => value + 1)
  }

  async function handleAnnotateSave({ dataUrl, annotation }) {
    if (!annotate) return
    const oldSrc = annotate.src
    const original = annotate.original || oldSrc
    setAnnSaving(true)
    try {
      const uploaded = await uploadImageDataUrl(dataUrl)
      const newSrc = uploaded.src
      const next = replaceImageDestination(latest.current.content, oldSrc, newSrc)
      await saveAnnotationMeta({ src: newSrc, original, annotation })
      applyAnnotatedContent(next)
      if (latest.current.note && latest.current.note.status === 'active') {
        const result = await saveNow({ content: next })
        if (result.conflict) {
          showToast('标注已写入，但保存遇到冲突，请在编辑器里处理', { tone: 'error' })
        } else if (!result.ok) {
          showToast(result.error?.message || '标注已写入，但保存失败', { tone: 'error' })
        } else {
          showToast('标注已保存')
        }
      }
      setAnnotate(null)
      try {
        await deleteAnnotationMeta(oldSrc)
      } catch {
        // the old sidecar is harmless if cleanup fails
      }
    } catch (error) {
      showToast(error?.message || '保存标注失败', { tone: 'error' })
      throw error
    } finally {
      setAnnSaving(false)
    }
  }

  async function handleRestoreOriginal() {
    if (!annotate) return
    const currentSrc = annotate.src
    const original = annotate.original
    if (!original || original === currentSrc) {
      setAnnotate(null)
      return
    }
    const next = replaceImageDestination(latest.current.content, currentSrc, original)
    const previousContent = latest.current.content
    applyAnnotatedContent(next)
    try {
      if (latest.current.note && latest.current.note.status === 'active') {
        const result = await saveNow({ content: next })
        if (result.conflict) {
          showToast('已恢复原图引用，但保存遇到冲突，请在编辑器里处理', { tone: 'error' })
        } else if (!result.ok) {
          showToast(result.error?.message || '已恢复原图引用，但保存失败', { tone: 'error' })
        } else {
          showToast('已恢复原图')
        }
      } else {
        showToast('已恢复原图')
      }
      setAnnotate(null)
      try {
        await deleteAnnotationMeta(currentSrc)
      } catch {
        // harmless cleanup failure
      }
    } catch (error) {
      latest.current.content = previousContent
      setContent(previousContent)
      showToast(error?.message || '恢复原图失败', { tone: 'error' })
      throw error
    }
  }

  // ---- counts ------------------------------------------------------------
  async function refreshTabCounts() {
    try {
      const result = await rpc('list', { status: 'all', query: '', tag: '' })
      const all = Array.isArray(result?.notes) ? result.notes : []
      setTabCounts({
        active: all.filter((item) => item.status === 'active').length,
        trashed: all.filter((item) => item.status === 'trashed').length,
      })
    } catch {
      // counts are decorative; keep the previous value
    }
  }

  useEffect(() => {
    refreshTabCounts()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, view, status, notes.length, note?.id])

  function switchStatus(next) {
    if (view !== 'list' || next === status) return
    setStatus(next)
    setTagFilter('')
    setQueryInput('')
    setQuery('')
    setMenu(null)
    setSortOpen(false)
  }

  function clearFilters() {
    setQueryInput('')
    setQuery('')
    setTagFilter('')
  }

  function openSort(event) {
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    setSortPos({ left: Math.max(8, rect.right - 148), top: rect.bottom + 6 })
    setSortOpen((value) => !value)
  }

  const saveLabel = readOnly
    ? '只读'
    : saveState === 'saving'
      ? '保存中…'
      : saveState === 'dirty'
        ? '未保存'
        : saveState === 'error'
          ? '保存失败'
          : saveState === 'conflict'
            ? '保存冲突'
            : '已保存'

  const sortLabel = SORTS.find((item) => item.id === sort)?.label || '最近更新'
  const currentTags = useMemo(() => new Set(tagsDraft || []), [tagsDraft])
  const hasFilter = Boolean(queryInput.trim() || activeTagFilter)
  const hasNotes = displayNotes.length > 0

  const filterTags = activeTagFilter
    ? [
        { name: activeTagFilter, count: tags.find((tag) => tag.name === activeTagFilter)?.count || 0 },
        ...tags.filter((tag) => tag.name !== activeTagFilter),
      ].slice(0, 8)
    : tags.slice(0, 8)
  const hiddenTagCount = Math.max(0, tags.length - filterTags.length)

  // ---- render: list ------------------------------------------------------
  if (view === 'list') {
    return (
      <div className="dn-panel" data-dn-theme={theme}>
        <div className="dn-header">
          <div className="dn-header-title">
            <span>笔记</span>
            <span className="dn-count">{tabCounts.active}</span>
          </div>
          <div className="dn-header-actions">
            <button
              type="button"
              className="dn-btn dn-btn-primary dn-new-btn"
              onClick={createNote}
              disabled={creating}
            >
              <Icon name="plus" size={15} />
              <span>新建</span>
            </button>
            <button
              type="button"
              className="dn-icon-btn"
              title="管理标签"
              aria-label="管理标签"
              onClick={() => setTagManagerOpen(true)}
            >
              <Icon name="tag" size={16} />
            </button>
            <button
              type="button"
              className="dn-icon-btn"
              title="刷新列表"
              aria-label="刷新列表"
              onClick={() => loadList()}
              disabled={loading}
            >
              <Icon name="refresh" size={15} className={loading ? 'is-spinning' : ''} />
            </button>
          </div>
        </div>

        <div className="dn-tabs" role="tablist" aria-label="笔记状态">
          <button
            type="button"
            role="tab"
            aria-selected={status === 'active'}
            className={`dn-tab ${status === 'active' ? 'is-active' : ''}`.trim()}
            onClick={() => switchStatus('active')}
          >
            笔记
            <span className="dn-tab-count">{tabCounts.active}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={status === 'trashed'}
            className={`dn-tab ${status === 'trashed' ? 'is-active' : ''}`.trim()}
            onClick={() => switchStatus('trashed')}
          >
            回收站
            <span className="dn-tab-count">{tabCounts.trashed}</span>
          </button>
        </div>

        <div className="dn-toolbar">
          <div className="dn-search">
            <Icon name="search" size={15} />
            <input
              type="text"
              value={queryInput}
              placeholder="搜索标题、正文或标签…"
              aria-label="搜索笔记"
              onChange={(event) => setQueryInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setQueryInput('')
                  setQuery('')
                }
              }}
            />
            {queryInput ? (
              <button
                type="button"
                className="dn-search-clear"
                aria-label="清除搜索"
                onClick={() => {
                  setQueryInput('')
                  setQuery('')
                }}
              >
                <Icon name="close" size={13} />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className={`dn-sort-btn ${sortOpen ? 'is-open' : ''}`.trim()}
            aria-haspopup="menu"
            aria-expanded={sortOpen}
            onClick={openSort}
          >
            <Icon name="sort" size={14} />
            <span>{sortLabel}</span>
            <Icon name="chevronDown" size={12} />
          </button>
        </div>

        {tags.length ? (
          <div className="dn-tag-filter" aria-label="按标签筛选">
            <button
              type="button"
              className={`dn-tag-chip ${!activeTagFilter ? 'is-active' : ''}`.trim()}
              onClick={() => setTagFilter('')}
            >
              全部
            </button>
            {filterTags.map((tag) => (
              <button
                key={tag.name}
                type="button"
                className={`dn-tag-chip ${activeTagFilter === tag.name ? 'is-active' : ''}`.trim()}
                data-tone={tagTone(tag.name)}
                onClick={() => setTagFilter(activeTagFilter === tag.name ? '' : tag.name)}
              >
                {tag.name}
                <span className="dn-tag-chip-count">{tag.count}</span>
              </button>
            ))}
            {hiddenTagCount > 0 ? (
              <button
                type="button"
                className="dn-tag-chip dn-tag-more"
                onClick={() => setTagManagerOpen(true)}
              >
                +{hiddenTagCount}
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="dn-list-scroll" ref={listScrollRef}>
          {loading ? (
            <div className="dn-skeleton-list" aria-hidden="true">
              {[0, 1, 2].map((index) => (
                <div className="dn-skeleton-row" key={index}>
                  <span className="dn-skeleton-icon" />
                  <div className="dn-skeleton-lines">
                    <span />
                    <span />
                  </div>
                </div>
              ))}
            </div>
          ) : listError ? (
            <div className="dn-list-error" role="alert">
              <Icon name="alert" size={18} />
              <p>{listError}</p>
              <button type="button" className="dn-btn dn-btn-sm" onClick={() => loadList()}>
                <Icon name="refresh" size={13} />
                重试
              </button>
            </div>
          ) : !hasNotes ? (
            <div className="dn-empty">
              <div className="dn-empty-icon">
                <Icon name={status === 'trashed' ? 'trash' : 'note'} size={26} />
              </div>
              {hasFilter ? (
                <>
                  <div className="dn-empty-title">没有找到匹配的笔记</div>
                  <p className="dn-empty-text">换个关键词，或清除当前筛选条件。</p>
                  <button type="button" className="dn-btn dn-btn-sm" onClick={clearFilters}>
                    清除筛选
                  </button>
                </>
              ) : status === 'trashed' ? (
                <>
                  <div className="dn-empty-title">回收站是空的</div>
                  <p className="dn-empty-text">删除的笔记会先放到这里，可以随时恢复。</p>
                </>
              ) : (
                <>
                  <div className="dn-empty-title">还没有笔记</div>
                  <p className="dn-empty-text">写一条笔记，或把聊天里的内容记下来。</p>
                  <button type="button" className="dn-btn dn-btn-primary dn-btn-sm" onClick={createNote} disabled={creating}>
                    <Icon name="plus" size={14} />
                    新建第一篇
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="dn-note-list" role="list">
              {displayNotes.map((item) => (
                <div
                  key={item.id}
                  className={`dn-note-row ${item.status === 'trashed' ? 'is-trashed' : ''}`.trim()}
                  role="listitem"
                  tabIndex={0}
                  data-note-id={item.id}
                  onClick={() => openNote(item.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      openNote(item.id)
                    }
                  }}
                >
                  <span className="dn-note-icon" aria-hidden="true"><NoteIcon size={18} /></span>
                  <div className="dn-note-body">
                    <div className="dn-note-title-row">
                      <span className="dn-note-title">{item.title || '未命名笔记'}</span>
                      <span className="dn-note-time" title={formatFull(item.updatedAt)}>
                        {formatRelative(item.updatedAt)}
                      </span>
                    </div>
                    <div className="dn-note-excerpt">{item.excerpt || '空白笔记'}</div>
                    {item.tags && item.tags.length ? (
                      <div className="dn-note-tags">
                        {item.tags.slice(0, 3).map((name) => (
                          <span key={name} className="dn-tag" data-tone={tagTone(name)}>{name}</span>
                        ))}
                        {item.tags.length > 3 ? (
                          <span className="dn-note-more-tags">+{item.tags.length - 3}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="dn-note-more dn-icon-btn"
                    aria-label="笔记操作"
                    aria-haspopup="menu"
                    onClick={(event) => openNoteMenu(item, event)}
                  >
                    <Icon name="more" size={16} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="dn-list-foot" title={notesDir || undefined}>
          {status === 'trashed'
            ? '回收站中的笔记可以恢复或彻底删除'
            : (notesDir ? `保存在 ${notesDir}` : '笔记保存在默认工作区')}
        </div>

        {sortOpen ? (
          <>
            <div className="dn-popover-backdrop" onMouseDown={() => setSortOpen(false)} />
            <div
              className="dn-menu dn-sort-menu"
              role="menu"
              style={{ position: 'fixed', left: sortPos.left, top: sortPos.top, width: 150, zIndex: 1200 }}
            >
              {SORTS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={sort === option.id}
                  className={`dn-menu-item ${sort === option.id ? 'is-selected' : ''}`.trim()}
                  onClick={() => {
                    setSort(option.id)
                    setSortOpen(false)
                  }}
                >
                  <Icon name={sort === option.id ? 'check' : 'sort'} size={14} />
                  <span>{option.label}</span>
                </button>
              ))}
            </div>
          </>
        ) : null}

        {menu ? (
          <NoteMenu
            menu={menu}
            onClose={() => setMenu(null)}
            onOpen={(target) => openNote(target.id)}
            onCopyLink={(target) => copyLink(target)}
            onDelete={(target) => moveToTrash(target)}
            onRestore={(target) => restoreNote(target)}
            onDeleteForever={(target) => askDeleteForever(target)}
          />
        ) : null}

        {tagManagerOpen ? (
          <TagManager
            open={tagManagerOpen}
            tags={tags}
            onClose={() => setTagManagerOpen(false)}
            onRename={handleRenameTag}
            onDelete={handleDeleteTag}
          />
        ) : null}

        {confirm ? (
          <ConfirmDialog
            title={confirm.title}
            message={confirm.message}
            confirmLabel={confirm.confirmLabel || '彻底删除'}
            danger={confirm.danger !== false}
            busy={confirmBusy}
            onConfirm={handleConfirm}
            onCancel={() => {
              if (!confirmBusy) setConfirm(null)
            }}
          />
        ) : null}

        {toast ? <Toast toast={toast} onDismiss={() => setToast(null)} /> : null}
      </div>
    )
  }

  // ---- render: editor ----------------------------------------------------
  return (
    <div className="dn-panel dn-editor-panel" data-dn-theme={theme}>
      <div className="dn-header dn-editor-header">
        <div className="dn-editor-nav">
          <button
            type="button"
            className="dn-icon-btn dn-back-btn"
            title="返回笔记列表"
            aria-label="返回笔记列表"
            onClick={handleBack}
            disabled={creating}
          >
            <Icon name="chevronLeft" size={18} />
          </button>
          <div
            className="dn-crumb"
            ref={recentWrapRef}
            onMouseEnter={handleRecentEnter}
            onMouseLeave={handleRecentLeave}
          >
            <button type="button" className="dn-crumb-link" onClick={handleBack} disabled={creating}>
              笔记
            </button>
            <button
              type="button"
              className={`dn-crumb-trigger${recentOpen ? ' is-open' : ''}`}
              onClick={toggleRecent}
              disabled={creating}
              aria-haspopup="menu"
              aria-expanded={recentOpen}
              title="查看最近笔记"
            >
              <Icon name={recentOpen ? 'chevronDown' : 'chevronRight'} size={12} className="dn-crumb-sep" />
              <span className="dn-crumb-current">{isTrash ? '回收站' : (note?.title || (isNewDraft ? '新笔记' : '未命名笔记'))}</span>
            </button>
            {recentOpen ? (
              <div className="dn-recent-menu" role="menu" aria-label="最近笔记">
                <div className="dn-recent-head">
                  <span className="dn-recent-head-title">最近笔记</span>
                  <span className="dn-recent-head-sub">最近更新 · 最多 10 篇</span>
                </div>
                {recentError ? (
                  <div className="dn-recent-state is-error">
                    <span>{recentError}</span>
                    <button type="button" className="dn-recent-retry" onClick={() => loadRecentNotes()}>
                      重试
                    </button>
                  </div>
                ) : recentLoading && !recentNotes.length ? (
                  <div className="dn-recent-state">
                    <span className="dn-spinner dn-recent-spinner" aria-hidden="true" />
                    正在加载…
                  </div>
                ) : recentNotes.length ? (
                  <div className="dn-recent-list">
                    {recentNotes.map((item) => {
                      const current = Boolean(note && note.id === item.id && !isTrash)
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="menuitem"
                          className={`dn-recent-item${current ? ' is-current' : ''}`}
                          onClick={() => {
                            closeRecent()
                            openNote(item.id)
                          }}
                        >
                          <span className="dn-recent-item-icon" aria-hidden="true">
                            <Icon name={current ? 'check' : 'note'} size={14} />
                          </span>
                          <span className="dn-recent-item-body">
                            <span className="dn-recent-item-title">{item.title || '未命名笔记'}</span>
                            <span className="dn-recent-item-meta">
                              {formatRelative(item.updatedAt)}
                              {item.tags && item.tags.length ? ` · ${item.tags.slice(0, 2).join(' · ')}` : ''}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <div className="dn-recent-state">还没有笔记</div>
                )}
              </div>
            ) : null}
          </div>
        </div>
        <div className="dn-header-actions dn-editor-actions">
          <button
            type="button"
            className="dn-btn dn-btn-sm dn-refresh-btn"
            title="刷新笔记（载入最新内容）"
            aria-label="刷新笔记"
            onClick={requestReload}
            disabled={refreshing || creating}
          >
            <Icon name="refresh" size={13} className={refreshing ? 'is-spinning' : ''} />
            {refreshing ? '刷新中' : '刷新'}
          </button>
          <button
            type="button"
            className="dn-icon-btn"
            title="复制笔记链接"
            aria-label="复制笔记链接"
            onClick={() => note && copyLink(note)}
          >
            <Icon name="link" size={16} />
          </button>
          {!isTrash ? (
            <button
              type="button"
              className={`dn-icon-btn dn-tag-btn ${tagPickerOpen ? 'is-active' : ''}`.trim()}
              title="编辑标签"
              aria-label="编辑标签"
              onClick={() => setTagPickerOpen((value) => !value)}
            >
              <Icon name="tag" size={16} />
              {tagsDraft.length ? <span className="dn-tag-btn-count">{tagsDraft.length}</span> : null}
            </button>
          ) : null}
          {isTrash ? (
            <>
              <button
                type="button"
                className="dn-btn dn-btn-sm dn-btn-primary"
                onClick={() => note && restoreNote(note)}
              >
                <Icon name="restore" size={14} />
                恢复
              </button>
              <button
                type="button"
                className="dn-icon-btn dn-icon-btn-danger"
                title="彻底删除"
                aria-label="彻底删除"
                onClick={() => note && askDeleteForever(note)}
              >
                <Icon name="trash" size={16} />
              </button>
            </>
          ) : (
            <button
              type="button"
              className="dn-icon-btn dn-icon-btn-danger"
              title="删除（移入回收站）"
              aria-label="删除（移入回收站）"
              onClick={() => note && moveToTrash(note)}
            >
              <Icon name="trash" size={16} />
            </button>
          )}
        </div>
      </div>

      {conflict ? (
        <div className="dn-editor-error dn-conflict" role="alert">
          <div className="dn-conflict-head">
            <Icon name="alert" size={16} />
            <span className="dn-conflict-text">
              这篇笔记刚被其他位置更新了（可能是 AI 或其他窗口）。你当前的内容还没有保存。
            </span>
          </div>
          <div className="dn-conflict-actions">
            <button type="button" className="dn-btn dn-btn-sm dn-btn-primary" onClick={overwriteConflict}>
              用我的内容覆盖
            </button>
            <button type="button" className="dn-btn dn-btn-sm" onClick={reloadFromConflict}>
              重新载入最新
            </button>
            <button type="button" className="dn-btn dn-btn-sm dn-btn-ghost" onClick={saveAsNew}>
              另存为新笔记
            </button>
          </div>
        </div>
      ) : null}

      {!conflict && saveState === 'error' ? (
        <div className="dn-editor-error" role="alert">
          <Icon name="alert" size={16} />
          <span>{saveError || '保存失败，请稍后重试'}</span>
          <button
            type="button"
            className="dn-btn dn-btn-sm"
            onClick={() => saveNow()}
            disabled={saveState === 'saving'}
          >
            <Icon name="refresh" size={13} />
            重试
          </button>
        </div>
      ) : null}

      {isTrash ? (
        <div className="dn-readonly-hint">
          <Icon name="info" size={14} />
          <span>回收站中的笔记只读。恢复后才能继续编辑。</span>
        </div>
      ) : null}

      <div className="dn-editor-scroll">
        <div className="dn-editor-inner">
          <div className="dn-title-wrap">
            <span className="dn-title-icon" aria-hidden="true">
              <NoteIcon size={26} />
            </span>
            <input
              ref={titleInputRef}
              className="dn-title-input"
              type="text"
              value={title}
              readOnly={readOnly}
              maxLength={300}
              placeholder="无标题"
              aria-label="笔记标题"
              onChange={(event) => changeTitle(event.target.value)}
            />
          </div>

          <div className="dn-meta-row">
            <span className={`dn-save-state is-${readOnly ? 'readonly' : saveState}`} aria-live="polite">
              <span className="dn-save-dot" aria-hidden="true" />
              {saveLabel}
            </span>
            <span className="dn-meta-sep">·</span>
            <span>{wordCount(content)} 字</span>
            {savedAt ? (
              <>
                <span className="dn-meta-sep">·</span>
                <span title={formatFull(savedAt)}>更新于 {formatRelative(savedAt)}</span>
              </>
            ) : null}
          </div>

          <div className="dn-tag-editor">
            {tagsDraft.map((name) => (
              <span key={name} className="dn-tag" data-tone={tagTone(name)}>
                {name}
                {!readOnly ? (
                  <button
                    type="button"
                    className="dn-tag-remove"
                    aria-label={`移除标签 ${name}`}
                    onClick={() => removeTagFromDraft(name)}
                  >
                    <Icon name="close" size={11} />
                  </button>
                ) : null}
              </span>
            ))}
            {!readOnly ? (
              <button
                type="button"
                className="dn-add-tag"
                onClick={() => setTagPickerOpen((value) => !value)}
              >
                <Icon name="plus" size={13} />
                添加标签
              </button>
            ) : null}
          </div>

          <div className="dn-editor-card">
            <NoteEditor
              key={editorEpoch}
              ref={editorRef}
              noteId={note?.id || ''}
              initialMarkdown={editorSeed}
              readOnly={readOnly}
              placeholder="开始写… 输入 / 插入标题、列表、表格、代码块或图片"
              notesDir={notesDir}
              onChange={changeContent}
              onAnnotate={openAnnotator}
              onError={(message) => showToast(message, { tone: 'error' })}
              onNotice={(message) => showToast(message)}
            />
          </div>
        </div>
      </div>

      <div className="dn-list-foot dn-editor-foot" title={notesDir || undefined}>
        {notesDir ? `保存在 ${notesDir}` : '笔记保存在默认工作区'}
      </div>

      {tagPickerOpen && !isTrash ? (
        <TagPicker
          open={tagPickerOpen}
          tags={tags}
          selected={tagsDraft}
          onToggle={toggleDraftTag}
          onCreate={addTagToDraft}
          onClose={() => setTagPickerOpen(false)}
          onManage={() => {
            setTagPickerOpen(false)
            setTagManagerOpen(true)
          }}
        />
      ) : null}

      {tagManagerOpen ? (
        <TagManager
          open={tagManagerOpen}
          tags={tags}
          onClose={() => setTagManagerOpen(false)}
          onRename={handleRenameTag}
          onDelete={handleDeleteTag}
        />
      ) : null}

      {annotate ? (
        <ImageAnnotator
          imageSrc={imageUrlFor(annotate.original || annotate.src, notesDir)}
          annotation={annotate.annotation}
          title="标注图片"
          onSave={handleAnnotateSave}
          onCancel={() => {
            if (!annSaving) setAnnotate(null)
          }}
          onRestoreOriginal={
            annotate.original && annotate.original !== annotate.src ? handleRestoreOriginal : undefined
          }
          onError={(message) => showToast(message, { tone: 'error' })}
          busy={annSaving}
        />
      ) : null}

      {confirm ? (
        <ConfirmDialog
          title={confirm.title}
          message={confirm.message}
          confirmLabel={confirm.confirmLabel || '彻底删除'}
          danger={confirm.danger !== false}
          busy={confirmBusy}
          onConfirm={handleConfirm}
          onCancel={() => {
            if (!confirmBusy) setConfirm(null)
          }}
        />
      ) : null}

      {toast ? <Toast toast={toast} onDismiss={() => setToast(null)} /> : null}
    </div>
  )
}
