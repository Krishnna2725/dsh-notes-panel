import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { NotesService, NotesError } from './service.js'

export const name = 'dsh-notes-panel'
export const inject = ['connection', 'webServer', 'tools', 'skills']

const WORKSPACE_FALLBACK_ENV = 'DSH_DEFAULT_WORKSPACE'
const MAX_NOTE_CHARS = 200_000
const PRESENCE_LIMIT = 200

function agentSessionId(exec) {
  return (
    (exec && exec.agent && exec.agent.session && exec.agent.session.id) ||
    (exec && exec.agent && exec.agent.id) ||
    (exec && exec.sessionId) ||
    ''
  )
}

function resolveWorkspace(ctx) {
  // The default Workspace is the one the user sees as "default-workspace"; its
  // directory is recorded in the workspace storage. Read the authoritative
  // registry first (via dshHomePath when available), then fall back to the
  // registry service / env override. Never use the host process cwd: in the
  // desktop app that is the profile directory, not the user's workspace.
  let home
  try {
    const fn = typeof ctx.get === 'function' ? ctx.get('dshHomePath') : undefined
    home = typeof fn === 'function' ? fn() : undefined
  } catch {
    home = undefined
  }
  if (!home) home = process.env.DSH_HOME || join(homedir(), '.dsh')
  try {
    const file = join(home, 'storages', 'workspace.json')
    const data = JSON.parse(readFileSync(file, 'utf8'))
    const id = data?.global?.defaultWorkspaceId
    const dir = id ? data?.tables?.workspaces?.[id]?.path : undefined
    if (typeof dir === 'string' && dir.trim()) return dir
  } catch {
    // fall through to alternative resolutions
  }
  try {
    const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
    const list = typeof registry?.list === 'function' ? registry.list() : []
    if (Array.isArray(list) && list.length) {
      const preferred = list.find((item) => /default-workspace$/i.test(String(item?.path || ''))) || list[0]
      if (typeof preferred?.path === 'string' && preferred.path) return preferred.path
    }
  } catch {
    // ignore unavailable optional service
  }
  const env = process.env.DSH_DEFAULT_WORKSPACE
  if (env && env.trim()) return env
  throw new NotesError('no_workspace', '未找到默认工作区目录，无法初始化笔记存储')
}

function ok(value) {
  return { ok: true, value }
}

function failure(error) {
  if (error instanceof NotesError) {
    return { ok: false, error: { code: error.code, message: error.message, details: error.details || {} } }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, error: { code: 'internal', message, details: {} } }
}

function ensureObject(payload) {
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
}

function statusLabel(status) {
  return status === 'trashed' ? '回收站' : '正常'
}

function formatNoteLine(note) {
  const tags = note.tags?.length ? `  #${note.tags.join(' #')}` : ''
  const rev = note.rev ? `  修订: ${note.rev}` : ''
  return `${note.id}  ${note.title}  [${statusLabel(note.status)}]${tags}  (${note.updatedAt})${rev}`
}

function formatNote(note) {
  const lines = [
    `标题: ${note.title}`,
    `ID: ${note.id}`,
    `修订: ${note.rev}`,
    `状态: ${statusLabel(note.status)}`,
    `标签: ${note.tags.length ? note.tags.join(', ') : '（无）'}`,
    `创建: ${note.createdAt}`,
    `更新: ${note.updatedAt}`,
    `文件: ${note.path}`,
    `提及: [@${note.title.replace(/[\[\]\r\n]/g, ' ')}](dsh-note:${note.id})`,
    '',
    '--- 笔记内容 ---',
    note.content,
  ]
  return lines.join('\n')
}

function noteSummaryFromCreated(note, verb) {
  return [
    `已${verb}笔记「${note.title}」`,
    `ID: ${note.id}`,
    `修订: ${note.rev}`,
    `标签: ${note.tags.length ? note.tags.join(', ') : '（无）'}`,
    `文件: ${note.path}`,
    `提及: [@${note.title.replace(/[\[\]\r\n]/g, ' ')}](dsh-note:${note.id})`,
  ].join('\n')
}

