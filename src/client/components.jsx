// Presentational overlays for the notes panel. Kept free of RPC calls so the
// Panel owns data flow; each component reports through async callbacks and
// keeps its own inline error/busy state.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from './icons.jsx'
import { cleanTagName, tagTone } from './utils.js'

function stop(event) {
  event.stopPropagation()
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = '确定',
  cancelLabel = '取消',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}) {
  const cancelRef = useRef(null)
  useEffect(() => {
    cancelRef.current?.focus()
    const onKey = (event) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        onCancel?.()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [busy, onCancel])

  return (
    <div
      className="dn-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel?.()
      }}
    >
      <div className="dn-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <div className="dn-dialog-title">{title}</div>
        {message ? <div className="dn-dialog-message">{message}</div> : null}
        <div className="dn-dialog-actions">
          <button ref={cancelRef} type="button" className="dn-btn dn-btn-ghost" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`dn-btn ${danger ? 'dn-btn-danger' : 'dn-btn-primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function Toast({ toast, onDismiss }) {
  if (!toast) return null
  const { message, detail, actionLabel, onAction, tone } = toast
  return (
    <div className={`dn-toast ${tone === 'error' ? 'is-error' : ''}`.trim()} role="status" aria-live="polite">
      <div className="dn-toast-text">
        <span>{message}</span>
        {detail ? <small>{detail}</small> : null}
      </div>
      {actionLabel ? (
        <button
          type="button"
          className="dn-toast-action"
          onClick={() => {
            onAction?.()
          }}
        >
          {actionLabel}
        </button>
      ) : null}
      <button type="button" className="dn-toast-close" aria-label="关闭提示" onClick={onDismiss}>
        <Icon name="close" size={14} />
      </button>
    </div>
  )
}

export function NoteMenu({ menu, onClose, onOpen, onCopyLink, onDelete, onRestore, onDeleteForever }) {
  const menuRef = useRef(null)
  useEffect(() => {
    if (!menu) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [menu, onClose])
  if (!menu || !menu.note) return null
  const note = menu.note
  const width = 214
  const height = note.status === 'trashed' ? 138 : 120
  const left = Math.max(8, Math.min(menu.x ?? window.innerWidth - width - 12, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(menu.y ?? 80, window.innerHeight - height - 8))
  const item = (label, icon, handler, extra = '') => (
    <button
      type="button"
      className={`dn-menu-item ${extra}`.trim()}
      role="menuitem"
      onClick={() => {
        onClose?.()
        handler?.(note)
      }}
    >
      <Icon name={icon} size={15} />
      <span>{label}</span>
    </button>
  )
  return (
    <>
      <div className="dn-menu-backdrop" onMouseDown={onClose} />
      <div
        ref={menuRef}
        className="dn-menu dn-note-menu"
        role="menu"
        style={{ position: 'fixed', left, top, width, zIndex: 1200 }}
      >
        {item('打开', 'note', onOpen)}
        {item('复制笔记链接', 'link', onCopyLink)}
        {note.status === 'trashed' ? (
          <>
            <div className="dn-menu-sep" />
            {item('恢复', 'restore', onRestore)}
            {item('彻底删除', 'trash', onDeleteForever, 'is-danger')}
          </>
        ) : (
          <>
            <div className="dn-menu-sep" />
            {item('删除（移入回收站）', 'trash', onDelete, 'is-danger')}
          </>
        )}
      </div>
    </>
  )
}

export function TagPicker({ open, tags, selected, onToggle, onCreate, onClose, onManage }) {
  const [query, setQuery] = useState('')
  const inputRef = useRef(null)
  const selectedSet = useMemo(() => new Set(selected || []), [selected])
  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    const timer = setTimeout(() => inputRef.current?.focus(), 20)
    return () => clearTimeout(timer)
  }, [open])
  if (!open) return null
  const clean = cleanTagName(query)
  const filtered = (tags || []).filter((tag) => !clean || tag.name.toLowerCase().includes(clean.toLowerCase()))
  const exact = (tags || []).some((tag) => tag.name === clean)
  const submit = () => {
    if (!clean) return
    if (exact) onToggle?.(clean)
    else onCreate?.(clean)
    setQuery('')
    inputRef.current?.focus()
  }
  return (
    <>
      <div className="dn-popover-backdrop" onMouseDown={onClose} />
      <div className="dn-popover dn-tag-picker" role="dialog" aria-label="选择标签">
        <div className="dn-tag-picker-search">
          <Icon name="search" size={14} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder="搜索或创建标签…"
            aria-label="搜索或创建标签"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                submit()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                onClose?.()
              }
            }}
          />
        </div>
        <div className="dn-tag-picker-list">
          {filtered.map((tag) => {
            const active = selectedSet.has(tag.name)
            return (
              <button
                key={tag.name}
                type="button"
                className={`dn-tag-option ${active ? 'is-selected' : ''}`.trim()}
                onClick={() => onToggle?.(tag.name)}
              >
                <span className="dn-tag" data-tone={tagTone(tag.name)}>
                  {tag.name}
                </span>
                <span className="dn-tag-option-count">{tag.count}</span>
                {active ? <Icon name="check" size={14} /> : null}
              </button>
            )
          })}
          {!filtered.length && !clean ? <div className="dn-tag-picker-empty">还没有标签，输入名称即可创建</div> : null}
          {clean && !exact ? (
            <button type="button" className="dn-tag-option dn-tag-create" onClick={submit}>
              <Icon name="plus" size={14} />
              <span>创建标签「{clean}」</span>
            </button>
          ) : null}
        </div>
        <div className="dn-tag-picker-foot">
          <button type="button" className="dn-link-btn" onClick={() => { onClose?.(); onManage?.() }}>
            <Icon name="tag" size={14} />
            管理所有标签
          </button>
        </div>
      </div>
    </>
  )
}

export function TagManager({ open, tags, onClose, onRename, onDelete }) {
  const [editing, setEditing] = useState(null) // { name, value }
  const [deleting, setDeleting] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef(null)
  useEffect(() => {
    if (!open) {
      setEditing(null)
      setDeleting(null)
      setError('')
      setBusy(false)
    }
  }, [open])
  useEffect(() => {
    if (editing) setTimeout(() => inputRef.current?.select(), 20)
  }, [editing])
  useEffect(() => {
    if (!open) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape' && !busy) onClose?.()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, busy, onClose])
  if (!open) return null
  const total = (tags || []).length
  const startRename = (tag) => {
    setError('')
    setDeleting(null)
    setEditing({ name: tag.name, value: tag.name })
  }
  const commitRename = async () => {
    if (!editing || busy) return
    const oldName = editing.name
    const newName = cleanTagName(editing.value)
    if (!newName) {
      setError('标签名不能为空')
      return
    }
    if (newName === oldName) {
      setEditing(null)
      return
    }
    setBusy(true)
    setError('')
    try {
      await onRename?.(oldName, newName)
      setEditing(null)
    } catch (err) {
      setError(err?.message || '重命名失败')
    } finally {
      setBusy(false)
    }
  }
  const commitDelete = async (name) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onDelete?.(name)
      setDeleting(null)
    } catch (err) {
      setError(err?.message || '删除标签失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="dn-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose?.() }}>
      <div className="dn-modal dn-tag-manager" role="dialog" aria-modal="true" aria-label="管理标签">
        <div className="dn-modal-head">
          <div>
            <div className="dn-modal-title">管理标签</div>
            <div className="dn-modal-sub">重命名会自动合并同名标签；删除只移除标签，不会删除笔记。</div>
          </div>
          <button type="button" className="dn-icon-btn" aria-label="关闭" onClick={onClose} disabled={busy}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="dn-modal-body">
          {error ? <div className="dn-form-error" role="alert">{error}</div> : null}
          {!total ? (
            <div className="dn-tag-manager-empty">
              <Icon name="tag" size={22} />
              <p>还没有标签。在编辑器里为笔记添加标签后会出现在这里。</p>
            </div>
          ) : (
            <div className="dn-tag-manager-list">
              {(tags || []).map((tag) => {
                const isEditing = editing && editing.name === tag.name
                const isDeleting = deleting === tag.name
                return (
                  <div key={tag.name} className="dn-tag-manager-row">
                    {isEditing ? (
                      <div className="dn-tag-manager-edit">
                        <input
                          ref={inputRef}
                          type="text"
                          className="dn-input"
                          value={editing.value}
                          aria-label={`重命名标签 ${tag.name}`}
                          onChange={(event) => setEditing((prev) => (prev ? { ...prev, value: event.target.value } : prev))}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              commitRename()
                            } else if (event.key === 'Escape') {
                              event.preventDefault()
                              event.stopPropagation()
                              setEditing(null)
                            }
                          }}
                        />
                        <button type="button" className="dn-btn dn-btn-primary dn-btn-sm" onClick={commitRename} disabled={busy}>
                          保存
                        </button>
                        <button type="button" className="dn-btn dn-btn-ghost dn-btn-sm" onClick={() => setEditing(null)} disabled={busy}>
                          取消
                        </button>
                      </div>
                    ) : isDeleting ? (
                      <div className="dn-tag-manager-confirm">
                        <span>删除标签「{tag.name}」？会从 {tag.count} 篇笔记中移除。</span>
                        <div className="dn-tag-manager-confirm-actions">
                          <button type="button" className="dn-btn dn-btn-danger dn-btn-sm" onClick={() => commitDelete(tag.name)} disabled={busy}>
                            {busy ? '删除中…' : '确认删除'}
                          </button>
                          <button type="button" className="dn-btn dn-btn-ghost dn-btn-sm" onClick={() => setDeleting(null)} disabled={busy}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="dn-tag-manager-name">
                          <span className="dn-tag" data-tone={tagTone(tag.name)}>{tag.name}</span>
                          <span className="dn-tag-use">{tag.count} 篇笔记</span>
                        </div>
                        <div className="dn-tag-manager-actions">
                          <button type="button" className="dn-icon-btn dn-icon-btn-sm" aria-label={`重命名 ${tag.name}`} title="重命名" onClick={() => startRename(tag)} disabled={busy}>
                            <Icon name="edit" size={15} />
                          </button>
                          <button type="button" className="dn-icon-btn dn-icon-btn-sm" aria-label={`删除标签 ${tag.name}`} title="删除标签" onClick={() => { setError(''); setEditing(null); setDeleting(tag.name) }} disabled={busy}>
                            <Icon name="trash" size={15} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
        <div className="dn-modal-foot">
          <span className="dn-modal-foot-text">{total ? `共 ${total} 个标签` : '暂无标签'}</span>
          <button type="button" className="dn-btn dn-btn-ghost" onClick={onClose} disabled={busy}>
            完成
          </button>
        </div>
      </div>
    </div>
  )
}

export { stop }
