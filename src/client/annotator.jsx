// ImageAnnotator — full-screen image annotation editor for dsh-notes.
//
// Fabric 6 powered modal: base image is a plain <img> (never stored in the
// annotation JSON); shapes live on a transparent Fabric canvas layered exactly
// on top of it. Saving composites the base image at its ORIGINAL pixel size
// with the Fabric layer rendered off-screen at the matching scale.
//
// Public API (also see Panel.jsx):
//   <ImageAnnotator
//     open={boolean}                 // optional: false → renders nothing (default true)
//     imageSrc={string}              // clean base image URL (api/file?... or data:)
//     annotation={object|null}       // saved JSON: {version,width,height,imageWidth?,imageHeight?,canvas}
//     title={string}
//     busy={boolean}                 // optional parent-side busy flag
//     onSave={async ({dataUrl, annotation}) => {}}   // parent uploads + writes note
//     onCancel={() => {}}
//     onRestoreOriginal={async () => {}} | undefined | null
//     onError={(message) => {}}
//   />
//
// The component owns its styles (`.dn-ann-*`, injected once via <style id>),
// portals to document.body and tears Fabric down on unmount.

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Canvas,
  Ellipse,
  Group,
  IText,
  Line,
  PencilBrush,
  Point,
  Rect,
  Triangle,
} from 'fabric'
import annotatorCss from './annotator.css'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const STYLE_ID = 'dsh-notes-annotator-style'
const MAX_EXPORT_BYTES = 12 * 1024 * 1024
const HISTORY_LIMIT = 60
const ZOOM_MIN = 0.05
const ZOOM_MAX = 8
const FIT_CAP = 4
const MIN_HOST = 160

const FONT_FAMILY =
  "'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', 'Segoe UI', sans-serif"

const PALETTE = [
  { name: '红色', value: '#ef4444' },
  { name: '橙色', value: '#f97316' },
  { name: '黄色', value: '#facc15' },
  { name: '绿色', value: '#22c55e' },
  { name: '青色', value: '#14b8a6' },
  { name: '蓝色', value: '#3b82f6' },
  { name: '靛蓝', value: '#6366f1' },
  { name: '紫色', value: '#a855f7' },
  { name: '粉色', value: '#ec4899' },
  { name: '黑色', value: '#111827' },
  { name: '灰色', value: '#94a3b8' },
  { name: '白色', value: '#ffffff' },
]

const WIDTHS = [
  { value: 2, label: '细' },
  { value: 4, label: '中' },
  { value: 8, label: '粗' },
  { value: 12, label: '特粗' },
]

const FONT_SIZES = [
  { value: 16, label: '小' },
  { value: 24, label: '中' },
  { value: 36, label: '大' },
  { value: 48, label: '特大' },
]

const TOOLS = [
  { id: 'select', label: '鼠标', shortcut: 'V', icon: 'select', hint: '点击选中形状或文字后拖动移动；拖拽控制点缩放/旋转；双击文字编辑' },
  { id: 'rect', label: '矩形', shortcut: 'R', icon: 'rect', hint: '按住拖动绘制矩形框' },
  { id: 'ellipse', label: '椭圆', shortcut: 'O', icon: 'ellipse', hint: '按住拖动绘制椭圆框' },
  { id: 'line', label: '直线', shortcut: 'L', icon: 'line', hint: '按住拖动绘制直线' },
  { id: 'arrow', label: '箭头', shortcut: 'A', icon: 'arrow', hint: '按住拖动绘制箭头（从起点指向终点）' },
  { id: 'pen', label: '画笔', shortcut: 'P', icon: 'pen', hint: '按住拖动自由绘制（实心画笔，只在图片范围内生效）；松手完成' },
  { id: 'text', label: '文字', shortcut: 'T', icon: 'text', hint: '点击画布输入文字；点击已有文字继续编辑；Esc 或点击空白完成' },
  { id: 'eraser', label: '橡皮擦', shortcut: 'E', icon: 'eraser', hint: '点击或划过对象即可删除（可撤销）' },
]

const TOOL_MAP = Object.fromEntries(TOOLS.map((t) => [t.id, t]))
const TOOL_SHORTCUTS = Object.fromEntries(TOOLS.map((t) => [t.shortcut.toLowerCase(), t.id]))

// Lightweight in-panel annotation palette. The heavy studio tools (select,
// free pen, zoom/pan controls, colour/width/font panels) remain in the engine
// for compatibility, but the inline UI only surfaces the four everyday tools.
const SHAPE_ORDER = ['rect', 'ellipse', 'arrow', 'line']
const SHAPE_META = {
  rect: { label: '矩形', icon: 'rect' },
  ellipse: { label: '椭圆', icon: 'ellipse' },
  arrow: { label: '箭头', icon: 'arrow' },
  line: { label: '直线', icon: 'line' },
}
const INLINE_COLORS = [
  { name: '红色', value: '#ef4444' },
  { name: '橙色', value: '#f97316' },
  { name: '黄色', value: '#facc15' },
  { name: '绿色', value: '#22c55e' },
  { name: '蓝色', value: '#3b82f6' },
  { name: '黑色', value: '#111827' },
]

const CONTROL_STYLE = {
  borderColor: 'rgba(125, 170, 255, 0.95)',
  cornerColor: '#ffffff',
  cornerStrokeColor: '#4f86f7',
  cornerStyle: 'circle',
  cornerSize: 10,
  transparentCorners: false,
  borderScaleFactor: 1.5,
  borderOpacityWhenMoving: 1,
  padding: 4,
  touchCornerSize: 24,
}

// Fabric 6's IText default font stack may miss CJK on some systems; keep a safe stack.
const ERASER_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M8.6 19.5H5.2l-2.3-2.3L14 5.9l5.4 5.4-7.3 8.2z" fill="#111318" stroke="#ffffff" stroke-width="1.7"/>' +
  '<path d="M9.2 9.1l5.6 5.6" stroke="#ffffff" stroke-width="1.7"/>' +
  '<path d="M9 19.5h11" stroke="#ffffff" stroke-width="1.7"/>' +
  '</svg>'
const ERASER_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(ERASER_SVG)}") 9 18, cell`

const PEN_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none">' +
  '<path d="M3.2 20.8l1-4.4L16.4 4.2a2.2 2.2 0 0 1 3.1 0l.3.3a2.2 2.2 0 0 1 0 3.1L7.6 19.8z" fill="#111318" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/>' +
  '<path d="M3.2 20.8l1-4.4 3.4 3.4z" fill="#111318" stroke="#ffffff" stroke-width="1.3" stroke-linejoin="round"/>' +
  '<path d="M14.4 6.2l3.4 3.4" stroke="#ffffff" stroke-width="1.4" stroke-linecap="round"/>' +
  '</svg>'
const PEN_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(PEN_SVG)}") 3 21, crosshair`

// Intersection of segment from (inside) to (outside) with the image rectangle.
function clipBrushPointToBounds(from, to, w, h) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  let t = 1
  if (dx > 0) t = Math.min(t, (w - from.x) / dx)
  else if (dx < 0) t = Math.min(t, -from.x / dx)
  if (dy > 0) t = Math.min(t, (h - from.y) / dy)
  else if (dy < 0) t = Math.min(t, -from.y / dy)
  t = Math.max(0, Math.min(1, t))
  const x = Math.max(0, Math.min(w, from.x + dx * t))
  const y = Math.max(0, Math.min(h, from.y + dy * t))
  return new Point(x, y)
}

// Solid pen brush constrained to the image. A stroke that starts outside is
// ignored; a stroke dragged outside ends (and is committed) right at the image
// edge, so what you see while drawing is exactly what gets saved/exported.
class BoundedPencilBrush extends PencilBrush {
  constructor(canvas) {
    super(canvas)
    this.bounds = null
    this._strokeActive = false
  }

  _inBounds(p) {
    const b = this.bounds
    if (!b) return true
    return p.x >= 0 && p.y >= 0 && p.x <= b.w && p.y <= b.h
  }

  onMouseDown(pointer, opts) {
    this._strokeActive = false
    const b = this.bounds
    if (!b || !this._inBounds(pointer)) {
      this._points = []
      return
    }
    if (
      opts &&
      opts.e &&
      this.canvas &&
      typeof this.canvas._isMainEvent === 'function' &&
      !this.canvas._isMainEvent(opts.e)
    ) {
      return
    }
    super.onMouseDown(pointer, opts)
    this._strokeActive = this._points.length > 0
  }

  onMouseMove(pointer, opts) {
    if (!this._strokeActive) return
    const b = this.bounds
    if (!b) {
      super.onMouseMove(pointer, opts)
      return
    }
    if (this._inBounds(pointer)) {
      super.onMouseMove(pointer, opts)
      return
    }
    const points = this._points
    const last = points && points.length ? points[points.length - 1] : null
    if (last && this._inBounds(last)) {
      super.onMouseMove(clipBrushPointToBounds(last, pointer, b.w, b.h), opts)
    }
    this._finishEarly()
  }

  _finishEarly() {
    if (!this._strokeActive) return
    this._strokeActive = false
    this.drawStraightLine = false
    this.oldEnd = undefined
    try {
      this._finalizeAndAddPath()
    } catch (err) {
      console.warn('[annotator] clipped stroke finalize failed', err)
    }
  }

  onMouseUp(opts) {
    const active = this._strokeActive
    this._strokeActive = false
    if (active) super.onMouseUp(opts)
    this.drawStraightLine = false
    this.oldEnd = undefined
    return false
  }
}

// ---------------------------------------------------------------------------
// Icons (inline SVG, currentColor; 24px grid)
// ---------------------------------------------------------------------------

const ICONS = {
  select: <path d="M5 3.6l13.2 6.5-5.7 1.6-2.2 5.7z" />,
  rect: <rect x="4" y="5.5" width="16" height="13" rx="2.2" />,
  ellipse: <ellipse cx="12" cy="12" rx="8.3" ry="6.2" />,
  line: (
    <>
      <path d="M5 19L19 5" />
      <circle cx="5" cy="19" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="19" cy="5" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  arrow: (
    <>
      <path d="M5 19L19 5" />
      <path d="M11.5 5H19v7.5" />
    </>
  ),
  pen: (
    <>
      <path d="M4 20l1-4.2L16.4 4.4a2 2 0 0 1 2.8 0l.4.4a2 2 0 0 1 0 2.8L8.2 19z" />
      <path d="M14.3 6.5l3.2 3.2" />
    </>
  ),
  text: (
    <>
      <path d="M5 5h14" />
      <path d="M12 5v14" />
      <path d="M8.5 19h7" />
    </>
  ),
  eraser: (
    <>
      <path d="M8.6 19.5H5.2l-2.3-2.3L14 5.9l5.4 5.4-7.3 8.2z" />
      <path d="M9.2 9.1l5.6 5.6" />
      <path d="M9 19.5h11" />
    </>
  ),
  undo: (
    <>
      <path d="M9 7L4 12l5 5" />
      <path d="M4 12h9a5 5 0 0 1 5 5v1" />
    </>
  ),
  redo: (
    <>
      <path d="M15 7l5 5-5 5" />
      <path d="M20 12h-9a5 5 0 0 0-5 5v1" />
    </>
  ),
  zoomIn: <path d="M12 6v12M6 12h12" />,
  zoomOut: <path d="M6 12h12" />,
  fit: <path d="M4 9.5V4h5.5M20 9.5V4h-5.5M4 14.5V20h5.5M20 14.5V20h-5.5" />,
  trash: (
    <>
      <path d="M4 6.5h16" />
      <path d="M9.2 6.5V4.2h5.6v2.3" />
      <path d="M6.3 6.5l.9 13h9.6l.9-13" />
      <path d="M10 10.5v5.2M14 10.5v5.2" />
    </>
  ),
  restore: (
    <>
      <path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5" />
      <path d="M4 4v4.5h4.5" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  check: <path d="M5 12.5l4.4 4.4L19 7" />,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  warning: (
    <>
      <path d="M12 4.2l9 16H3z" />
      <path d="M12 10v4.2" />
      <circle cx="12" cy="17.2" r=".9" fill="currentColor" stroke="none" />
    </>
  ),
  imageOff: (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M20 16l-4.5-4.5L8 19" />
      <path d="M4 4l16 16" />
    </>
  ),
}

function Icon({ name, size = 18 }) {
  return (
    <svg
      className="dn-ann-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name] || null}
    </svg>
  )
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n))
}

function toPositiveNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Extract alpha from a Fabric color value (hex / rgb() / rgba() / Color-like). */
function colorAlpha(value) {
  if (typeof value === 'string') {
    const m = value.match(/rgba?\(([^)]+)\)/i)
    if (m) {
      const parts = m[1].split(',').map((s) => parseFloat(s))
      if (parts.length >= 4 && Number.isFinite(parts[3])) return clamp(parts[3], 0, 1)
    }
    if (value === 'transparent') return 0
    return 1
  }
  if (value && typeof value === 'object') {
    if (typeof value.getAlpha === 'function') {
      try {
        const a = value.getAlpha()
        if (Number.isFinite(a)) return clamp(a, 0, 1)
      } catch {
        // ignore
      }
    }
    if (Number.isFinite(value.a)) return clamp(value.a, 0, 1)
  }
  return 1
}

