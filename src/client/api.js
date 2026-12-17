// Shared client helpers: authenticated RPC, note asset URLs and image upload.
// Kept dependency-free so both the editor and the panel can import it.

export const MAX_IMAGE_BYTES = 12 * 1024 * 1024
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']

export function cx() {
  return Array.from(arguments).filter(Boolean).join(' ')
}

export function hostFileUrl(absPath) {
  const base = (typeof document !== 'undefined' && document.baseURI) || (typeof location !== 'undefined' ? location.href : '')
  try {
    return new URL('api/file?path=' + encodeURIComponent(String(absPath || '')), base).href
  } catch {
    return ''
  }
}

/** Resolve a Markdown/editor image destination (assets/YYYY/MM/x.png) to an absolute URL. */
export function imageUrlFor(destination, notesDir) {
  const raw = String(destination || '').trim()
  if (!raw) return undefined
  if (/^https?:\/\//i.test(raw)) return raw
  if (/^data:image\//i.test(raw)) return raw
  if (/^data:/i.test(raw)) return undefined
  if (/^blob:/i.test(raw)) return raw
  let rel = raw.replace(/^<|>$/g, '')
  try {
    rel = decodeURIComponent(rel)
  } catch {
    // keep original
  }
  if (/^api\/file\?/.test(rel)) {
    try {
      return new URL(rel, (typeof document !== 'undefined' && document.baseURI) || location.href).href
    } catch {
      return undefined
    }
  }
  if (rel.startsWith('notes/')) rel = rel.slice('notes/'.length)
  if (/^[a-zA-Z]:[\\/]/.test(rel) || rel.startsWith('/') || rel.startsWith('\\\\')) return undefined
  const parts = rel.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.')
  if (!parts.length || parts.some((part) => part === '..') || !notesDir) return undefined
  const sep = notesDir.includes('\\') ? '\\' : '/'
  const abs = notesDir.replace(/[\\/]+$/, '') + sep + parts.join(sep)
  return hostFileUrl(abs)
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

export function isSupportedImage(file) {
  return Boolean(file && IMAGE_TYPES.includes(String(file.type || '').toLowerCase()))
}

export async function rpc(endpoint, payload, signal) {
  const base = (typeof document !== 'undefined' && document.baseURI) || (typeof location !== 'undefined' ? location.href : '')
  let url
  try {
    url = new URL('api/dsh-notes', base).href
  } catch {
    throw new Error('笔记服务地址无效')
  }
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint, payload: payload || {} }),
      signal,
    })
  } catch (error) {
    if (error && error.name === 'AbortError') throw error
    throw new Error('无法连接笔记服务，请稍后重试')
  }
  let result
  try {
    result = await response.json()
  } catch {
    throw new Error(response.ok ? '笔记服务返回了无法解析的响应' : `笔记服务不可用（HTTP ${response.status}）`)
  }
  if (!response.ok) {
    if (result && result.error && result.error.message) {
      const error = new Error(result.error.message)
      error.code = result.error.code
      error.details = result.error.details || {}
      throw error
    }
    throw new Error(`笔记服务不可用（HTTP ${response.status}）`)
  }
  if (!result) throw new Error('笔记服务没有响应')
  if (result.ok === false) {
    const info = result.error || {}
    const error = new Error(info.message || '笔记操作失败')
    error.code = info.code
    error.details = info.details || {}
    throw error
  }
  return result.value
}

/** Upload a data URL through the host; returns { src, path, absPath, bytes }. */
export async function uploadImageDataUrl(dataUrl, signal) {
  const result = await rpc('saveImage', { dataUrl }, signal)
  return { ...result, src: result?.src || result?.path }
}

/** Read a browser File into a data URL and upload it. */
export async function uploadImageFile(file, signal) {
  if (!isSupportedImage(file)) {
    throw new Error('只支持 PNG、JPG、WebP、GIF 图片')
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error(`图片太大了（上限 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB）`)
  }
  const dataUrl = await readFileAsDataUrl(file)
  return uploadImageDataUrl(dataUrl, signal)
}

export async function getAnnotation(src, signal) {
  return rpc('getAnnotation', { src }, signal)
}

export async function saveAnnotationMeta(input, signal) {
  return rpc('saveAnnotation', input, signal)
}

export async function deleteAnnotationMeta(src, signal) {
  return rpc('deleteAnnotation', { src }, signal)
}

export function encodeNoteMention(note) {
  const title = String((note && note.title) || '笔记').replace(/[\[\]\r\n]/g, ' ').trim() || '笔记'
  const id = note && note.id ? note.id : ''
  return '[@' + title + '](dsh-note:' + id + ')'
}