const MISSING_BASE_REV_MESSAGE =
  '缺少 baseRev：修改前先调用 notes_get 获取最新内容与修订(rev)，并把 rev 作为 baseRev 传入。'

function conflictToolError(error) {
  if (error instanceof NotesError && error.code === 'conflict') {
    const current = error.details && error.details.current
    const rev = current && current.rev ? `（当前修订: ${current.rev}）` : ''
    return new NotesError(
      'conflict',
      `这条笔记刚刚已被更新${rev}，请重新读取最新内容（notes_get）后再保存，并把新的 rev 作为 baseRev 传入。`,
      error.details || {},
    )
  }
  return error
}

/**
 * defineTool() validates `required` parameters before `execute` runs, so a
 * missing baseRev would surface as a generic schema error. Wrap the tool's
 * execute to answer with an actionable message instead (the schema still
 * declares baseRev as required for discovery and validation).
 */
function withRequiredBaseRev(tool) {
  const execute = tool.execute
  tool.execute = async (args, exec) => {
    if (!args || typeof args.baseRev !== 'string' || !args.baseRev.trim()) {
      throw new NotesError('bad_request', MISSING_BASE_REV_MESSAGE)
    }
    return execute(args, exec)
  }
  return tool
}

function registerBundledSkill(ctx) {
  // Plugin skills are not auto-discovered from the package. Register a small
  // provider so the skill travels with the plugin and disappears with it.
  const skillDir = fileURLToPath(new URL('../skills/dsh-notes/', import.meta.url))
  const path = join(skillDir, 'SKILL.md')
  const raw = readFileSync(path, 'utf8')
  const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(raw)
  const description = front ? (/^description:\s*(.+)$/m.exec(front[1])?.[1] ?? '').trim() : ''
  if (!front || !description) throw new Error('dsh-notes skill metadata missing')
  const summary = {
    name: 'dsh-notes',
    description,
    path,
    source: 'bundled',
    provider: 'dsh-notes',
    rank: 600,
    invocation: { modelInvocable: true, userInvocable: true },
    resourceBase: { kind: 'directory', path: skillDir },
    locator: path,
  }
  ctx.skills.registerProvider(() => ({
    name: 'dsh-notes',
    list: async () => [summary],
    get: async ({ rank: _rank, locator: _locator, ...metadata }) => ({
      ...metadata,
      content: raw.slice(front[0].length).trim(),
    }),
  }))
}

