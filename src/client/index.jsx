// Plugin entry for the browser half. Registers the right-sidebar tab type,
// the tab body (notes panel), the @-mention source, and the panel stylesheet.
import React from 'react'
import { NotesPanel } from './Panel.jsx'
import { NoteIcon } from './icons.jsx'
import { createNotesSource, popNote, runtime } from './trigger.js'
import styles from './styles.css'

const TAB_ID = 'dsh-notes'
const STYLE_ID = 'dsh-notes-style'

function ensureStyles() {
  let style = document.getElementById(STYLE_ID)
  if (!style) {
    style = document.createElement('style')
    style.id = STYLE_ID
    document.head.appendChild(style)
  }
  // Replace instead of leaving stale CSS behind across hot reloads.
  if (style.textContent !== styles) style.textContent = styles
}

class NotesBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error) {
    console.error('[dsh-notes] panel crashed', error)
  }

  render() {
    if (this.state.error) {
      return (
        <div className="dn-panel dn-panel-error" data-dn-theme="light">
          <div className="dn-empty">
            <div className="dn-empty-title">笔记面板出错了</div>
            <p className="dn-empty-text">{String(this.state.error?.message || this.state.error)}</p>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

function NotesTabWithInfo({ sessionId, useTabInfo }) {
  const info = useTabInfo()
  const visible = !info || !info.tab || info.tab.visible !== false
  runtime.sessionId = sessionId || null
  return (
    <NotesBoundary>
      <NotesPanel sessionId={sessionId} visible={visible} />
    </NotesBoundary>
  )
}

function NotesTab(props) {
  const sessionId = props ? props.sessionId : undefined
  if (props && typeof props.useTabInfo === 'function') {
    return <NotesTabWithInfo sessionId={sessionId} useTabInfo={props.useTabInfo} />
  }
  runtime.sessionId = sessionId || null
  return (
    <NotesBoundary>
      <NotesPanel sessionId={sessionId} visible />
    </NotesBoundary>
  )
}

// The chip's title is its own slot: the host only accepts a plain string for
// `title`, so the icon rides the same seat the built-in guide uses for its
// compass. Kept in step with the guide card's NoteIcon.
function NotesTabTitle({ useTabInfo }) {
  const info = typeof useTabInfo === 'function' ? useTabInfo() : null
  return (
    <>
      <NoteIcon size={16} className="dn-tab-title-icon" />
      {(info && info.tab && info.tab.title) || '笔记'}
    </>
  )
}

export function apply(ctx) {
  ensureStyles()
  runtime.ctx = ctx
  runtime.connection = ctx.connection || (typeof ctx.get === 'function' ? ctx.get('connection') : null)

  ctx.effect(() => {
    const disposers = []

    // Notes mentioned in chat are rendered as ordinary `dsh-note:` links.
    // Route those clicks into the same right-sidebar jump as reference chips.
    const handleDocumentClick = (event) => {
      const target = event.target
      if (!target || typeof target.closest !== 'function') return
      const link = target.closest('a[href^="dsh-note:"]')
      if (!link) return
      let id = ''
      try {
        id = decodeURIComponent(String(link.getAttribute('href') || '').slice('dsh-note:'.length))
      } catch {
        id = String(link.getAttribute('href') || '').slice('dsh-note:'.length)
      }
      if (!id) return
      event.preventDefault()
      event.stopPropagation()
      popNote(id)
    }
    document.addEventListener('click', handleDocumentClick, true)
    disposers.push(() => document.removeEventListener('click', handleDocumentClick, true))

    try {
      // Wait for the sidebar-right package to declare the seat. Registering
      // directly during our own apply can land before that declaration when the
      // app boots with a restored `dsh-notes` tab; the tab title then survives
      // while its body falls back to "unavailable". `inject` re-registers for
      // every declaration lifetime, including boot and remounts.
      const disposeBody = ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: TAB_ID, inject: (sessionId) => ({ sessionId }) },
          NotesTab,
        ),
      )
      if (typeof disposeBody === 'function') disposers.push(disposeBody)
    } catch (error) {
      console.error('[dsh-notes] failed to register the right-sidebar body', error)
    }

    try {
      const disposeTitle = ctx.slots.inject('sidebar.right.pane.tab.title', () =>
        ctx.slots.register(
          { name: 'sidebar.right.pane.tab.title', key: TAB_ID },
          NotesTabTitle,
        ),
      )
      if (typeof disposeTitle === 'function') disposers.push(disposeTitle)
    } catch (error) {
      console.error('[dsh-notes] failed to register the right-sidebar tab title', error)
    }

    let tabSeat
    try {
      tabSeat = ctx.inject(['sidebarRightTabs', 'sidebarRight'], (injected) => {
        const tabs = injected.get('sidebarRightTabs')
        const right = injected.get('sidebarRight')
        if (!tabs || typeof tabs.register !== 'function') return undefined
        const disposeType = tabs.register({
          id: TAB_ID,
          kind: TAB_ID,
          keepMounted: true,
          priority: 'extension',
          title: () => '笔记',
          guide: [{
            id: TAB_ID,
            order: 35,
            title: () => '笔记',
            description: () => '所见即所得、图片标注、标签管理；可让 AI 读取和编辑',
            icon: NoteIcon,
          }],
        })
        runtime.openNotes = () => {
          try {
            if (right && typeof right.openTab === 'function') right.openTab(TAB_ID)
            else if (tabs && typeof tabs.openTab === 'function') tabs.openTab(TAB_ID)
          } catch (error) {
            console.warn('[dsh-notes] openTab failed', error)
          }
        }
        return () => {
          runtime.openNotes = null
          try {
            if (typeof disposeType === 'function') disposeType()
          } catch {
            // ignore
          }
        }
      })
    } catch (error) {
      console.error('[dsh-notes] failed to register the right-sidebar tab type', error)
    }

    try {
      const triggers = ctx.get('inputTriggers') || ctx.inputTriggers
      if (triggers && typeof triggers.registerSource === 'function') {
        const disposeSource = triggers.registerSource(createNotesSource())
        if (typeof disposeSource === 'function') disposers.push(disposeSource)
      }
    } catch (error) {
      console.warn('[dsh-notes] input trigger registration is unavailable', error)
    }

    return () => {
      try {
        if (tabSeat && typeof tabSeat.dispose === 'function') tabSeat.dispose()
      } catch {
        // ignore
      }
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch {
          // ignore
        }
      }
      runtime.connection = null
      runtime.ctx = null
      runtime.openNotes = null
    }
  })
}

export const inject = ['slots', 'connection', 'inputTriggers']