/** Normalize any Fabric color value to a lower-case #rrggbb hex. */
function toHexColor(value) {
  if (!value) return '#3b82f6'
  if (typeof value === 'object') {
    if (typeof value.toHex === 'function') {
      try {
        const hex = value.toHex()
        if (typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex)) return hex.toLowerCase()
      } catch {
        // ignore
      }
    }
    if (Number.isFinite(value.r) && Number.isFinite(value.g) && Number.isFinite(value.b)) {
      return (
        '#' +
        [value.r, value.g, value.b]
          .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0'))
          .join('')
      )
    }
    value = value.color || value.stroke || value.fill || ''
  }
  const s = String(value).trim()
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase()
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return '#' + s.slice(1).split('').map((c) => c + c).join('').toLowerCase()
  }
  const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
  if (m) {
    return (
      '#' +
      [m[1], m[2], m[3]]
        .map((v) => clamp(Math.round(parseFloat(v)), 0, 255).toString(16).padStart(2, '0'))
        .join('')
    )
  }
  return '#3b82f6'
}

function isTextObj(obj) {
  if (!obj) return false
  if (obj instanceof IText) return true
  return /^(i-text|itext|textbox|text)$/i.test(String(obj.type || ''))
}

function isGroupObj(obj) {
  return !!obj && String(obj.type || '').toLowerCase() === 'group' && typeof obj.getObjects === 'function'
}

function isActiveSelectionObj(obj) {
  return !!obj && String(obj.type || '').toLowerCase() === 'activeselection' && typeof obj.getObjects === 'function'
}

function isTypingTarget(target) {
  const el = target
  if (!el || !el.tagName) return false
  const tag = String(el.tagName).toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (el.isContentEditable) return true
  return false
}

function bytesFromDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return 0
  const idx = dataUrl.indexOf(',')
  if (idx < 0) return 0
  const meta = dataUrl.slice(0, idx)
  const payload = dataUrl.slice(idx + 1)
  if (!/;base64/i.test(meta)) return payload.length
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding)
}

function padFor(w, h) {
  return Math.max(12, Math.min(28, Math.round(Math.min(w, h) * 0.055)))
}

/**
 * Height of the gradient hint/zoom strip overlaid at the bottom of the stage.
 * The image is fitted & centered in the area ABOVE it, so the footer never
 * dims or covers the bottom edge of the picture or its bottom handle grips.
 */
const FOOT_RESERVE_DESKTOP = 62
const FOOT_RESERVE_COMPACT = 56

function footReserveFor(w) {
  return w <= 720 ? FOOT_RESERVE_COMPACT : FOOT_RESERVE_DESKTOP
}

/** Head length of an arrow for a given shaft width (scene px). */
function arrowHeadLength(width) {
  return clamp(9 + Number(width || 4) * 2.2, 11, 40)
}

/** Parse saved annotation input (object or JSON string) into a safe shape. */
function parseAnnotationData(input) {
  let raw = input
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      raw = null
    }
  }
  if (!raw || typeof raw !== 'object') return null
  let canvasRaw = raw.canvas
  if (typeof canvasRaw === 'string') {
    try {
      canvasRaw = JSON.parse(canvasRaw)
    } catch {
      canvasRaw = null
    }
  }
  if (!canvasRaw || typeof canvasRaw !== 'object') return null
  const objects = Array.isArray(canvasRaw.objects) ? canvasRaw.objects : []
  const canvasData = { ...canvasRaw, objects }
  // Never let saved canvas-level state resize our canvas / inject images.
  delete canvasData.width
  delete canvasData.height
  delete canvasData.background
  delete canvasData.backgroundColor
  delete canvasData.backgroundImage
  delete canvasData.backgroundVpt
  delete canvasData.overlay
  delete canvasData.overlayColor
  delete canvasData.overlayImage
  delete canvasData.overlayVpt
  delete canvasData.clipPath
  delete canvasData.viewportTransform
  return {
    width: toPositiveNumber(raw.width),
    height: toPositiveNumber(raw.height),
    imageWidth: toPositiveNumber(raw.imageWidth),
    imageHeight: toPositiveNumber(raw.imageHeight),
    canvasData,
    hasObjects: objects.length > 0,
  }
}

function annotationSignature(a) {
  if (a == null) return 'none'
  if (typeof a === 'string') return 'str:' + a.length + ':' + a.slice(0, 48)
  if (typeof a !== 'object') return 'none'
  let c = a.canvas
  if (typeof c === 'string') c = null
  const objs = c && Array.isArray(c.objects) ? c.objects : []
  return [a.version ?? '', a.width ?? '', a.height ?? '', a.imageWidth ?? '', a.imageHeight ?? '', objs.length].join('|')
}

/**
 * Work out the Fabric logical (scene) size and initial view.
 *  - New image: scene = displayed fit size at 100% zoom.
 *  - Existing annotation with width/height: scene = saved scene size, fit-zoom to viewport.
 *  - Legacy annotation without dims: scene = displayed fit size (objects keep their coords).
 */
function computeLayout(natW, natH, availW, availH, parsed) {
  const pad = padFor(availW, availH)
  const foot = footReserveFor(availW)
  // Usable area for the picture: symmetric side/top padding + room for the
  // bottom hint strip that overlays the stage.
  const areaW = Math.max(1, availW - pad * 2)
  const areaH = Math.max(1, availH - foot - pad * 2)
  let sceneW
  let sceneH
  let fitZoom
  if (parsed && parsed.width > 0 && parsed.height > 0) {
    sceneW = Math.max(1, Math.round(parsed.width))
    sceneH = Math.max(1, Math.round(parsed.height))
    const rawZoom = Math.min(areaW / sceneW, areaH / sceneH)
    fitZoom = clamp(rawZoom, 0.02, FIT_CAP)
  } else {
    const scale = Math.max(0.01, Math.min(areaW / natW, areaH / natH, 1))
    sceneW = Math.max(1, Math.round(natW * scale))
    sceneH = Math.max(1, Math.round(natH * scale))
    fitZoom = 1
  }
  return {
    sceneW,
    sceneH,
    fitMode: true,
    initialView: {
      zoom: fitZoom,
      panX: Math.round(pad + (areaW - sceneW * fitZoom) / 2),
      panY: Math.round(pad + (areaH - sceneH * fitZoom) / 2),
    },
  }
}

/** Window-level drag helper: captures pointermove/up and stops them reaching Fabric. */
function attachWindowDrag(onMove, onEnd) {
  let done = false
  const detach = () => {
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('pointercancel', cancel, true)
  }
  const finish = (ev, cancelled) => {
    if (done) return
    done = true
    detach()
    try {
      onEnd(ev, cancelled)
    } catch (err) {
      console.error('[annotator] drag end', err)
    }
  }
  const move = (ev) => {
    if (done) return
    try {
      ev.preventDefault()
      ev.stopPropagation()
    } catch {
      // ignore
    }
    try {
      onMove(ev)
    } catch (err) {
      console.error('[annotator] drag move', err)
    }
  }
  const up = (ev) => {
    try {
      ev.preventDefault()
      ev.stopPropagation()
    } catch {
      // ignore
    }
    finish(ev, false)
  }
  const cancel = (ev) => {
    try {
      ev.stopPropagation()
    } catch {
      // ignore
    }
    finish(ev, true)
  }
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', cancel, true)
  return () => {
    if (done) return
    done = true
    detach()
  }
}

// ---------------------------------------------------------------------------
// Object style helpers (work on flat objects, groups and ActiveSelection kids)
// ---------------------------------------------------------------------------

function describeObject(obj) {
  if (!obj) return null
  if (isGroupObj(obj)) {
    const parts = obj.getObjects().map(describeObject).filter(Boolean)
    if (!parts.length) return { color: null, width: null, fontSize: null, hasWidth: false, hasText: false }
    const colors = parts.map((p) => p.color).filter(Boolean)
    const widths = parts.map((p) => p.width).filter((v) => v != null)
    return {
      color: colors.length && colors.every((c) => c === colors[0]) ? colors[0] : null,
      width: widths.length ? Math.max(...widths) : null,
      fontSize: null,
      hasWidth: parts.some((p) => p.hasWidth),
      hasText: parts.some((p) => p.hasText),
    }
  }
  if (isTextObj(obj)) {
    return {
      color: toHexColor(obj.fill),
      width: null,
      fontSize: Math.round(Number(obj.fontSize) || 0),
      hasWidth: false,
      hasText: true,
    }
  }
  const type = String(obj.type || '').toLowerCase()
  if (type === 'path') {
    return {
      color: toHexColor(obj.stroke),
      width: Math.round(Number(obj.strokeWidth) || 0),
      fontSize: null,
      hasWidth: true,
      hasText: false,
    }
  }
  const col = obj.stroke || obj.fill
  return {
    color: toHexColor(col),
    width: Math.round(Number(obj.strokeWidth) || 0),
    fontSize: null,
    hasWidth: true,
    hasText: false,
  }
}

function recolorObject(obj, hex) {
  if (!obj) return
  if (isTextObj(obj)) {
    obj.set({ fill: hex })
    return
  }
  if (isGroupObj(obj)) {
    obj.getObjects().forEach((child) => recolorObject(child, hex))
    try {
      obj.setCoords()
    } catch {
      // ignore
    }
    return
  }
  const type = String(obj.type || '').toLowerCase()
  if (type === 'path') {
    obj.set({ stroke: hex })
    return
  }
  if (type === 'triangle') {
    obj.set({ fill: hex, stroke: hex })
    return
  }
  obj.set({ stroke: hex })
  if (type === 'ellipse' || type === 'rect') {
    // shapes are outline-only; make sure a stray fill doesn't survive
    if (obj.fill && obj.fill !== 'transparent') obj.set({ fill: null })
  }
}

function resizeObjectWidth(obj, width) {
  if (!obj || isTextObj(obj)) return false
  if (isGroupObj(obj)) {
    let any = false
    obj.getObjects().forEach((child) => {
      if (resizeObjectWidth(child, width)) any = true
    })
    try {
      obj.setCoords()
    } catch {
      // ignore
    }
    return any
  }
  const type = String(obj.type || '').toLowerCase()
  if (type === 'path') {
    obj.set({ strokeWidth: width })
    return true
  }
  if (type === 'triangle') {
    obj.set({ strokeWidth: Math.max(1, width * 0.35) })
    return true
  }
  obj.set({ strokeWidth: width })
  return true
}

function normalizeLoadedObject(obj) {
  if (!obj || isActiveSelectionObj(obj)) return
  try {
    if (isGroupObj(obj)) {
      obj.set({ objectCaching: false, ...CONTROL_STYLE })
      obj.setCoords && obj.setCoords()
      return
    }
    const base = {
      objectCaching: false,
      selectable: true,
      evented: true,
      hasControls: true,
      hasBorders: true,
      lockMovementX: false,
      lockMovementY: false,
      ...CONTROL_STYLE,
    }
    if (isTextObj(obj)) {
      base.editable = true
      if (!obj.fontFamily) base.fontFamily = FONT_FAMILY
      if (!Number(obj.fontSize)) base.fontSize = 24
    } else {
      base.strokeUniform = true
    }
    obj.set(base)
    obj.setCoords && obj.setCoords()
  } catch (err) {
    console.warn('[annotator] normalize object failed', err)
  }
}

function normalizeCanvasObjects(canvas) {
  if (!canvas) return
  const walk = (list) => {
    for (const obj of list || []) {
      if (!obj) continue
      normalizeLoadedObject(obj)
      if (isGroupObj(obj)) walk(obj.getObjects())
    }
  }
  try {
    walk(canvas.getObjects())
  } catch (err) {
    console.warn('[annotator] normalize canvas failed', err)
  }
}

function forEachObjectDeep(canvas, fn) {
  if (!canvas) return
  const walk = (list) => {
    for (const obj of list || []) {
      if (!obj) continue
      fn(obj)
      if (isGroupObj(obj)) walk(obj.getObjects())
    }
  }
  try {
    walk(canvas.getObjects())
  } catch {
    // ignore
  }
}

function collectActiveTargets(canvas) {
  if (!canvas) return []
  try {
    const active = canvas.getActiveObject()
    if (!active) return []
    if (isActiveSelectionObj(active)) return active.getObjects().filter(Boolean)
    return [active]
  } catch {
    return []
  }
}

function selectionDescription(sel) {
  if (!sel) return ''
  const parts = []
  if (sel.hasText && sel.hasWidth) parts.push('文字与图形')
  else if (sel.hasText) parts.push('文字')
  else if (sel.hasWidth) parts.push('图形 / 笔迹')
  const mixed = []
  if (sel.count > 1 && sel.color == null) mixed.push('颜色')
  if (sel.count > 1 && sel.hasWidth && sel.width == null) mixed.push('线宽')
  if (sel.count > 1 && sel.hasText && sel.fontSize == null) mixed.push('字号')
  let text = parts.join(' · ') || '对象'
  if (mixed.length) text += ` · 混合${mixed.join('/')}`
  return text + '，可改颜色' + (sel.hasWidth ? '、线宽' : '') + (sel.hasText ? '、字号' : '') + '。'
}

function ensureAnnotatorStyle() {
  if (typeof document === 'undefined' || !document.head) return
  // Update in place when the element already exists: on a client HMR reload /
  // plugin re-enable the old <style> survives in <head>, and returning early
  // would keep a stale stylesheet forever.
  let style = document.getElementById(STYLE_ID)
  if (!style) {
    style = document.createElement('style')
    style.id = STYLE_ID
    document.head.appendChild(style)
  }
  if (style.textContent !== annotatorCss) style.textContent = annotatorCss
}

// ---------------------------------------------------------------------------
// ImageAnnotator wrapper: open gate + style injection + portal + remount key
// ---------------------------------------------------------------------------