export function apply(ctx) {
  const workspace = resolveWorkspace(ctx)
  const service = new NotesService(workspace)
  const ready = service.init()
  // Last reported right-sidebar state per session. The browser owns this
  // state; the Host only remembers it so `notes_current` can answer what the
  // user is looking at without the client having to send a note link.
  const presences = new Map()
  // Avoid an unhandled rejection if nobody uses the plugin during this boot.
  ready.catch(() => {})
  registerBundledSkill(ctx)

  const call = async (fn) => {
    await ready
    return fn()
  }

  const rpcHandler = async (endpoint, payload) => {
    try {
      const args = ensureObject(payload)
      switch (endpoint) {
        case 'list':
          return ok(await call(() => service.list(args)))
        case 'get':
          return ok(await call(() => service.get(args.id)))
        case 'create':
          return ok(await call(() => service.create(args)))
        case 'update': {
          const baseRev = typeof args.baseRev === 'string' ? args.baseRev.trim() : ''
          if (!baseRev) {
            return failure(new NotesError('bad_request', 'update 需要传入 baseRev（先读取笔记拿到 rev，再带 baseRev 保存）'))
          }
          const patch = args.patch !== undefined
            ? ensureObject(args.patch)
            : { title: args.title, content: args.content, tags: args.tags }
          return ok(await call(() => service.update(args.id, { ...patch, baseRev })))
        }
        case 'append': {
          const baseRev = typeof args.baseRev === 'string' ? args.baseRev.trim() : ''
          if (!baseRev) {
            return failure(new NotesError('bad_request', 'append 需要传入 baseRev（先读取笔记拿到 rev，再带 baseRev 追加）'))
          }
          const addition = args.addition !== undefined ? args.addition : args.content
          return ok(await call(() => service.append(args.id, addition, { baseRev })))
        }
        case 'restore':
          return ok(await call(() => service.restore(args.id)))
        case 'delete':
          return ok(await call(() => service.delete(args.id, { permanent: Boolean(args.permanent) })))
        case 'tag':
          return ok(await call(() => service.tag(args.id, { add: args.add, remove: args.remove })))
        case 'renameTag':
          return ok(await call(() => service.renameTag(args.oldName, args.newName)))
        case 'deleteTag':
          return ok(await call(() => service.deleteTag(args.name)))
        case 'saveImage':
          return ok(await call(() => service.saveImage(args)))
        case 'resolveImage':
          return ok(await call(() => service.resolveImage(args)))
        case 'getAnnotation':
          return ok(await call(() => service.getAnnotation(args.src)))
        case 'saveAnnotation':
          return ok(await call(() => service.saveAnnotation(args)))
        case 'deleteAnnotation':
          return ok(await call(() => service.deleteAnnotation(args.src)))
        case 'presence': {
          const sessionId = String(args.sessionId ?? '').trim()
          if (!sessionId || sessionId.length > 200) {
            return failure(new NotesError('bad_request', 'presence 缺少有效的 sessionId'))
          }
          if (args.clear) {
            presences.delete(sessionId)
            return ok({ cleared: true })
          }
          if (presences.size >= PRESENCE_LIMIT && !presences.has(sessionId)) {
            const oldest = Array.from(presences.entries()).sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0]
            if (oldest) presences.delete(oldest[0])
          }
          const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '')
          presences.set(sessionId, {
            open: Boolean(args.open),
            noteId: typeof args.noteId === 'string' && args.noteId ? args.noteId : null,
            status: args.status === 'trashed' ? 'trashed' : 'active',
            view: args.view === 'editor' ? 'editor' : 'list',
            mode: args.mode === 'edit' ? 'edit' : 'preview',
            isNew: Boolean(args.isNew),
            dirty: Boolean(args.dirty),
            visible: args.visible !== false,
            title: text(args.title, 300),
            updatedAt: Date.now(),
          })
          return ok({ stored: true })
        }
        default:
          return failure(new NotesError('bad_request', `未知的笔记接口：${String(endpoint)}`))
      }
    } catch (error) {
      return failure(error)
    }
  }

  // `connection.rpc.handle` scopes its Web route to the Connection plugin's own
  // context, so third-party plugins cannot use it (it fails on `webServer`
  // inject). Exact Fetch routes on the shared `/api` channel are owner-only,
  // authenticated by the Connection layer, and safe for plugins to register.
  const fetchHandler = async (request) => {
    let body = {}
    try {
      body = await request.json()
    } catch {
      // malformed JSON is handled as an empty request below
    }
    const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : ''
    const payload = ensureObject(body?.payload)
    const result = await rpcHandler(endpoint, payload)
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    })
  }
  const disposeRpc = ctx.connection.fetch.register({
    path: '/api/dsh-notes',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: fetchHandler,
  })

  const toolDisposers = []
  const registerTool = (definition) => {
    toolDisposers.push(ctx.tools.register(definition))
  }

  registerTool(
    defineTool({
      name: 'notes_current',
      description:
        '查看用户此刻在右侧笔记面板打开/正在编辑的是哪一篇笔记（按当前会话），并给出该笔记当前的「修订」(rev)。仅当用户说「当前笔记 / 我正在编辑的这篇 / 这篇笔记 / 我在右边打开的这篇」，且消息里没有 dsh-note:<id> 链接时调用；它只读取右侧面板状态，不会列出或浏览其他笔记。修改前仍应 notes_get 读取正文与最新修订。',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(_args, exec) {
        const sessionId = agentSessionId(exec)
        if (!sessionId) {
          return '无法确定当前会话，所以不能判断用户在右侧打开的是哪篇笔记。请让用户用 @ 引用笔记，或提供标题/链接。'
        }
        const presence = presences.get(sessionId)
        if (!presence || !presence.open) {
          if (presence && presence.isNew) {
            return '用户正在右侧笔记面板新建一篇笔记，但还没有保存出 ID（标题和正文可能还是空的）。请让用户先写点内容，等待自动保存后再读取；不要猜是哪一篇。'
          }
          return '用户当前没有在右侧笔记面板打开任何笔记（可能停留在列表/回收站，或没打开笔记面板）。不要凭最近列表猜是哪一篇；请让用户用 @ 引用笔记，或提供标题/链接。'
        }
        if (presence.isNew && !presence.noteId) {
          return '用户正在右侧笔记面板新建一篇笔记，但还没有保存出 ID（标题和正文可能还是空的）。请让用户先写点内容，等待自动保存后再读取；不要猜是哪一篇。'
        }
        if (!presence.noteId) {
          return '用户当前在右侧笔记面板，但没有打开具体笔记。请让用户用 @ 引用笔记，或提供标题/链接。'
        }
        return call(async () => {
          let note
          try {
            note = await service.get(presence.noteId)
          } catch (error) {
            return `右侧面板曾打开的笔记 ${presence.noteId} 现在读不到了（${error.message || '可能已被删除'}）。请让用户确认，或重新用 @ 引用。`
          }
          const lines = []
          lines.push(presence.visible === false ? '右侧笔记面板当前没有显示；最近打开过的是：' : '用户在右侧笔记面板打开/正在编辑的是：')
          lines.push(`ID: ${note.id}`)
          lines.push(`标题: ${note.title || '未命名笔记'}`)
          lines.push(`修订: ${note.rev}`)
          const state = note.status === 'trashed' ? '回收站（只读预览）' : presence.mode === 'edit' ? '编辑中' : '预览'
          const extras = []
          if (presence.isNew) extras.push('新建')
          if (presence.dirty) extras.push('有未保存改动')
          lines.push(`状态: ${state}${extras.length ? '；' + extras.join('；') : ''}`)
          if (presence.title && presence.title.trim() && presence.title.trim() !== note.title) {
            lines.push(`面板标题（可能尚未保存）: ${presence.title.trim()}`)
          }
          if (presence.dirty) {
            lines.push('注意：右侧还有未保存的改动；notes_get 只能读到上次保存的版本。写入前先请用户保存或等自动保存完成。')
          }
          lines.push('')
          if (presence.dirty) {
            lines.push('右侧有未保存改动时，「修订」对应的是上次保存的版本；先请用户保存/等自动保存完成，再 notes_get 获取最新修订并改写。')
          } else {
            lines.push('需要正文时调用 notes_get，id 使用上面的 ID；写回/追加前把 notes_get 返回的最新「修订」(rev) 作为 baseRev 传入（若期间又有改动，上面的修订可能已过期，以 notes_get 结果为准）。')
          }
          lines.push('仅当用户还问到其他笔记时，才另行搜索或读取。')
          return lines.join('\n')
        })
      },
    }),
  )

  registerTool(
    defineTool({
      name: 'notes_list',
      description:
        '列出默认工作区里的 Markdown 笔记（可搜索标题、正文、标签），每行带「修订」(rev)。仅当用户让你查看、查找或管理笔记时调用；不要主动扫描笔记，也不要把笔记内容默认带入上下文；修改正文前仍需先用 notes_get 拿到最新 rev。',
      parameters: {
        query: { type: 'string', description: '搜索关键词（标题、正文、标签）' },
        tag: { type: 'string', description: '只看某个标签下的笔记' },
        status: { type: 'string', enum: ['active', 'trashed', 'all'], description: '按状态筛选，默认 active' },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(args) {
        return call(async () => {
          const result = await service.list({
            query: args.query,
            tag: args.tag,
            status: args.status || 'active',
          })
          const lines = [
            `笔记目录: ${result.workspace}\\notes`,
            `共 ${result.notes.length} 篇（状态: ${args.status || 'active'}）`,
          ]
          if (result.notes.length === 0) {
            lines.push('（没有符合条件的笔记）')
          } else {
            for (const note of result.notes) lines.push(formatNoteLine(note))
          }
          const allTags = (await service.list({ status: 'all' })).tags
          if (allTags.length) lines.push(`全部标签: ${allTags.map((t) => `#${t.name}(${t.count})`).join(' ')}`)
          lines.push('读取正文请调用 notes_get，id 可直接使用上面的 ID。')
          return lines.join('\n')
        })
      },
    }),
  )

  registerTool(
    defineTool({
      name: 'notes_get',
      description:
        '读取一篇笔记的完整 Markdown 内容，并返回「修订」(rev) 值。仅当用户明确要求查看笔记，或用户消息中出现 dsh-note:<id> 提及、@笔记 引用时调用；修改或追加前必须先调用本工具拿到最新 rev。',
      parameters: {
        id: { type: 'string', required: true, description: '笔记 ID，或用户消息中的 dsh-note:<id> 提及文本' },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(args) {
        return call(async () => formatNote(await service.get(args.id)))
      },
    }),
  )

  registerTool(
    defineTool({
      name: 'notes_create',
      description: '在默认工作区新建一篇 Markdown 笔记。只在用户要求记录、保存或新建笔记时调用；返回的 ID 可用于后续操作。',
      parameters: {
        title: { type: 'string', description: '标题，默认「未命名笔记」' },
        content: { type: 'string', description: 'Markdown 正文' },
        tags: { type: 'array', items: { type: 'string' }, description: '标签列表（不含 #）' },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(args) {
        return call(async () => {
          const note = await service.create({ title: args.title, content: args.content, tags: args.tags })
          return noteSummaryFromCreated(note, '创建')
        })
      },
    }),
  )

  registerTool(
    withRequiredBaseRev(
      defineTool({
        name: 'notes_update',
        description:
          '修改一篇笔记：替换 Markdown 正文、改标题或整体替换标签。必须先调用 notes_get 读取最新内容，并把返回的「修订」(rev) 作为 baseRev 传入；baseRev 与当前修订不一致时会被拒绝（冲突），此时必须重新 notes_get 读取最新内容后再改，不能盲目重试旧内容。只在用户要求修改笔记内容/标题/标签时调用；修改后返回更新后的笔记（含新的修订号）。',
        parameters: {
          id: { type: 'string', required: true, description: '笔记 ID 或 dsh-note:<id> 提及' },
          baseRev: {
            type: 'string',
            required: true,
            description: '必填。修改前先调用 notes_get 获取最新内容，把返回的「修订」(rev) 原样作为 baseRev 传入；不能省略或留空。',
          },
          title: { type: 'string', description: '新标题' },
          content: { type: 'string', description: '新的完整 Markdown 正文（会替换旧正文）' },
          tags: { type: 'array', items: { type: 'string' }, description: '新的完整标签列表（会替换旧标签）' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          if (!args.baseRev || typeof args.baseRev !== 'string' || !args.baseRev.trim()) {
            throw new NotesError('bad_request', MISSING_BASE_REV_MESSAGE)
          }
          if (args.title === undefined && args.content === undefined && args.tags === undefined) {
            throw new NotesError('bad_request', '至少提供 title、content、tags 之一')
          }
          return call(async () => {
            try {
              const note = await service.update(args.id, {
                title: args.title,
                content: args.content,
                tags: args.tags,
                baseRev: args.baseRev,
              })
              return formatNote(note)
            } catch (error) {
              throw conflictToolError(error)
            }
          })
        },
      }),
    ),
  )

  registerTool(
    defineTool({
      name: 'notes_append',
      description:
        '在一篇笔记末尾追加 Markdown 内容（保留原有内容）。适合记一笔、补充清单或追加会议记录。建议先调用 notes_get 读取最新内容，并把返回的「修订」(rev) 作为 baseRev 传入；若提示冲突，请重新 notes_get 读取最新内容后再追加。',
      parameters: {
        id: { type: 'string', required: true, description: '笔记 ID 或 dsh-note:<id> 提及' },
        content: { type: 'string', required: true, description: '要追加的 Markdown 内容' },
        baseRev: {
          type: 'string',
          description: '可选但建议传。先调用 notes_get 拿到最新「修订」(rev)，作为 baseRev 传入可避免覆盖同时在别处发生的修改；冲突时会被拒绝。',
        },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(args) {
        return call(async () => {
          try {
            const note = await service.append(
              args.id,
              args.content,
              args.baseRev === undefined ? {} : { baseRev: args.baseRev },
            )
            return formatNote(note)
          } catch (error) {
            throw conflictToolError(error)
          }
        })
      },
    }),
  )

  registerTool(
    defineTool({
      name: 'notes_restore',
      description: '把回收站里的一篇笔记恢复到笔记列表。',
      parameters: {
        id: { type: 'string', required: true, description: '笔记 ID 或 dsh-note:<id> 提及' },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(args) {
        return call(async () => formatNote(await service.restore(args.id)))
      },
    }),
  )

  registerTool(
    defineTool({
      name: 'notes_delete',
      description:
        '把笔记移入回收站（可恢复）。AI 只能移入回收站，不能彻底删除；即使用户要求“彻底删除”，也不要传 permanent，而应请用户到右侧栏「回收站」中手动彻底删除。',
      parameters: {
        id: { type: 'string', required: true, description: '笔记 ID 或 dsh-note:<id> 提及' },
        permanent: {
          type: 'boolean',
          description: '禁止使用：AI 不能彻底删除笔记，传 true 会被拒绝并提示用户到回收站手动彻底删除；默认 false 移入回收站。',
        },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(args) {
        if (args.permanent === true) {
          throw new NotesError('bad_request', 'AI 不能彻底删除笔记；请用户到回收站中手动彻底删除')
        }
        return call(async () => {
          const result = await service.delete(args.id, { permanent: false })
          return `已把笔记 ${result.id} 移入回收站（可用 notes_restore 恢复）`
        })
      },
    }),
  )

  registerTool(
    defineTool({
      name: 'notes_tag',
      description: '给笔记添加或移除标签。标签不存在时会自动成为新标签；不会影响其他笔记。',
      parameters: {
        id: { type: 'string', required: true, description: '笔记 ID 或 dsh-note:<id> 提及' },
        add: { type: 'array', items: { type: 'string' }, description: '要添加的标签（不含 #）' },
        remove: { type: 'array', items: { type: 'string' }, description: '要移除的标签' },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(args) {
        if (!args.add?.length && !args.remove?.length) {
          throw new NotesError('bad_request', '至少提供 add 或 remove 之一')
        }
        return call(async () => formatNote(await service.tag(args.id, { add: args.add, remove: args.remove })))
      },
    }),
  )

  ctx.effect(() => () => {
    if (typeof disposeRpc === 'function') disposeRpc()
  })
  ctx.effect(() => () => {
    for (const dispose of toolDisposers.splice(0)) {
      if (typeof dispose === 'function') dispose()
    }
  })
}