export function ImageAnnotator(props) {
  const open = props.open !== false
  const imageSrc = props.imageSrc || ''
  const annotation = props.annotation
  const annotationKey = annotationSignature(annotation)

  // Ensure the stylesheet is present before first paint (idempotent, once per document).
  useLayoutEffect(() => {
    if (open) ensureAnnotatorStyle()
  }, [open])
  useEffect(() => {
    if (open) ensureAnnotatorStyle()
  }, [open])

  if (!open) return null
  if (typeof document === 'undefined' || !document.body) return null

  // Rendered in place (inside the notes panel) — the overlay is scoped to the
  // panel and floats above the editor content with a frosted-glass veil.
  const remountKey = String(imageSrc) + '::' + annotationKey
  return <AnnotatorModal key={remountKey} {...props} open={open} />
}

// ---------------------------------------------------------------------------
// AnnotatorModal
// ---------------------------------------------------------------------------

function AnnotatorModal(props) {
  const {
    imageSrc = '',
    annotation = null,
    title = '',
    busy: busyProp = false,
    onSave,
    onCancel,
    onRestoreOriginal,
    onError,
  } = props

  // ---- DOM / Fabric refs -------------------------------------------------
  const hostRef = useRef(null) // viewport (clipping box, wheel/pointer host)
  const canvasHostRef = useRef(null) // Fabric container mount
  const imgRef = useRef(null) // base <img>
  const canvasRef = useRef(null) // fabric.Canvas
  const apiRef = useRef({}) // latest closures for native/Fabric listeners
  const propsRef = useRef({})
  propsRef.current = { onSave, onCancel, onRestoreOriginal, onError, busy: !!busyProp }
  const annotationRef = useRef(annotation)
  annotationRef.current = annotation

  // ---- lifecycle / guards ------------------------------------------------
  const mountedRef = useRef(true)
  const disposingRef = useRef(false)
  const readyRef = useRef(false)
  const applyingRef = useRef(false)
  const savingRef = useRef(false)
  const restoringRef = useRef(false)
  const nativeStrokeRef = useRef(false)

  // ---- mutable editor state (kept in refs so native handlers stay fresh) --
  const toolRef = useRef('select')
  const colorRef = useRef('#3b82f6')
  const lineWidthRef = useRef(4)
  const fontSizeRef = useRef(24)
  const spaceRef = useRef(false)
  const editingRef = useRef(null) // {obj, isNew, selectAfter}
  const pendingEmptyRef = useRef(null) // empty IText whose removal is deferred one microtask
  const gestureRef = useRef(null) // shape | pan | eraser gesture
  const historyRef = useRef({ stack: [], index: -1, lock: 0 })
  const sceneRef = useRef({ w: 1, h: 1 })
  const viewRef = useRef({ zoom: 1, panX: 0, panY: 0 })
  const fitModeRef = useRef(true)
  const hostSizeRef = useRef({ w: 0, h: 0 })
  const lastCanvasSizeRef = useRef({ w: 0, h: 0 })
  const hostReadyRef = useRef(false)
  const noticeTimerRef = useRef(null)
  const roRef = useRef(null)
  const phaseRef = useRef('loading')
  const dimsRef = useRef(null)

  // ---- React state (drives the UI) ---------------------------------------
  const [tool, setTool] = useState('pen')
  const [shapeChoice, setShapeChoice] = useState('rect')
  const [shapeOpen, setShapeOpen] = useState(false)
  const shapeWrapRef = useRef(null)
  const shapeOpenRef = useRef(false)
  shapeOpenRef.current = shapeOpen
  const [color, setColor] = useState('#3b82f6')
  const [lineWidth, setLineWidth] = useState(4)
  const [fontSize, setFontSize] = useState(24)
  const [phase, setPhase] = useState('loading') // loading | ready | error
  const [imageError, setImageError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [zoomPct, setZoomPct] = useState(100)
  const [fitActive, setFitActive] = useState(true)
  const [historyUi, setHistoryUi] = useState({ canUndo: false, canRedo: false })
  const [objectCount, setObjectCount] = useState(0)
  const [selection, setSelection] = useState(null)
  const [saving, setSaving] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [applying, setApplying] = useState(false)
  const [spaceDown, setSpaceDown] = useState(false)
  const [dims, setDims] = useState(null) // {w,h} natural size of base image
  const [hostReady, setHostReady] = useState(false)
  const [hostSize, setHostSize] = useState({ w: 0, h: 0 })
  const [retryKey, setRetryKey] = useState(0)

  // Sync simple refs that must be visible synchronously inside handlers.
  toolRef.current = tool
  colorRef.current = color
  lineWidthRef.current = lineWidth
  fontSizeRef.current = fontSize
  phaseRef.current = phase
  dimsRef.current = dims

  const uiBusy = !!(busyProp || saving || restoring)
  const busyRef = useRef(false)
  busyRef.current = !!(busyProp || saving || restoring || applying || savingRef.current || restoringRef.current || applyingRef.current)
  const ready = phase === 'ready'
  const canEdit = ready && !uiBusy && !applying
  const hasRestore = typeof onRestoreOriginal === 'function'
  const activeTool = TOOL_MAP[tool] || TOOLS[0]
  const isCustomColor = !PALETTE.some((c) => c.value === color.toLowerCase())

  const activeShapeId = SHAPE_ORDER.includes(tool) ? tool : shapeChoice
  const activeShape = SHAPE_META[activeShapeId] || SHAPE_META.rect

  // Close the shape picker on an outside pointer press.
  useEffect(() => {
    if (!shapeOpen) return undefined
    const onOutside = (e) => {
      if (shapeWrapRef.current && !shapeWrapRef.current.contains(e.target)) setShapeOpen(false)
    }
    document.addEventListener('pointerdown', onOutside, true)
    return () => document.removeEventListener('pointerdown', onOutside, true)
  }, [shapeOpen])

  // Keep the picker in sync with keyboard tool shortcuts and other tool picks.
  useEffect(() => {
    if (SHAPE_ORDER.includes(tool)) setShapeChoice(tool)
    else if (shapeOpenRef.current) setShapeOpen(false)
  }, [tool])

  // -------------------------------------------------------------------------
  // UI helpers
  // -------------------------------------------------------------------------

  function showNotice(text) {
    setNotice(String(text || ''))
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null
      if (mountedRef.current) setNotice('')
    }, 2800)
  }

  function notifyError(message) {
    try {
      const fn = propsRef.current.onError
      if (typeof fn === 'function') fn(message)
    } catch (err) {
      console.warn('[annotator] onError callback failed', err)
    }
  }

  function showError(message, opts) {
    const msg = String(message || '操作失败')
    setError(msg)
    if (!opts || opts.report !== false) notifyError(msg)
  }

  function clearError() {
    setError('')
  }

  function setFitMode(on) {
    fitModeRef.current = !!on
    setFitActive((prev) => (prev === !!on ? prev : !!on))
  }

  function refreshHistoryUi() {
    const h = historyRef.current
    const next = {
      canUndo: h.index > 0,
      canRedo: h.index >= 0 && h.index < h.stack.length - 1,
    }
    setHistoryUi((prev) => (prev.canUndo === next.canUndo && prev.canRedo === next.canRedo ? prev : next))
  }

  function refreshObjectUi() {
    const c = canvasRef.current
    const count = c ? c.getObjects().length : 0
    setObjectCount((prev) => (prev === count ? prev : count))
  }

  function syncSelection() {
    if (disposingRef.current) return
    const c = canvasRef.current
    let info = null
    if (c) {
      const targets = collectActiveTargets(c)
      if (targets.length) {
        const styles = targets.map(describeObject).filter(Boolean)
        if (styles.length) {
          const colors = styles.map((s) => s.color).filter(Boolean)
          const widths = styles.map((s) => s.width).filter((v) => v != null)
          const fonts = styles.map((s) => s.fontSize).filter((v) => v != null)
          info = {
            count: targets.length,
            color: colors.length && colors.every((x) => x === colors[0]) ? colors[0] : null,
            width: widths.length && widths.every((x) => x === widths[0]) ? widths[0] : null,
            fontSize: fonts.length && fonts.every((x) => x === fonts[0]) ? fonts[0] : null,
            hasWidth: styles.some((s) => s.hasWidth),
            hasText: styles.some((s) => s.hasText),
          }
        } else {
          info = { count: targets.length, color: null, width: null, fontSize: null, hasWidth: false, hasText: false }
        }
      }
    }
    setSelection((prev) => {
      if (prev === null && info === null) return prev
      if (prev && info && JSON.stringify(prev) === JSON.stringify(info)) return prev
      return info
    })
    // Adopt homogeneous styles as the new defaults so property edits feel natural.
    if (info) {
      if (info.color && /^#[0-9a-f]{6}$/i.test(info.color) && info.color !== colorRef.current) {
        colorRef.current = info.color
        setColor(info.color)
      }
      if (info.width && WIDTHS.some((w) => w.value === info.width) && info.width !== lineWidthRef.current) {
        lineWidthRef.current = info.width
        setLineWidth(info.width)
      }
      if (info.fontSize && FONT_SIZES.some((f) => f.value === info.fontSize) && info.fontSize !== fontSizeRef.current) {
        fontSizeRef.current = info.fontSize
        setFontSize(info.fontSize)
      }
    }
  }

  // -------------------------------------------------------------------------
  // Viewport: view transform, zoom, pan, resize
  // -------------------------------------------------------------------------

  function clampPan(panX, panY, zoom) {
    const s = sceneRef.current
    const host = hostSizeRef.current
    const sw = s.w * zoom
    const sh = s.h * zoom
    const cw = host.w || 800
    const ch = host.h || 600
    const contactX = Math.min(60, Math.max(24, sw * 0.3))
    const contactY = Math.min(60, Math.max(24, sh * 0.3))
    return {
      panX: clamp(panX, contactX - sw, cw - contactX),
      panY: clamp(panY, contactY - sh, ch - contactY),
    }
  }

  /** Apply a view (zoom/pan) to both the base <img> and the Fabric viewport. */
  function applyViewToDom(next, canvasArg) {
    const s = sceneRef.current
    const zoom = clamp(Number(next.zoom) || 1, ZOOM_MIN, ZOOM_MAX)
    const clamped = clampPan(Number(next.panX) || 0, Number(next.panY) || 0, zoom)
    const v = { zoom, panX: clamped.panX, panY: clamped.panY }
    viewRef.current = v
    const pct = Math.round(zoom * 100)
    setZoomPct((prev) => (prev === pct ? prev : pct))
    const img = imgRef.current
    if (img) {
      img.style.width = Math.max(1, s.w * zoom) + 'px'
      img.style.height = Math.max(1, s.h * zoom) + 'px'
      img.style.left = v.panX + 'px'
      img.style.top = v.panY + 'px'
    }
    const c = canvasArg || canvasRef.current
    if (c) {
      try {
        c.setViewportTransform([v.zoom, 0, 0, v.zoom, v.panX, v.panY])
      } catch (err) {
        console.warn('[annotator] setViewportTransform failed', err)
      }
    }
    // Clip the annotation layer to the image itself. Everything visible while
    // editing therefore exists inside the saved/exported image; the opaque
    // pasteboard around it no longer accepts or hides annotation pixels.
    const layerEl = canvasHostRef.current
    if (layerEl) {
      const host = hostSizeRef.current
      const hw = Number(host && host.w) || 0
      const hh = Number(host && host.h) || 0
      if (hw > 0 && hh > 0) {
        const clipTop = Math.max(0, Math.min(hh, v.panY))
        const clipLeft = Math.max(0, Math.min(hw, v.panX))
        const clipRight = Math.max(0, Math.min(hw, hw - (v.panX + s.w * zoom)))
        const clipBottom = Math.max(0, Math.min(hh, hh - (v.panY + s.h * zoom)))
        const clip = `inset(${clipTop}px ${clipRight}px ${clipBottom}px ${clipLeft}px)`
        layerEl.style.clipPath = clip
        layerEl.style.webkitClipPath = clip
      }
    }
    return v
  }

  function zoomTo(nextZoom, anchor, opts) {
    if (!readyRef.current || !canvasRef.current) return
    const v = viewRef.current
    const host = hostSizeRef.current
    const z = clamp(nextZoom, ZOOM_MIN, ZOOM_MAX)
    const a = anchor || { x: (host.w || 0) / 2, y: (host.h || 0) / 2 }
    const ratio = z / v.zoom
    const panX = a.x - (a.x - v.panX) * ratio
    const panY = a.y - (a.y - v.panY) * ratio
    setFitMode(!!(opts && opts.fit))
    applyViewToDom({ zoom: z, panX, panY })
  }

  function fitView() {
    if (!readyRef.current) return
    const s = sceneRef.current
    const host = hostSizeRef.current
    if (!host.w || !host.h) return
    const pad = padFor(host.w, host.h)
    const foot = footReserveFor(host.w)
    const areaW = Math.max(1, host.w - pad * 2)
    const areaH = Math.max(1, host.h - foot - pad * 2)
    const z = clamp(Math.min(areaW / s.w, areaH / s.h), 0.02, ZOOM_MAX)
    const panX = pad + (areaW - s.w * z) / 2
    const panY = pad + (areaH - s.h * z) / 2
    setFitMode(true)
    applyViewToDom({ zoom: z, panX, panY })
  }

  function zoomStep(factor) {
    if (!readyRef.current) return
    const host = hostSizeRef.current
    zoomTo(viewRef.current.zoom * factor, { x: host.w / 2, y: host.h / 2 }, { fit: false })
  }

  function setZoom100() {
    if (!readyRef.current) return
    const host = hostSizeRef.current
    zoomTo(1, { x: host.w / 2, y: host.h / 2 }, { fit: false })
  }

  function applyHostResize() {
    const c = canvasRef.current
    if (!c || phaseRef.current !== 'ready') return
    const { w, h } = hostSizeRef.current
    if (w < 10 || h < 10) return
    const prev = lastCanvasSizeRef.current
    if (prev.w === w && prev.h === h) return
    lastCanvasSizeRef.current = { w, h }
    try {
      c.setDimensions({ width: w, height: h })
    } catch (err) {
      console.warn('[annotator] setDimensions failed', err)
    }
    if (fitModeRef.current) {
      fitView()
    } else {
      const v = viewRef.current
      const cx = (prev.w / 2 - v.panX) / v.zoom
      const cy = (prev.h / 2 - v.panY) / v.zoom
      applyViewToDom({ zoom: v.zoom, panX: w / 2 - cx * v.zoom, panY: h / 2 - cy * v.zoom })
    }
  }

  // -------------------------------------------------------------------------
  // Cursor + tool mode
  // -------------------------------------------------------------------------

  function cursorFor(toolId, space) {
    if (space) return 'grab'
    switch (toolId) {
      case 'select':
        return 'default'
      case 'text':
        return 'text'
      case 'pen':
        return PEN_CURSOR
      case 'eraser':
        return ERASER_CURSOR
      default:
        return 'crosshair'
    }
  }

  function applyCursor() {
    const c = canvasRef.current
    const cur = cursorFor(toolRef.current, spaceRef.current)
    const host = hostRef.current
    if (host) host.style.cursor = cur
    if (!c) return
    try {
      c.defaultCursor = cur
      c.hoverCursor = toolRef.current === 'select' && !spaceRef.current ? 'move' : cur
      c.moveCursor = cur
      c.freeDrawingCursor = cur
      if (c.upperCanvasEl) c.upperCanvasEl.style.cursor = cur
    } catch {
      // ignore
    }
  }

  function configureBrush(c, toolId, hex, width) {
    if (toolId !== 'pen') return null
    let brush = c.freeDrawingBrush
    if (!(brush instanceof BoundedPencilBrush)) {
      brush = new BoundedPencilBrush(c)
      c.freeDrawingBrush = brush
    }
    const s = sceneRef.current
    brush.bounds = { w: Math.max(1, Number(s && s.w) || 1), h: Math.max(1, Number(s && s.h) || 1) }
    brush.color = hex
    brush.width = Math.max(1, Number(width))
    brush.strokeLineCap = 'round'
    brush.strokeLineJoin = 'round'
    brush.decimate = 0.6
    return brush
  }

  function syncBrushIfNeeded() {
    const c = canvasRef.current
    if (!c) return
    const t = toolRef.current
    if (t !== 'pen') return
    configureBrush(c, t, colorRef.current, lineWidthRef.current)
  }

  function applyToolConfig(c, toolId, hex, width) {
    if (!c) return
    const drawMode = toolId === 'pen'
    try {
      c.isDrawingMode = drawMode
      c.selection = toolId === 'select'
      if (toolId !== 'select') {
        try {
          c.discardActiveObject()
        } catch {
          // ignore
        }
      }
      if (drawMode) configureBrush(c, toolId, hex, width)
      c.requestRenderAll()
    } catch (err) {
      console.warn('[annotator] apply tool config failed', err)
    }
  }

  // -------------------------------------------------------------------------
  // History (snapshot stack of canvas.toJSON())
  // -------------------------------------------------------------------------

  function record() {
    const c = canvasRef.current
    if (!c || !readyRef.current || disposingRef.current) return
    if (historyRef.current.lock > 0) return
    let snap
    try {
      snap = JSON.stringify(c.toJSON())
    } catch (err) {
      console.warn('[annotator] snapshot failed', err)
      return
    }
    const h = historyRef.current
    if (h.index >= 0 && h.stack[h.index] === snap) {
      refreshHistoryUi()
      return
    }
    const next = h.stack.slice(0, h.index + 1)
    next.push(snap)
    while (next.length > HISTORY_LIMIT) next.shift()
    h.stack = next
    h.index = next.length - 1
    refreshHistoryUi()
  }

  async function applyHistoryIndex(index) {
    const c = canvasRef.current
    const h = historyRef.current
    if (!c || applyingRef.current || readyRef.current === false) return
    if (busyRef.current && !applyingRef.current) return
    if (index < 0 || index >= h.stack.length || index === h.index) return
    const prevIndex = h.index
    applyingRef.current = true
    setApplying(true)
    h.index = index
    h.lock++
    refreshHistoryUi()
    try {
      const data = JSON.parse(h.stack[index])
      await c.loadFromJSON(data)
      if (canvasRef.current !== c || disposingRef.current) return
      normalizeCanvasObjects(c)
      try {
        c.discardActiveObject()
      } catch {
        // ignore
      }
      if (gestureRef.current) {
        const g = gestureRef.current
        gestureRef.current = null
        if (g && typeof g.detach === 'function') {
          try {
            g.detach()
          } catch {
            // ignore
          }
        }
      }
      applyToolConfig(c, toolRef.current, colorRef.current, lineWidthRef.current)
      applyViewToDom(viewRef.current, c)
      c.requestRenderAll()
      syncSelection()
      refreshObjectUi()
    } catch (err) {
      console.error('[annotator] history apply failed', err)
      h.index = prevIndex
      showError('撤销/重做失败，已保留当前画布，请重试')
    } finally {
      h.lock = Math.max(0, h.lock - 1)
      applyingRef.current = false
      if (mountedRef.current) setApplying(false)
      refreshHistoryUi()
    }
  }

  function undo() {
    if (busyRef.current || applyingRef.current || gestureRef.current || nativeStrokeRef.current) return
    if (editingRef.current) finishEditing()
    const h = historyRef.current
    if (h.index <= 0) {
      refreshHistoryUi()
      return
    }
    clearError()
    applyHistoryIndex(h.index - 1)
  }

  function redo() {
    if (busyRef.current || applyingRef.current || gestureRef.current || nativeStrokeRef.current) return
    if (editingRef.current) finishEditing()
    const h = historyRef.current
    if (h.index < 0 || h.index >= h.stack.length - 1) {
      refreshHistoryUi()
      return
    }
    clearError()
    applyHistoryIndex(h.index + 1)
  }

  // -------------------------------------------------------------------------
  // Text editing
  // -------------------------------------------------------------------------

  function findTextAt(point) {
    const c = canvasRef.current
    if (!c) return null
    const objs = c.getObjects()
    const tol = 7
    for (let i = objs.length - 1; i >= 0; i--) {
      const o = objs[i]
      if (!o || !isTextObj(o) || o.visible === false) continue
      try {
        const probes = [
          [point.x, point.y],
          [point.x + tol, point.y],
          [point.x - tol, point.y],
          [point.x, point.y + tol],
          [point.x, point.y - tol],
        ]
        if (probes.some(([x, y]) => o.containsPoint(new Point(x, y)))) return o
      } catch {
        // ignore
      }
    }
    return null
  }

  function createTextAt(point, opts) {
    const c = canvasRef.current
    if (!c || !readyRef.current || busyRef.current) return null
    const options = opts || {}
    const size = fontSizeRef.current || 24
    const hex = colorRef.current || '#3b82f6'
    const s = sceneRef.current
    const left = clamp(point.x, 2, Math.max(2, s.w - 16))
    const top = clamp(point.y - size * 0.55, 2, Math.max(2, s.h - size))
    const text = new IText('', {
      left,
      top,
      fontFamily: FONT_FAMILY,
      fontSize: size,
      fontWeight: 500,
      fontStyle: 'normal',
      fill: hex,
      editable: true,
      splitByGrapheme: true,
      lineHeight: 1.25,
      padding: 4,
      objectCaching: false,
      cursorColor: hex,
      selectionColor: 'rgba(107, 155, 255, 0.35)',
      editingBorderColor: 'rgba(125, 170, 255, 0.9)',
      ...CONTROL_STYLE,
    })
    // Hold the history lock across add + edit, so the empty placeholder
    // never lands in the undo stack; released when the text commits/empties.
    const h = historyRef.current
    h.lock++
    try {
      c.add(text)
      text.setCoords()
    } catch (err) {
      h.lock = Math.max(0, h.lock - 1)
      console.error('[annotator] add text failed', err)
      try {
        c.remove(text)
      } catch {
        // ignore
      }
      return null
    }
    const started = beginTextEdit(text, {
      isNew: true,
      lockHeld: true,
      selectAfter: !!options.selectAfter,
    })
    if (!started) return null
    return text
  }

  function beginTextEdit(obj, opts) {
    const c = canvasRef.current
    const { isNew = false, selectAfter = false, lockHeld = false } = opts || {}
    const releaseNewLock = () => {
      if (isNew) historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
    }
    if (!c || !obj || !readyRef.current || busyRef.current) {
      if (lockHeld && isNew) {
        releaseNewLock()
        try {
          if (c && c.getObjects().includes(obj)) c.remove(obj)
        } catch {
          // ignore
        }
      }
      return false
    }
    if (editingRef.current) {
      if (editingRef.current.obj === obj) return false
      finishEditing()
    }
    try {
      if (isNew && !lockHeld) historyRef.current.lock++
      editingRef.current = { obj, isNew, selectAfter }
      try {
        c.setActiveObject(obj)
      } catch {
        // ignore
      }
      obj.enterEditing()
      const len = isNew ? 0 : String(obj.text || '').length
      try {
        obj.selectionStart = len
        obj.selectionEnd = len
        if (typeof obj._updateTextarea === 'function') obj._updateTextarea()
        if (obj.hiddenTextarea) obj.hiddenTextarea.focus()
      } catch {
        // ignore
      }
      setSelection(null)
      c.requestRenderAll()
      return true
    } catch (err) {
      console.error('[annotator] enter text edit failed', err)
      editingRef.current = null
      if (isNew) {
        releaseNewLock()
        try {
          if (c.getObjects().includes(obj)) c.remove(obj)
        } catch {
          // ignore
        }
      }
      showError('无法进入文字编辑，请重试')
      return false
    }
  }

  function finishEditing() {
    const ed = editingRef.current
    if (!ed) return
    try {
      if (ed.obj && ed.obj.isEditing) ed.obj.exitEditing()
    } catch (err) {
      console.warn('[annotator] exitEditing failed', err)
    }
    // Safety net if Fabric never fired text:editing:exited synchronously.
    if (editingRef.current === ed) {
      editingRef.current = null
      const c = canvasRef.current
      if (ed.isNew) historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
      if (c && ed.obj) {
        const empty = !String(ed.obj.text || '').trim()
        if (empty) {
          historyRef.current.lock++
          try {
            if (c.getObjects().includes(ed.obj)) c.remove(ed.obj)
          } catch {
            // ignore
          } finally {
            historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
          }
          try {
            c.discardActiveObject()
          } catch {
            // ignore
          }
          record()
        } else {
          try {
            c.discardActiveObject()
          } catch {
            // ignore
          }
          record()
        }
        c.requestRenderAll()
      }
      syncSelection()
      refreshObjectUi()
    }
  }

  function finalizeEmptyText(target, c) {
    if (pendingEmptyRef.current === target) pendingEmptyRef.current = null
    if (disposingRef.current || canvasRef.current !== c) return
    try {
      if (c.getObjects().includes(target)) {
        historyRef.current.lock++
        try {
          c.remove(target)
        } finally {
          historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
        }
      }
      try {
        c.discardActiveObject()
      } catch {
        // ignore
      }
      c.requestRenderAll()
    } catch (err) {
      console.warn('[annotator] remove empty text failed', err)
    }
    record()
    syncSelection()
    refreshObjectUi()
    refreshHistoryUi()
  }

  function handleTextEditingEntered(opt) {
    // Fabric's IText starts editing on its own when an already-selected text is
    // clicked (mouseup handler). Keep our editing state in sync so Esc/Enter,
    // save/cancel and the hint/shortcut guards behave like beginTextEdit's path.
    const obj = opt && opt.target
    if (!obj || disposingRef.current) return
    const c = canvasRef.current
    if (!c) return
    const ed = editingRef.current
    if (!ed || ed.obj !== obj) {
      editingRef.current = { obj, isNew: false, selectAfter: false, pendingEmpty: null }
    }
    setSelection(null)
    applyCursor()
    c.requestRenderAll()
  }

  function handleTextEditingExited(opt) {
    const target = opt && opt.target
    const ed = editingRef.current
    if (disposingRef.current) {
      editingRef.current = null
      if (ed && ed.isNew) historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
      return
    }
    if (!ed || !target || ed.obj !== target) return
    editingRef.current = null
    const c = canvasRef.current
    if (!c) {
      if (ed.isNew) historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
      return
    }
    const raw = String(target.text || '')
    const isEmpty = raw.trim() === ''
    try {
      if (isEmpty) {
        // Fabric's exitEditing fires 'editing:exited' -> (if changed) object:modified ->
        // 'text:editing:exited' -> (if changed) canvas 'object:modified'. Removing the
        // object synchronously inside 'text:editing:exited' clears target.canvas and makes
        // the following this.canvas.fire('object:modified') throw, so defer by one microtask.
        pendingEmptyRef.current = target
        if (ed.isNew) historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
        try {
          c.discardActiveObject()
        } catch {
          // ignore
        }
        c.requestRenderAll()
        Promise.resolve().then(() => finalizeEmptyText(target, c))
      } else if (ed.isNew) {
        historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
        if (toolRef.current === 'select') {
          try {
            c.setActiveObject(target)
          } catch {
            // ignore
          }
        } else {
          try {
            c.discardActiveObject()
          } catch {
            // ignore
          }
        }
        record()
        c.requestRenderAll()
      } else {
        if (toolRef.current === 'text') {
          try {
            c.discardActiveObject()
          } catch {
            // ignore
          }
        }
        record()
        c.requestRenderAll()
      }
    } catch (err) {
      console.warn('[annotator] text exit bookkeeping failed', err)
      historyRef.current.lock = 0
    }
    syncSelection()
    refreshObjectUi()
    refreshHistoryUi()
  }

  // -------------------------------------------------------------------------
  // Object mutations
  // -------------------------------------------------------------------------

  function deleteSelected() {
    if (busyRef.current || applyingRef.current) return false
    const c = canvasRef.current
    if (!c) return false
    if (editingRef.current) finishEditing()
    const active = c.getActiveObject()
    if (!active) return false
    const objs = isActiveSelectionObj(active) ? active.getObjects().slice() : [active]
    if (!objs.length) return false
    historyRef.current.lock++
    try {
      try {
        c.discardActiveObject()
      } catch {
        // ignore
      }
      c.remove(...objs)
      c.requestRenderAll()
    } catch (err) {
      console.warn('[annotator] delete failed', err)
    } finally {
      historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
    }
    record()
    refreshObjectUi()
    syncSelection()
    return true
  }

  function deselect() {
    if (busyRef.current) return
    const c = canvasRef.current
    if (!c) return
    try {
      c.discardActiveObject()
      c.requestRenderAll()
    } catch {
      // ignore
    }
    syncSelection()
  }

  function clearAll() {
    if (busyRef.current || applyingRef.current || gestureRef.current) return
    const c = canvasRef.current
    if (!c || !readyRef.current) return
    if (editingRef.current) finishEditing()
    const objs = c.getObjects()
    if (!objs.length) return
    clearError()
    historyRef.current.lock++
    try {
      try {
        c.discardActiveObject()
      } catch {
        // ignore
      }
      c.remove(...objs)
      c.requestRenderAll()
    } catch (err) {
      console.warn('[annotator] clear failed', err)
    } finally {
      historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
    }
    record()
    refreshObjectUi()
    syncSelection()
    showNotice('已清空全部标注，可撤销')
  }

  function selectTool(next) {
    if (!TOOL_MAP[next] || busyRef.current || applyingRef.current) return
    if (gestureRef.current || nativeStrokeRef.current) return
    if (editingRef.current) finishEditing()
    if (next === toolRef.current) {
      applyCursor()
      return
    }
    clearError()
    toolRef.current = next
    setTool(next)
    const c = canvasRef.current
    if (c && readyRef.current) applyToolConfig(c, next, colorRef.current, lineWidthRef.current)
    applyCursor()
  }

  function applyColor(nextColor) {
    if (!nextColor || busyRef.current || applyingRef.current) return
    const hex = toHexColor(nextColor)
    colorRef.current = hex
    setColor(hex)
    const c = canvasRef.current
    if (!c || !readyRef.current) return
    if (toolRef.current === 'pen') syncBrushIfNeeded()
    const targets = []
    if (editingRef.current && editingRef.current.obj) targets.push(editingRef.current.obj)
    const active = c.getActiveObject()
    if (active) {
      if (isActiveSelectionObj(active)) {
        active.getObjects().forEach((o) => targets.push(o))
      } else {
        targets.push(active)
      }
    }
    const uniq = Array.from(new Set(targets)).filter(Boolean)
    if (!uniq.length) return
    uniq.forEach((obj) => recolorObject(obj, hex))
    try {
      if (active && typeof active.setCoords === 'function') active.setCoords()
    } catch {
      // ignore
    }
    c.requestRenderAll()
    if (editingRef.current && editingRef.current.obj && editingRef.current.obj.hiddenTextarea) {
      try {
        editingRef.current.obj.hiddenTextarea.focus()
      } catch {
        // ignore
      }
    }
    syncSelection()
    record()
  }

  function applyWidth(nextWidth) {
    const value = Number(nextWidth)
    if (!Number.isFinite(value) || value <= 0 || busyRef.current || applyingRef.current) return
    lineWidthRef.current = value
    setLineWidth(value)
    const c = canvasRef.current
    if (!c || !readyRef.current) return
    if (toolRef.current === 'pen') syncBrushIfNeeded()
    const targets = collectActiveTargets(c)
    if (!targets.length) return
    let any = false
    targets.forEach((obj) => {
      if (resizeObjectWidth(obj, value)) any = true
    })
    if (!any) return
    try {
      const active = c.getActiveObject()
      if (active && typeof active.setCoords === 'function') active.setCoords()
    } catch {
      // ignore
    }
    c.requestRenderAll()
    syncSelection()
    record()
  }

  function applyFontSize(nextSize) {
    const value = Number(nextSize)
    if (!Number.isFinite(value) || value <= 0 || busyRef.current || applyingRef.current) return
    fontSizeRef.current = value
    setFontSize(value)
    const c = canvasRef.current
    if (!c || !readyRef.current) return
    const targets = collectActiveTargets(c)
    if (editingRef.current && editingRef.current.obj && !targets.includes(editingRef.current.obj)) {
      targets.push(editingRef.current.obj)
    }
    let any = false
    targets.forEach((obj) => {
      if (!isTextObj(obj)) return
      try {
        obj.set({ fontSize: value })
        if (typeof obj.initDimensions === 'function') obj.initDimensions()
        obj.setCoords()
        any = true
      } catch (err) {
        console.warn('[annotator] font size change failed', err)
      }
    })
    if (!any) return
    c.requestRenderAll()
    if (editingRef.current && editingRef.current.obj && editingRef.current.obj.hiddenTextarea) {
      try {
        editingRef.current.obj.hiddenTextarea.focus()
      } catch {
        // ignore
      }
    }
    syncSelection()
    record()
  }

  // -------------------------------------------------------------------------
  // Save / restore / cancel
  // -------------------------------------------------------------------------

  function ensureBaseImageReady() {
    return new Promise((resolve) => {
      const img = imgRef.current
      if (!img) {
        resolve()
        return
      }
      if (img.complete && img.naturalWidth) {
        if (typeof img.decode === 'function') img.decode().then(resolve, resolve)
        else resolve()
        return
      }
      let done = false
      const finish = () => {
        if (done) return
        done = true
        img.removeEventListener('load', finish)
        img.removeEventListener('error', finish)
        resolve()
      }
      img.addEventListener('load', finish)
      img.addEventListener('error', finish)
      setTimeout(finish, 4000)
    })
  }

  async function composeExport(c, nat) {
    const img = imgRef.current
    if (!img) throw new Error('底图尚未加载完成，请稍后重试')
    const outW = Math.max(1, Math.round(nat.w))
    const outH = Math.max(1, Math.round(nat.h))
    const out = document.createElement('canvas')
    out.width = outW
    out.height = outH
    const ctx = out.getContext('2d')
    if (!ctx) throw new Error('无法创建导出画布')
    ctx.imageSmoothingEnabled = true
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high'
    try {
      ctx.drawImage(img, 0, 0, outW, outH)
    } catch (err) {
      throw new Error('无法绘制底图，请重试')
    }
    let objects = []
    try {
      objects = c.getObjects()
    } catch {
      // ignore
    }
    if (objects.length > 0) {
      const scene = sceneRef.current
      const sw = Math.max(1, scene.w)
      const sh = Math.max(1, scene.h)
      const multiplier = Math.max(outW / sw, outH / sh)
      const prevVpt = (c.viewportTransform || [1, 0, 0, 1, 0, 0]).slice()
      let layer = null
      try {
        c.viewportTransform = [1, 0, 0, 1, 0, 0]
        if (typeof c.calcViewportBoundaries === 'function') c.calcViewportBoundaries()
        // Renders the Fabric objects only (transparent background) at scene*m px.
        layer = c.toCanvasElement(multiplier, { left: 0, top: 0, width: sw, height: sh })
      } catch (err) {
        console.warn('[annotator] layer render failed', err)
        layer = null
      } finally {
        try {
          c.setViewportTransform(prevVpt)
        } catch {
          c.viewportTransform = prevVpt
          c.requestRenderAll()
        }
      }
      if (layer && layer.width && layer.height) {
        ctx.drawImage(layer, 0, 0, layer.width, layer.height, 0, 0, outW, outH)
      }
    }
    let dataUrl
    try {
      dataUrl = out.toDataURL('image/png')
    } catch (err) {
      throw new Error('无法导出 PNG（图片可能来自跨域地址，请先把它保存到笔记后再标注）')
    }
    if (!dataUrl || !dataUrl.startsWith('data:image/png')) throw new Error('导出 PNG 失败')
    return dataUrl
  }

  async function handleSave() {
    if (busyRef.current || savingRef.current || applyingRef.current || phaseRef.current !== 'ready') return
    if (gestureRef.current || nativeStrokeRef.current) return
    const c = canvasRef.current
    const nat = dimsRefFromState()
    if (!c || !nat) return
    savingRef.current = true
    busyRef.current = true
    setSaving(true)
    clearError()
    try {
      if (editingRef.current) finishEditing()
      try {
        c.discardActiveObject()
      } catch {
        // ignore
      }
      await ensureBaseImageReady()
      if (document.fonts && document.fonts.ready) {
        try {
          await document.fonts.ready
        } catch {
          // ignore
        }
      }
      const scene = sceneRef.current
      const annotationOut = {
        version: 1,
        width: Math.max(1, Math.round(scene.w)),
        height: Math.max(1, Math.round(scene.h)),
        imageWidth: Math.max(1, Math.round(nat.w)),
        imageHeight: Math.max(1, Math.round(nat.h)),
        canvas: c.toJSON(),
      }
      const dataUrl = await composeExport(c, nat)
      const bytes = bytesFromDataUrl(dataUrl)
      if (bytes > MAX_EXPORT_BYTES) {
        const mb = (bytes / (1024 * 1024)).toFixed(1)
        showError(`图片过大：导出约 ${mb} MB，超过 12 MB 上限。已保留当前编辑，请压缩原图后再试。`)
        return
      }
      const saveFn = propsRef.current.onSave
      if (typeof saveFn !== 'function') throw new Error('缺少保存回调')
      await saveFn({ dataUrl, annotation: annotationOut })
      if (mountedRef.current) showNotice('标注已保存')
    } catch (err) {
      console.error('[annotator] save failed', err)
      const raw = err && err.message ? String(err.message) : ''
      showError(raw ? `保存失败：${raw}` : '保存失败，请重试')
    } finally {
      savingRef.current = false
      if (mountedRef.current) {
        setSaving(false)
        try {
          applyCursor()
        } catch {
          // ignore
        }
      }
    }
  }

  function dimsRefFromState() {
    const d = dimsRef.current
    if (!d || !d.w || !d.h) return null
    return { w: d.w, h: d.h }
  }

  async function handleRestoreOriginal() {
    const fn = propsRef.current.onRestoreOriginal
    if (typeof fn !== 'function' || busyRef.current || applyingRef.current || gestureRef.current || nativeStrokeRef.current) return
    restoringRef.current = true
    busyRef.current = true
    setRestoring(true)
    clearError()
    try {
      if (editingRef.current) finishEditing()
      await fn()
      if (mountedRef.current) showNotice('已恢复原图')
    } catch (err) {
      console.error('[annotator] restore original failed', err)
      const raw = err && err.message ? String(err.message) : ''
      showError(raw ? `恢复原图失败：${raw}` : '恢复原图失败，请重试')
    } finally {
      restoringRef.current = false
      if (mountedRef.current) setRestoring(false)
    }
  }

  function handleCancel() {
    if (savingRef.current || restoringRef.current || busyRef.current) {
      showNotice('正在保存，请稍候…')
      return
    }
    if (gestureRef.current) {
      if (gestureRef.current.type === 'shape') {
        cancelShapeGesture()
        return
      }
      return
    }
    try {
      if (editingRef.current) finishEditing()
    } catch {
      // ignore
    }
    const fn = propsRef.current.onCancel
    if (typeof fn === 'function') {
      try {
        fn()
      } catch (err) {
        console.error('[annotator] onCancel failed', err)
      }
    }
  }

  // -------------------------------------------------------------------------
  // Shape / pan / eraser gestures
  // -------------------------------------------------------------------------

  function clientToScene(clientX, clientY) {
    const c = canvasRef.current
    const el = c && c.upperCanvasEl
    const rect = el ? el.getBoundingClientRect() : null
    const left = rect ? rect.left : 0
    const top = rect ? rect.top : 0
    const v = viewRef.current
    return { x: (clientX - left - v.panX) / v.zoom, y: (clientY - top - v.panY) / v.zoom }
  }

  function clampScenePoint(p) {
    const s = sceneRef.current
    return { x: clamp(p.x, 0, s.w), y: clamp(p.y, 0, s.h) }
  }

  function attachWindowDragWithCursor(onMove, onEnd) {
    // Same as attachWindowDrag, exposed for gestures defined in this scope.
    return attachWindowDrag(onMove, onEnd)
  }

  function beginPan(e) {
    const c = canvasRef.current
    if (!c) return
    const v = viewRef.current
    const g = {
      type: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      panX: v.panX,
      panY: v.panY,
      zoom: v.zoom,
    }
    gestureRef.current = g
    try {
      if (c.upperCanvasEl) c.upperCanvasEl.style.cursor = 'grabbing'
      if (hostRef.current) hostRef.current.style.cursor = 'grabbing'
    } catch {
      // ignore
    }
    const applyPan = (ev) => {
      if (!ev || typeof ev.clientX !== 'number') return
      setFitMode(false)
      applyViewToDom({ zoom: g.zoom, panX: g.panX + (ev.clientX - g.startX), panY: g.panY + (ev.clientY - g.startY) })
    }
    g.detach = attachWindowDragWithCursor(
      (ev) => {
        if (gestureRef.current !== g) return
        applyPan(ev)
      },
      (ev, cancelled) => {
        if (gestureRef.current !== g) return
        if (!cancelled && ev) applyPan(ev)
        gestureRef.current = null
        applyCursor()
      },
    )
  }

  function arrowGeometry(a, b, width) {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    const headLen = arrowHeadLength(width)
    if (len < 1.5) {
      return { len, headLen, headHalf: Math.max(4, headLen * 0.42), shaftEnd: a, headCenter: a, angle: 0 }
    }
    const ux = dx / len
    const uy = dy / len
    return {
      len,
      headLen,
      headHalf: Math.max(4, headLen * 0.42),
      shaftEnd: { x: b.x - ux * headLen * 0.82, y: b.y - uy * headLen * 0.82 },
      headCenter: { x: b.x - ux * headLen * 0.5, y: b.y - uy * headLen * 0.5 },
      angle: (Math.atan2(dy, dx) * 180) / Math.PI + 90,
    }
  }

  function updateArrowPreview(g, a, b) {
    const geo = arrowGeometry(a, b, g.width)
    g.line.set({ x1: a.x, y1: a.y, x2: geo.shaftEnd.x, y2: geo.shaftEnd.y })
    g.line.setCoords()
    g.tri.set({
      opacity: 1,
      left: geo.headCenter.x,
      top: geo.headCenter.y,
      width: geo.headHalf * 2,
      height: geo.headLen,
      angle: geo.angle,
    })
    g.tri.setCoords()
  }

  function beginShapeGesture(e) {
    const c = canvasRef.current
    if (!c || !readyRef.current || busyRef.current) return
    const raw = clientToScene(e.clientX, e.clientY)
    const s = sceneRef.current
    if (raw.x < -4 || raw.y < -4 || raw.x > s.w + 4 || raw.y > s.h + 4) return
    const start = clampScenePoint(raw)
    const kind = toolRef.current
    const hex = colorRef.current
    const width = lineWidthRef.current
    const g = { type: 'shape', kind, start, color: hex, width, objects: [], moved: false }
    const common = { objectCaching: false, strokeUniform: true, ...CONTROL_STYLE }
    historyRef.current.lock++
    try {
      if (kind === 'rect') {
        g.rect = new Rect({
          left: start.x,
          top: start.y,
          width: 0,
          height: 0,
          fill: null,
          stroke: hex,
          strokeWidth: width,
          strokeLineJoin: 'round',
          strokeLineCap: 'round',
          ...common,
        })
        g.objects = [g.rect]
        c.add(g.rect)
      } else if (kind === 'ellipse') {
        g.ellipse = new Ellipse({
          left: start.x,
          top: start.y,
          rx: 0.01,
          ry: 0.01,
          fill: null,
          stroke: hex,
          strokeWidth: width,
          strokeLineJoin: 'round',
          ...common,
        })
        g.objects = [g.ellipse]
        c.add(g.ellipse)
      } else if (kind === 'line') {
        g.line = new Line([start.x, start.y, start.x, start.y], {
          stroke: hex,
          strokeWidth: width,
          strokeLineCap: 'round',
          strokeLineJoin: 'round',
          fill: null,
          ...common,
        })
        g.objects = [g.line]
        c.add(g.line)
      } else if (kind === 'arrow') {
        g.line = new Line([start.x, start.y, start.x, start.y], {
          stroke: hex,
          strokeWidth: width,
          strokeLineCap: 'round',
          strokeLineJoin: 'round',
          fill: null,
          ...common,
        })
        g.tri = new Triangle({
          left: start.x,
          top: start.y,
          width: 1,
          height: 1,
          originX: 'center',
          originY: 'center',
          angle: 0,
          fill: hex,
          stroke: hex,
          strokeWidth: 1,
          opacity: 0,
          ...common,
        })
        g.objects = [g.line, g.tri]
        c.add(g.line, g.tri)
      } else {
        historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
        return
      }
    } catch (err) {
      historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
      console.error('[annotator] shape init failed', err)
      try {
        if (g.objects.length) c.remove(...g.objects)
      } catch {
        // ignore
      }
      return
    }
    gestureRef.current = g
    g.detach = attachWindowDragWithCursor(
      (ev) => {
        if (gestureRef.current !== g) return
        updateShapeGesture(g, ev)
      },
      (ev, cancelled) => {
        if (gestureRef.current !== g) return
        if (!cancelled && ev && typeof ev.clientX === 'number') updateShapeGesture(g, ev)
        finishShapeGesture(!!cancelled)
      },
    )
    c.requestRenderAll()
  }

  function updateShapeGesture(g, ev) {
    const c = canvasRef.current
    if (!c) return
    const p = clampScenePoint(clientToScene(ev.clientX, ev.clientY))
    const dx = p.x - g.start.x
    const dy = p.y - g.start.y
    if (Math.abs(dx) + Math.abs(dy) > 1.5) g.moved = true
    try {
      if (g.kind === 'rect') {
        g.rect.set({
          left: Math.min(g.start.x, p.x),
          top: Math.min(g.start.y, p.y),
          width: Math.abs(dx),
          height: Math.abs(dy),
        })
        g.rect.setCoords()
      } else if (g.kind === 'ellipse') {
        g.ellipse.set({
          left: Math.min(g.start.x, p.x),
          top: Math.min(g.start.y, p.y),
          rx: Math.max(0.01, Math.abs(dx) / 2),
          ry: Math.max(0.01, Math.abs(dy) / 2),
        })
        g.ellipse.setCoords()
      } else if (g.kind === 'line') {
        g.line.set({ x1: g.start.x, y1: g.start.y, x2: p.x, y2: p.y })
        g.line.setCoords()
      } else if (g.kind === 'arrow') {
        updateArrowPreview(g, g.start, p)
      }
    } catch (err) {
      console.warn('[annotator] shape update failed', err)
    }
    c.requestRenderAll()
  }

  function finishShapeGesture(cancelled) {
    const g = gestureRef.current
    if (!g || g.type !== 'shape') return
    gestureRef.current = null
    try {
      if (g.detach) g.detach()
    } catch {
      // ignore
    }
    const c = canvasRef.current
    let keep = false
    try {
      if (c && !cancelled) {
        if (g.kind === 'rect') keep = g.rect.width >= 3 && g.rect.height >= 3
        else if (g.kind === 'ellipse') keep = g.ellipse.rx * 2 >= 3 && g.ellipse.ry * 2 >= 3
        else if (g.kind === 'line') keep = Math.hypot(g.line.x2 - g.line.x1, g.line.y2 - g.line.y1) >= 4
        else if (g.kind === 'arrow') keep = Math.hypot(g.line.x2 - g.line.x1, g.line.y2 - g.line.y1) >= 8
      }
      if (c) {
        if (keep) {
          if (g.kind === 'arrow') {
            // Take the preview objects off the canvas, wrap them in a Group, then add the group.
            c.remove(g.line, g.tri)
            const group = new Group([g.line, g.tri], {
              ...CONTROL_STYLE,
              objectCaching: false,
              subTargetCheck: false,
              interactive: false,
            })
            group.setCoords()
            c.add(group)
          } else if (g.objects[0]) {
            g.objects[0].setCoords()
          }
          c.requestRenderAll()
        } else {
          c.remove(...g.objects)
          c.requestRenderAll()
        }
      }
    } catch (err) {
      console.error('[annotator] shape finalize failed', err)
      try {
        if (c && g.objects && g.objects.length) c.remove(...g.objects)
      } catch {
        // ignore
      }
      keep = false
      if (c) c.requestRenderAll()
    } finally {
      historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
    }
    if (keep) record()
    refreshObjectUi()
    if (!cancelled) applyCursor()
  }

  function cancelShapeGesture() {
    const g = gestureRef.current
    if (!g || g.type !== 'shape') return
    finishShapeGesture(true)
    applyCursor()
  }

  function beginErase(e) {
    const c = canvasRef.current
    if (!c || !readyRef.current || busyRef.current) return
    const g = { type: 'eraser', removed: 0 }
    gestureRef.current = g
    historyRef.current.lock++
    g.detach = attachWindowDragWithCursor(
      (ev) => {
        if (gestureRef.current !== g) return
        eraseAt(ev, g)
      },
      (ev, cancelled) => {
        if (gestureRef.current !== g) return
        if (!cancelled && ev && typeof ev.clientX === 'number') eraseAt(ev, g)
        finishEraseGesture(g)
      },
    )
    eraseAt(e, g)
  }

  function eraseAt(ev, g) {
    const c = canvasRef.current
    if (!c || !ev || typeof ev.clientX !== 'number') return
    let target = null
    try {
      target = c.findTarget(ev)
    } catch {
      target = null
    }
    if (!target) return
    try {
      c.remove(target)
      g.removed++
      c.requestRenderAll()
    } catch (err) {
      console.warn('[annotator] erase failed', err)
    }
  }

  function finishEraseGesture(g) {
    if (gestureRef.current !== g) return
    gestureRef.current = null
    try {
      if (g.detach) g.detach()
    } catch {
      // ignore
    }
    historyRef.current.lock = Math.max(0, historyRef.current.lock - 1)
    if (g.removed > 0) record()
    refreshObjectUi()
    syncSelection()
    const c = canvasRef.current
    if (c) c.requestRenderAll()
    applyCursor()
  }

  function trackNativeStroke() {
    if (nativeStrokeRef.current) return
    nativeStrokeRef.current = true
    const clear = () => {
      nativeStrokeRef.current = false
      window.removeEventListener('pointerup', clear, true)
      window.removeEventListener('pointercancel', clear, true)
    }
    window.addEventListener('pointerup', clear, true)
    window.addEventListener('pointercancel', clear, true)
  }

  // -------------------------------------------------------------------------
  // Host pointer handling (capture): pan / shapes / text / eraser
  // -------------------------------------------------------------------------

  function handleHostPointerDown(e) {
    const t = e.target
    // Only start canvas gestures when the pointer is really over the Fabric stage.
    if (!t || typeof t.closest !== 'function' || !t.closest('.canvas-container')) return
    if (!readyRef.current) return
    const panning = e.button === 1 || (e.button === 0 && spaceRef.current)
    if (panning) {
      if (gestureRef.current) return
      e.preventDefault()
      e.stopPropagation()
      beginPan(e)
      return
    }
    if (e.button !== 0) return
    if (busyRef.current || applyingRef.current) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (gestureRef.current) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    const activeToolId = toolRef.current
    if (activeToolId === 'select') return // Fabric handles selection / transforms
    if (activeToolId === 'pen') {
      trackNativeStroke()
      return // Fabric's drawing mode must receive the event
    }
    e.preventDefault()
    e.stopPropagation()
    if (activeToolId === 'text') {
      handleTextPointerDown(e)
    } else if (activeToolId === 'eraser') {
      beginErase(e)
    } else {
      beginShapeGesture(e)
    }
  }

  function handleTextPointerDown(e) {
    const c = canvasRef.current
    if (!c || busyRef.current) return
    if (editingRef.current) {
      finishEditing()
      applyCursor()
      return
    }
    const p = clientToScene(e.clientX, e.clientY)
    const s = sceneRef.current
    if (p.x < -4 || p.y < -4 || p.x > s.w + 4 || p.y > s.h + 4) return
    const existing = findTextAt(p)
    if (existing) {
      beginTextEdit(existing, { isNew: false })
      return
    }
    createTextAt(clampScenePoint(p), { selectAfter: false })
  }

  // -------------------------------------------------------------------------
  // Fabric canvas events
  // -------------------------------------------------------------------------

  function handleCanvasMouseDown() {
    // In select mode Fabric handles everything; this hook only makes sure a
    // lingering text edit is closed if Fabric did not discard the object.
    if (editingRef.current) {
      const ed = editingRef.current
      try {
        if (ed.obj && ed.obj.isEditing) ed.obj.exitEditing()
      } catch {
        // ignore
      }
      if (editingRef.current === ed) finishEditing()
    }
  }

  function handleCanvasDblClick(opt) {
    if (!readyRef.current || busyRef.current) return
    if (toolRef.current !== 'select') return
    const ev = opt && opt.e
    let target = opt && opt.target
    if (target && !isTextObj(target)) return
    if (target && isTextObj(target)) {
      beginTextEdit(target, { isNew: false })
      return
    }
    if (!target && ev) {
      const p = clientToScene(ev.clientX, ev.clientY)
      const s = sceneRef.current
      if (p.x < -4 || p.y < -4 || p.x > s.w + 4 || p.y > s.h + 4) return
      const existing = findTextAt(p)
      if (existing) {
        beginTextEdit(existing, { isNew: false })
        return
      }
      createTextAt(clampScenePoint(p), { selectAfter: true })
    }
  }

  function handleSelectionChanged() {
    if (disposingRef.current) return
    syncSelection()
  }

  function handleObjectAdded() {
    if (!readyRef.current || historyRef.current.lock > 0) return
    if (toolRef.current === 'pen') {
      refreshObjectUi()
      return // path:created records once the stroke is styled
    }
    refreshObjectUi()
    record()
  }

  function handleObjectRemoved() {
    if (!readyRef.current || historyRef.current.lock > 0) return
    refreshObjectUi()
    record()
  }

  function handleObjectModified(opt) {
    if (!readyRef.current || historyRef.current.lock > 0) return
    if (editingRef.current && opt && opt.target === editingRef.current.obj) return
    // Skip the tail end of Fabric's exitEditing for an empty IText that is being removed.
    if (pendingEmptyRef.current && opt && opt.target === pendingEmptyRef.current) return
    refreshObjectUi()
    record()
  }

  function handlePathCreated(opt) {
    const c = canvasRef.current
    const path = opt && opt.path
    if (!c || !path) return
    try {
      path.set({
        strokeLineCap: 'round',
        strokeLineJoin: 'round',
        objectCaching: false,
        strokeUniform: true,
        opacity: 1,
        selectable: true,
        evented: true,
        hasControls: true,
        hasBorders: true,
        ...CONTROL_STYLE,
      })
      // The pen is always opaque, even if an old path carried an alpha.
      const alpha = colorAlpha(path.stroke)
      if (alpha < 0.95) path.set({ stroke: toHexColor(path.stroke) })
      path.setCoords()
    } catch (err) {
      console.warn('[annotator] style path failed', err)
    }
    c.requestRenderAll()
    record()
    refreshObjectUi()
  }

  // -------------------------------------------------------------------------
  // Keyboard
  // -------------------------------------------------------------------------

  function handleKeyDown(e) {
    if (e.isComposing || e.keyCode === 229) return
    // While a text object is being edited the focused element is Fabric's hidden
    // textarea, so editing handling must run before the typing-target guard.
    if (editingRef.current) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        finishEditing()
        applyCursor()
      }
      return
    }
    if (isTypingTarget(e.target)) return
    const key = e.key
    const code = e.code
    const mod = e.ctrlKey || e.metaKey
    if (key === 'Escape') {
      if (shapeOpenRef.current) {
        e.preventDefault()
        e.stopPropagation()
        setShapeOpen(false)
        return
      }
      if (gestureRef.current && gestureRef.current.type === 'shape') {
        e.preventDefault()
        e.stopPropagation()
        cancelShapeGesture()
        return
      }
      if (gestureRef.current) return
      if (busyRef.current || applyingRef.current) {
        e.preventDefault()
        showNotice('正在保存，请稍候…')
        return
      }
      e.preventDefault()
      handleCancel()
      return
    }
    if (key === ' ' || key === 'Spacebar' || code === 'Space') {
      e.preventDefault()
      if (spaceRef.current || !readyRef.current) return
      spaceRef.current = true
      setSpaceDown(true)
      applyCursor()
      return
    }
    if (!readyRef.current) return
    if (gestureRef.current || nativeStrokeRef.current) return
    if (mod && (key === 'z' || key === 'Z')) {
      e.preventDefault()
      if (busyRef.current || applyingRef.current) return
      if (e.shiftKey) redo()
      else undo()
      return
    }
    if (mod && (key === 'y' || key === 'Y')) {
      e.preventDefault()
      if (!busyRef.current) redo()
      return
    }
    if (mod && (key === 's' || key === 'S')) {
      e.preventDefault()
      if (e.repeat) return
      handleSave()
      return
    }
    if (mod && key === '0') {
      e.preventDefault()
      setZoom100()
      return
    }
    if (mod || e.altKey) return
    if (key === '+' || key === '=') {
      e.preventDefault()
      if (!e.repeat) zoomStep(1.25)
      return
    }
    if (key === '-' || key === '_') {
      e.preventDefault()
      if (!e.repeat) zoomStep(0.8)
      return
    }
    if (key === 'Delete' || key === 'Backspace') {
      if (busyRef.current || applyingRef.current) {
        e.preventDefault()
        return
      }
      if (deleteSelected()) e.preventDefault()
      return
    }
    const k = key && key.length === 1 ? key.toLowerCase() : ''
    const nextTool = k ? TOOL_SHORTCUTS[k] : null
    if (nextTool) {
      e.preventDefault()
      selectTool(nextTool)
    }
  }

  function handleKeyUp(e) {
    if (e.key === ' ' || e.key === 'Spacebar' || e.code === 'Space') {
      if (spaceRef.current) {
        spaceRef.current = false
        setSpaceDown(false)
        applyCursor()
        if (!isTypingTarget(e.target)) e.preventDefault()
      }
    }
  }

  function handleWindowBlur() {
    if (spaceRef.current) {
      spaceRef.current = false
      setSpaceDown(false)
      applyCursor()
    }
    nativeStrokeRef.current = false
    const g = gestureRef.current
    if (!g) return
    if (g.type === 'shape') {
      finishShapeGesture(false)
    } else if (g.type === 'pan') {
      gestureRef.current = null
      try {
        g.detach && g.detach()
      } catch {
        // ignore
      }
      applyCursor()
    } else if (g.type === 'eraser') {
      finishEraseGesture(g)
    }
  }

  // -------------------------------------------------------------------------
  // Ref for the latest handlers (native listeners bind once)
  // -------------------------------------------------------------------------

  apiRef.current = {
    handleHostPointerDown,
    handleKeyDown,
    handleKeyUp,
    handleWindowBlur,
    handleCanvasMouseDown,
    handleCanvasDblClick,
    handleSelectionChanged,
    handleObjectAdded,
    handleObjectRemoved,
    handleObjectModified,
    handlePathCreated,
    handleTextEditingEntered,
    handleTextEditingExited,
    zoomTo,
    fitView,
    applyCursor,
  }

  // -------------------------------------------------------------------------
  // Effects
  // -------------------------------------------------------------------------

  // Stylesheet (idempotent; wrapper also injects pre-paint).
  useLayoutEffect(() => {
    ensureAnnotatorStyle()
  }, [])

  // Mounted flag + notice timer cleanup.
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
      }
    }
  }, [])

  // Load the base image (new Image + decode) → natural dimensions.
  useEffect(() => {
    let cancelled = false
    setDims(null)
    setPhase('loading')
    setImageError('')
    setError('')
    if (!imageSrc) {
      const msg = '没有可标注的图片地址'
      setImageError(msg)
      setPhase('error')
      notifyError(msg)
      return () => {
        cancelled = true
      }
    }
    const img = new Image()
    img.decoding = 'async'
    const fail = (msg) => {
      if (cancelled) return
      setImageError(msg)
      setPhase('error')
      notifyError(msg)
    }
    img.onload = async () => {
      if (typeof img.decode === 'function') {
        try {
          await img.decode()
        } catch {
          // decode() may reject for SVG / already-decoded; onload already succeeded
        }
      }
      if (cancelled) return
      const w = img.naturalWidth || img.width || 0
      const h = img.naturalHeight || img.height || 0
      if (!w || !h) {
        fail('图片尺寸无效，无法标注')
        return
      }
      setDims({ w, h })
    }
    img.onerror = () => fail('图片加载失败，请检查图片是否仍然存在或网络是否可用')
    img.src = imageSrc
    return () => {
      cancelled = true
      img.onload = null
      img.onerror = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageSrc, retryKey])

  // Track the viewport size (ResizeObserver + window resize fallback).
  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined
    const apply = () => {
      const rect = host.getBoundingClientRect()
      const w = Math.round(rect.width)
      const h = Math.round(rect.height)
      if (w < 10 || h < 10) return
      const prev = hostSizeRef.current
      if (prev.w === w && prev.h === h) return
      hostSizeRef.current = { w, h }
      if (!hostReadyRef.current) {
        hostReadyRef.current = true
        setHostReady(true)
      }
      setHostSize({ w, h })
    }
    apply()
    let ro = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(apply)
      ro.observe(host)
      roRef.current = ro
    }
    window.addEventListener('resize', apply)
    return () => {
      if (ro) {
        try {
          ro.disconnect()
        } catch {
          // ignore
        }
        roRef.current = null
      }
      window.removeEventListener('resize', apply)
    }
  }, [])

  // Native wheel zoom (must be non-passive to preventDefault).
  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined
    const onWheel = (e) => {
      if (!readyRef.current || !canvasRef.current) return
      e.preventDefault()
      e.stopPropagation()
      const rect = host.getBoundingClientRect()
      const ax = e.clientX - rect.left
      const ay = e.clientY - rect.top
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1
      const factor = Math.exp(-Number(e.deltaY || 0) * unit * 0.0015)
      const api = apiRef.current
      if (api && api.zoomTo) api.zoomTo(viewRef.current.zoom * factor, { x: ax, y: ay }, { fit: false })
    }
    host.addEventListener('wheel', onWheel, { passive: false })
    return () => host.removeEventListener('wheel', onWheel)
  }, [])

  // Native keyboard listeners (capture phase so toolbar focus can't swallow shortcuts).
  useEffect(() => {
    const onKeyDown = (e) => {
      const api = apiRef.current
      if (api && api.handleKeyDown) api.handleKeyDown(e)
    }
    const onKeyUp = (e) => {
      const api = apiRef.current
      if (api && api.handleKeyUp) api.handleKeyUp(e)
    }
    const onBlur = () => {
      const api = apiRef.current
      if (api && api.handleWindowBlur) api.handleWindowBlur()
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // Keep the Fabric canvas backing size in sync with the viewport.
  useEffect(() => {
    if (phase !== 'ready' || !hostSize.w || !hostSize.h) return
    applyHostResize()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostSize, phase])

  // Re-apply the base image geometry right after the first "ready" paint.
  useLayoutEffect(() => {
    if (phase === 'ready' && imgRef.current && canvasRef.current) {
      applyViewToDom(viewRef.current, canvasRef.current)
      applyCursor()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])

  // Initialize Fabric for the current image + annotation.
  useEffect(() => {
    if (!dims || !hostReady) return undefined
    if (canvasRef.current || phaseRef.current === 'error') return undefined
    const hostEl = canvasHostRef.current
    const viewportEl = hostRef.current
    if (!hostEl || !viewportEl) return undefined

    let cancelled = false
    let canvas = null
    const natW = dims.w
    const natH = dims.h
    const hs = hostSizeRef.current
    const availW = Math.max(MIN_HOST, Math.round(hs.w || viewportEl.clientWidth || 900))
    const availH = Math.max(MIN_HOST, Math.round(hs.h || viewportEl.clientHeight || 560))
    const parsed = parseAnnotationData(annotationRef.current)
    const layout = computeLayout(natW, natH, availW, availH, parsed)
    const hLocal = { stack: [], index: -1, lock: 0 }

    // Reset editor state synchronously before wiring anything up.
    disposingRef.current = false
    readyRef.current = false
    applyingRef.current = false
    editingRef.current = null
    gestureRef.current = null
    historyRef.current = hLocal
    sceneRef.current = { w: layout.sceneW, h: layout.sceneH }
    hostSizeRef.current = { w: availW, h: availH }
    lastCanvasSizeRef.current = { w: availW, h: availH }
    viewRef.current = { ...layout.initialView }
    setFitMode(layout.fitMode)
    setZoomPct(Math.round(layout.initialView.zoom * 100))
    setSelection(null)
    setObjectCount(0)
    setHistoryUi({ canUndo: false, canRedo: false })
    setError('')

    const canvasEl = document.createElement('canvas')
    hostEl.appendChild(canvasEl)
    try {
      canvas = new Canvas(canvasEl, {
        selection: true,
        preserveObjectStacking: false,
        stopContextMenu: true,
        renderOnAddRemove: true,
      })
    } catch (err) {
      console.error('[annotator] Fabric init failed', err)
      try {
        canvasEl.remove()
      } catch {
        // ignore
      }
      setImageError('无法初始化标注画布：' + ((err && err.message) || '未知错误'))
      phaseRef.current = 'error'
      setPhase('error')
      return undefined
    }
    canvasRef.current = canvas
    try {
      canvas.setDimensions({ width: availW, height: availH })
    } catch (err) {
      console.warn('[annotator] initial setDimensions failed', err)
    }
    bindCanvasEvents(canvas)
    applyToolConfig(canvas, toolRef.current, colorRef.current, lineWidthRef.current)
    applyViewToDom(viewRef.current, canvas)

    ;(async () => {
      let loadError = null
      if (parsed && parsed.canvasData && parsed.canvasData.objects && parsed.canvasData.objects.length) {
        hLocal.lock++
        try {
          await canvas.loadFromJSON(parsed.canvasData)
          if (cancelled || canvasRef.current !== canvas) return
          normalizeCanvasObjects(canvas)
          try {
            canvas.discardActiveObject()
          } catch {
            // ignore
          }
          canvas.requestRenderAll()
        } catch (err) {
          loadError = err
          console.warn('[annotator] annotation load failed', err)
        } finally {
          hLocal.lock = Math.max(0, hLocal.lock - 1)
        }
      }
      if (cancelled || canvasRef.current !== canvas) return
      let snap = null
      try {
        snap = JSON.stringify(canvas.toJSON())
      } catch (err) {
        console.warn('[annotator] initial snapshot failed', err)
      }
      hLocal.stack = snap != null ? [snap] : []
      hLocal.index = snap != null ? 0 : -1
      hLocal.lock = 0
      readyRef.current = true
      phaseRef.current = 'ready'
      setPhase('ready')
      if (loadError) {
        setError('历史标注数据无法完全恢复，已从可恢复的内容继续；保存后会写入新的标注。')
        notifyError('历史标注数据无法完全恢复')
      }
      refreshHistoryUi()
      refreshObjectUi()
      syncSelection()
      applyCursor()
      applyViewToDom(viewRef.current, canvas)
    })()

    return () => {
      cancelled = true
      readyRef.current = false
      disposingRef.current = true
      const ed = editingRef.current
      editingRef.current = null
      if (ed && ed.obj && ed.obj.isEditing) {
        try {
          ed.obj.exitEditing()
        } catch {
          // ignore
        }
      }
      if (historyRef.current === hLocal) hLocal.lock = 0
      const g = gestureRef.current
      if (g) {
        gestureRef.current = null
        if (typeof g.detach === 'function') {
          try {
            g.detach()
          } catch {
            // ignore
          }
        }
      }
      if (canvasRef.current === canvas) canvasRef.current = null
      disposeCanvasInstance(canvas)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dims, hostReady])

  // -------------------------------------------------------------------------
  // Fabric lifecycle helpers
  // -------------------------------------------------------------------------

  function bindCanvasEvents(c) {
    const call = (name) => (opt) => {
      const api = apiRef.current
      const fn = api && api[name]
      if (typeof fn !== 'function') return
      try {
        fn(opt)
      } catch (err) {
        console.error('[annotator] canvas handler failed: ' + name, err)
      }
    }
    c.on('mouse:down', call('handleCanvasMouseDown'))
    c.on('mouse:dblclick', call('handleCanvasDblClick'))
    c.on('selection:created', call('handleSelectionChanged'))
    c.on('selection:updated', call('handleSelectionChanged'))
    c.on('selection:cleared', call('handleSelectionChanged'))
    c.on('object:added', call('handleObjectAdded'))
    c.on('object:removed', call('handleObjectRemoved'))
    c.on('object:modified', call('handleObjectModified'))
    c.on('text:editing:entered', call('handleTextEditingEntered'))
    c.on('text:editing:exited', call('handleTextEditingExited'))
    c.on('path:created', call('handlePathCreated'))
  }

  function disposeCanvasInstance(c) {
    if (!c) return
    try {
      // Recover if a textarea survived somewhere.
      const el = document.querySelectorAll('textarea[data-fabric="textarea"]')
      for (const node of el) {
        try {
          node.remove()
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
    try {
      const container = c.container
      const p = c.dispose && c.dispose()
      if (p && typeof p.catch === 'function') p.catch(() => {})
      if (container && container.parentNode) container.parentNode.removeChild(container)
    } catch (err) {
      console.warn('[annotator] dispose failed', err)
    }
    try {
      if (c.canvas && c.canvas.parentNode) c.canvas.parentNode.removeChild(c.canvas)
    } catch {
      // ignore
    }
  }

  // -------------------------------------------------------------------------
  // Derived render values
  // -------------------------------------------------------------------------

  let hintText
  if (spaceDown) hintText = '平移模式：按住拖拽移动画布；松开空格恢复'
  else if (tool === 'select' && selection) hintText = `已选中 ${selection.count} 项 · 拖动移动，拖拽控制点缩放；Delete 删除；双击文字编辑`
  else hintText = `${activeTool.label} (${activeTool.shortcut}) · ${activeTool.hint}`

  // DSH Desktop draws its native window controls over the webview's top-right
  // corner (Windows/Linux) or traffic lights at the top-left (macOS). The
  // preload exposes window.dshDesktop on the app frame; Electron's own UA is
  // not reliable here, so detect the desktop bridge instead. Full-screen
  // overlays reserve room for the native chrome or the save/cancel actions
  // end up underneath the minimize/maximize/close buttons.
  const onDshDesktop =
    typeof window !== 'undefined' && !!(window.dshDesktop || window.dshDesktopBoot)
  const macLike =
    typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent || '')
  const desktopClass = onDshDesktop ? ' is-electron' + (macLike ? ' is-mac' : '') : ''

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  return (
    <div
      className="dn-ann-overlay dn-ann-inline"
      data-phase={phase}
      data-tool={tool}
      role="dialog"
      aria-modal="true"
      aria-label={title ? `${title} · 图片标注` : '图片标注'}
    >
      <div className={'dn-ann-shell' + (spaceDown ? ' is-panning' : '')} data-tool={tool} data-phase={phase}>
        <header className="dn-ann-top">
          <div className="dn-ann-top-left">
            <span className="dn-ann-logo" aria-hidden="true">
              <Icon name="pen" size={14} />
            </span>
            <div className="dn-ann-title-wrap">
              <h1 className="dn-ann-title" title={title || '图片标注'}>
                {title || '图片标注'}
              </h1>
              <span className="dn-ann-sub">
                {dims ? `${dims.w} × ${dims.h} px` : phase === 'error' ? '加载失败' : '图片标注'}
                {annotation ? ' · 已有标注' : ''}
              </span>
            </div>
          </div>

          <div className="dn-ann-top-right dn-ann-inline-actions">
            <button
              type="button"
              className="dn-ann-ibtn"
              onClick={undo}
              disabled={!canEdit || !historyUi.canUndo}
              title="撤销 (Ctrl/⌘ + Z)"
              aria-label="撤销"
            >
              <Icon name="undo" size={17} />
            </button>
            <button
              type="button"
              className="dn-ann-ibtn"
              onClick={redo}
              disabled={!canEdit || !historyUi.canRedo}
              title="重做 (Shift + Ctrl/⌘ + Z)"
              aria-label="重做"
            >
              <Icon name="redo" size={17} />
            </button>
            <button
              type="button"
              className="dn-ann-ibtn dn-ann-ibtn-danger"
              onClick={clearAll}
              disabled={!canEdit || objectCount === 0}
              title="清空全部标注（可撤销）"
              aria-label="清空全部标注"
            >
              <Icon name="trash" size={16} />
            </button>
            {hasRestore ? (
              <button
                type="button"
                className="dn-ann-ibtn"
                onClick={handleRestoreOriginal}
                disabled={!canEdit || restoring}
                title="恢复原图（移除当前标注）"
                aria-label="恢复原图"
              >
                <Icon name="restore" size={16} />
              </button>
            ) : null}
            <span className="dn-ann-inline-vsep" aria-hidden="true" />
            <button
              type="button"
              className="dn-ann-closebtn"
              onClick={handleCancel}
              disabled={uiBusy}
              title="关闭 (Esc)"
              aria-label="关闭标注"
            >
              关闭
            </button>
            <button
              type="button"
              className="dn-ann-savebtn"
              onClick={handleSave}
              disabled={!canEdit}
              title="保存标注 (Ctrl/⌘ + S)"
              aria-label={saving || busyProp ? '正在保存' : '保存标注'}
            >
              {saving || busyProp ? (
                <span className="dn-ann-inline-spinner dn-ann-inline-spinner-sm" aria-hidden="true" />
              ) : (
                <Icon name="check" size={15} />
              )}
              <span>{saving || busyProp ? '保存中…' : '保存'}</span>
            </button>
          </div>
        </header>

        <main className="dn-ann-stage dn-ann-inline-stage">
          <div
            className="dn-ann-viewport"
            ref={hostRef}
            onPointerDownCapture={handleHostPointerDown}
            onContextMenu={(e) => e.preventDefault()}
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault()
            }}
          >
            {dims ? (
              <img
                ref={imgRef}
                className="dn-ann-base"
                src={imageSrc}
                alt="待标注图片"
                draggable={false}
                onDragStart={(e) => e.preventDefault()}
                onError={() => {
                  if (phaseRef.current !== 'error') {
                    phaseRef.current = 'error'
                    setImageError('图片加载失败，请检查图片是否仍然存在')
                    setPhase('error')
                  }
                }}
              />
            ) : null}
            <div className="dn-ann-canvas-host" ref={canvasHostRef} />

            {error || notice ? (
              <div className="dn-ann-flash" aria-live="polite">
                {error ? (
                  <div className="dn-ann-flash-item dn-ann-flash-error" role="alert">
                    <Icon name="warning" size={15} />
                    <span>{error}</span>
                    <button
                      type="button"
                      className="dn-ann-flash-x"
                      onClick={clearError}
                      aria-label="关闭提示"
                      title="关闭提示"
                    >
                      <Icon name="close" size={13} />
                    </button>
                  </div>
                ) : null}
                {notice ? (
                  <div className="dn-ann-flash-item dn-ann-flash-notice" role="status">
                    {notice}
                  </div>
                ) : null}
              </div>
            ) : null}

            {phase !== 'ready' ? (
              <div
                className="dn-ann-inline-state"
                role={phase === 'error' ? 'alert' : 'status'}
                aria-live="polite"
              >
                {phase === 'error' ? (
                  <>
                    <div className="dn-ann-inline-state-ic" aria-hidden="true">
                      <Icon name="imageOff" size={24} />
                    </div>
                    <div className="dn-ann-inline-state-title">图片加载失败</div>
                    <div className="dn-ann-inline-state-msg">{imageError || '无法加载要标注的图片'}</div>
                    <div className="dn-ann-inline-state-actions">
                      <button
                        type="button"
                        className="dn-ann-closebtn"
                        onClick={() => {
                          setImageError('')
                          setError('')
                          phaseRef.current = 'loading'
                          setPhase('loading')
                          setRetryKey((k) => k + 1)
                        }}
                      >
                        重试
                      </button>
                      <button type="button" className="dn-ann-savebtn" onClick={handleCancel}>
                        关闭
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <span className="dn-ann-inline-spinner" aria-hidden="true" />
                    <span>正在加载图片…</span>
                  </>
                )}
              </div>
            ) : null}
          </div>
        </main>

        <div className="dn-ann-inline-dockrow">
          <div className="dn-ann-dock" role="toolbar" aria-label="标注工具">
            <button
              type="button"
              className={'dn-ann-dockbtn' + (tool === 'select' ? ' is-active' : '')}
              onClick={() => {
                setShapeOpen(false)
                selectTool('select')
              }}
              disabled={!canEdit}
              title="鼠标 (V) · 点击选中形状或文字后拖动移动；拖拽控制点缩放/旋转；双击文字编辑"
              aria-pressed={tool === 'select'}
            >
              <Icon name="select" size={18} />
              <span className="dn-ann-dock-label">鼠标</span>
            </button>

            <button
              type="button"
              className={'dn-ann-dockbtn' + (tool === 'pen' ? ' is-active' : '')}
              onClick={() => {
                setShapeOpen(false)
                selectTool('pen')
              }}
              disabled={!canEdit}
              title="画笔 (P) · 实心画笔，按住拖动自由绘制（只在图片范围内生效）"
              aria-pressed={tool === 'pen'}
            >
              <Icon name="pen" size={18} />
              <span className="dn-ann-dock-label">画笔</span>
            </button>

            <div className="dn-ann-shapewrap" ref={shapeWrapRef}>
              <button
                type="button"
                className={
                  'dn-ann-dockbtn dn-ann-shapebtn' + (SHAPE_ORDER.includes(tool) ? ' is-active' : '')
                }
                onClick={() => {
                  if (shapeOpenRef.current) {
                    setShapeOpen(false)
                    return
                  }
                  if (!SHAPE_ORDER.includes(toolRef.current)) selectTool(shapeChoice)
                  setShapeOpen(true)
                }}
                disabled={!canEdit}
                title={`形状：${activeShape.label}（点击展开选择）`}
                aria-haspopup="menu"
                aria-expanded={shapeOpen}
              >
                <Icon name={activeShape.icon} size={18} />
                <span className="dn-ann-dock-label">形状</span>
                <Icon name="chevronDown" size={12} />
              </button>
              {shapeOpen ? (
                <div className="dn-ann-shapemenu" role="menu" aria-label="选择形状">
                  {SHAPE_ORDER.map((id) => {
                    const meta = SHAPE_META[id]
                    const checked = activeShapeId === id
                    return (
                      <button
                        key={id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={checked}
                        className={'dn-ann-shapeopt' + (checked ? ' is-active' : '')}
                        onClick={() => {
                          selectTool(id)
                          setShapeChoice(id)
                          setShapeOpen(false)
                        }}
                        title={TOOL_MAP[id] ? TOOL_MAP[id].hint : meta.label}
                      >
                        <Icon name={meta.icon} size={19} />
                        <span>{meta.label}</span>
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>

            <button
              type="button"
              className={'dn-ann-dockbtn' + (tool === 'text' ? ' is-active' : '')}
              onClick={() => {
                setShapeOpen(false)
                selectTool('text')
              }}
              disabled={!canEdit}
              title="文字 (T) · 点击画布输入文字"
              aria-pressed={tool === 'text'}
            >
              <Icon name="text" size={18} />
              <span className="dn-ann-dock-label">文字</span>
            </button>

            <button
              type="button"
              className={'dn-ann-dockbtn' + (tool === 'eraser' ? ' is-active' : '')}
              onClick={() => {
                setShapeOpen(false)
                selectTool('eraser')
              }}
              disabled={!canEdit}
              title="橡皮擦 (E) · 点击或划过标注即可擦除"
              aria-pressed={tool === 'eraser'}
            >
              <Icon name="eraser" size={18} />
              <span className="dn-ann-dock-label">橡皮擦</span>
            </button>

            <span className="dn-ann-dock-sep" aria-hidden="true" />

            <div className="dn-ann-colors" role="group" aria-label="标注颜色">
              {INLINE_COLORS.map((c) => {
                const active = color.toLowerCase() === c.value
                return (
                  <button
                    key={c.value}
                    type="button"
                    className={'dn-ann-cdot' + (active ? ' is-active' : '')}
                    style={{ '--dn-c': c.value }}
                    onClick={() => applyColor(c.value)}
                    disabled={!canEdit}
                    title={`颜色：${c.name}`}
                    aria-label={`颜色：${c.name}`}
                    aria-pressed={active}
                  />
                )
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default ImageAnnotator
