// dsh-notes 数据层回归测试：乐观并发 rev、永久删除保护、annotation sidecar、
// RPC 包络与 AI 工具约束。普通 Node ESM，无第三方依赖。
//
// 运行：node tests/data.test.mjs（在 dsh-notes/ 目录下）

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NotesError, NotesService, noteRev } from '../src/service.js'
import { apply } from '../src/index.js'

const CONFLICT_MESSAGE = '这条笔记刚刚被更新过，请先查看最新内容再保存。'
const DELETE_ACTIVE_MESSAGE = '只能彻底删除回收站里的笔记'
const AI_PERMANENT_MESSAGE = 'AI 不能彻底删除笔记；请用户到回收站中手动彻底删除'

export function expectCode(error, code, messagePart) {
  assert.ok(
    error instanceof NotesError,
    `期望抛出 NotesError，实际是 ${error && error.constructor ? error.constructor.name : typeof error}: ${error && error.message}`,
  )
  assert.equal(error.code, code)
  if (messagePart !== undefined) {
    assert.ok(
      String(error.message).includes(messagePart),
      `错误信息 ${JSON.stringify(error.message)} 应包含 ${JSON.stringify(messagePart)}`,
    )
  }
  return true
}

export async function rejectsWith(fn, code, messagePart) {
  let caught
  try {
    await fn()
  } catch (error) {
    caught = error
  }
  assert.ok(caught, '期望调用抛出错误，但成功返回了')
  return expectCode(caught, code, messagePart)
}

async function makeImage(workspace, rel) {
  const abs = path.join(workspace, 'notes', ...rel.split('/'))
  await mkdir(path.dirname(abs), { recursive: true })
  await writeFile(abs, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
  return abs
}

function diskPath(workspace, note) {
  return path.join(workspace, note.path)
}

export async function main() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-notes-data-'))
  const svcWorkspace = path.join(root, 'svc-workspace')
  const rpcWorkspace = path.join(root, 'rpc-workspace')
  const roWorkspace = path.join(root, 'readonly-workspace')
  const home = path.join(root, 'home')
  const SESSION = 'sess-data-test'

  const savedEnv = {
    home: process.env.DSH_HOME,
    workspace: process.env.DSH_DEFAULT_WORKSPACE,
  }
  const failures = []
  let passed = 0

  try {
    await Promise.all([
      mkdir(svcWorkspace, { recursive: true }),
      mkdir(rpcWorkspace, { recursive: true }),
      mkdir(roWorkspace, { recursive: true }),
      mkdir(home, { recursive: true }),
    ])
    process.env.DSH_HOME = home
    process.env.DSH_DEFAULT_WORKSPACE = rpcWorkspace

    const svc = new NotesService(svcWorkspace)
    await svc.init()

    // ---- 用假的 ctx 驱动 src/index.js 的 RPC 与工具 -------------------------
    const tools = new Map()
    const routes = []
    const skillProviders = []
    const ctx = {
      get: () => undefined,
      connection: {
        fetch: {
          register(route) {
            routes.push(route)
            return () => {}
          },
        },
      },
      tools: {
        register(definition) {
          tools.set(definition.name, definition)
          return () => {}
        },
      },
      skills: {
        registerProvider(provider) {
          skillProviders.push(provider)
          return () => {}
        },
      },
      effect() {},
    }
    apply(ctx)

    const rpc = async (endpoint, payload = {}) => {
      const route = routes[0]
      assert.ok(route, 'dsh-notes 未注册 fetch 路由')
      const response = await route.fetch(
        new Request('http://localhost/api/dsh-notes', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint, payload }),
        }),
      )
      assert.equal(response.status, 200, `RPC ${endpoint} 应返回 HTTP 200 包络`)
      return response.json()
    }

    const runTool = async (name, args = {}, exec = { agent: { session: { id: SESSION } } }) => {
      const tool = tools.get(name)
      assert.ok(tool, `工具 ${name} 未注册`)
      return tool.execute(args, exec)
    }

    const tests = []
    const test = (name, fn) => tests.push({ name, fn })

    // ===================== 0. 列表摘要（excerpt） =====================

    test('excerpt：标题/图片/图表/纯文字/空笔记的列表摘要', async () => {
      const listRow = async (id) => {
        const listed = await svc.list({ status: 'active' })
        return listed.notes.find((n) => n.id === id)
      }

      const media = await svc.create({
        title: '图文笔记',
        content: '```mermaid\nflowchart TD\n  A[开始] --> B[结束]\n```\n\n# 等等大\n\n![](assets/2026/12/a.png)\n',
      })
      assert.equal((await listRow(media.id)).excerpt, '等等大 · Mermaid 图表 · 1 张图片')

      const imageOnly = await svc.create({ title: '只有图片', content: '![图](assets/2026/12/b.png)\n' })
      assert.equal((await listRow(imageOnly.id)).excerpt, '1 张图片')

      const titleOnly = await svc.create({ title: '只有标题', content: '' })
      assert.equal((await listRow(titleOnly.id)).excerpt, '暂无正文')

      const plain = await svc.create({ title: '纯文字', content: '## 小节\n\n普通正文 **加粗** 内容\n' })
      assert.equal((await listRow(plain.id)).excerpt, '小节 普通正文 加粗 内容')

      // 未命名且无正文时，service 返回空串，由 UI 显示为「空白笔记」。
      const blank = await svc.create({ title: '未命名笔记', content: '' })
      assert.equal((await listRow(blank.id)).excerpt, '')
    })

    // ===================== 1. rev / 乐观并发（service） =====================

    test('rev：create/get/list 返回稳定 rev，同内容 rev 一致，修改后变化', async () => {
      const a = await svc.create({ title: 'Rev Alpha', content: 'hello rev', tags: ['x', 'y'] })
      assert.equal(typeof a.rev, 'string')
      assert.match(a.rev, /^[0-9a-f]{16}$/)
      assert.equal(a.rev, noteRev({ title: 'Rev Alpha', content: 'hello rev', tags: ['x', 'y'] }))
      assert.equal(a.title, 'Rev Alpha')
      assert.equal(a.content, 'hello rev')

      const got = await svc.get(a.id)
      assert.equal(got.rev, a.rev, 'get 应返回与 create 相同的 rev')

      const listed = await svc.list({ status: 'all' })
      assert.equal(listed.workspace, svcWorkspace)
      const row = listed.notes.find((n) => n.id === a.id)
      assert.ok(row, 'list 应包含新笔记')
      assert.equal(row.rev, a.rev, 'list 每项应带 rev')
      assert.equal(row.content, undefined, 'list 不应带正文')

      const b = await svc.create({ title: 'Rev Alpha', content: 'hello rev', tags: ['x', 'y'] })
      assert.notEqual(b.id, a.id)
      assert.equal(b.rev, a.rev, '同内容（不同笔记）rev 应稳定一致')

      const c = await svc.update(a.id, { tags: ['x'] })
      assert.notEqual(c.rev, a.rev, 'tags 变化后 rev 应变化')
      assert.equal(c.rev, noteRev({ title: c.title, content: c.content, tags: c.tags }))
    })

    test('update：正确 baseRev 成功，rev 变化且落盘', async () => {
      const n1 = await svc.create({ title: 'Upd', content: 'CONTENT_ONE_7f3a', tags: ['t'] })
      const n2 = await svc.update(n1.id, { content: 'CONTENT_TWO_9b1c', baseRev: n1.rev })
      assert.equal(n2.content, 'CONTENT_TWO_9b1c')
      assert.notEqual(n2.rev, n1.rev)
      assert.equal(n2.rev, noteRev({ title: n2.title, content: n2.content, tags: n2.tags }))
      const again = await svc.get(n1.id)
      assert.equal(again.rev, n2.rev)
      assert.equal(again.content, 'CONTENT_TWO_9b1c')
      const raw = await readFile(diskPath(svc.workspace, n2), 'utf8')
      assert.ok(raw.includes('CONTENT_TWO_9b1c'))
    })

    test('update：错误/过期 baseRev → conflict，current 为最新，磁盘未被覆盖', async () => {
      const n1 = await svc.create({ title: 'Conflict Upd', content: 'C1_aa11', tags: ['t'] })
      const n2 = await svc.update(n1.id, { content: 'C2_bb22', baseRev: n1.rev })
      const file = diskPath(svc.workspace, n2)

      // 过期 rev（第一次读到、已更新后失效的 n1.rev）
      let err
      try {
        await svc.update(n1.id, { title: 'STALE_TITLE_cc33', content: 'STALE_CONTENT_dd44', baseRev: n1.rev })
      } catch (error) {
        err = error
      }
      assert.ok(err instanceof NotesError)
      assert.equal(err.code, 'conflict')
      assert.equal(err.message, CONFLICT_MESSAGE)
      assert.ok(err.details && err.details.current, 'details.current 应存在')
      assert.equal(err.details.current.id, n1.id)
      assert.equal(err.details.current.content, 'C2_bb22')
      assert.equal(err.details.current.title, 'Conflict Upd', '冲突时标题也不应被改动')
      assert.equal(err.details.current.rev, n2.rev)
      assert.equal(err.details.current.status, 'active')

      const raw = await readFile(file, 'utf8')
      assert.ok(raw.includes('C2_bb22'), '磁盘应保留最新内容')
      assert.ok(!raw.includes('STALE_CONTENT_dd44'), '磁盘不应写入冲突请求的内容')
      assert.ok(!raw.includes('STALE_TITLE_cc33'), '磁盘不应写入冲突请求的标题')

      // 完全错误的 rev
      const caught = await rejectsWith(
        () => svc.update(n1.id, { content: 'STALE2', baseRev: '0'.repeat(16) }),
        'conflict',
        CONFLICT_MESSAGE,
      )
      assert.ok(caught)
      // 空字符串 rev 也不匹配
      await rejectsWith(() => svc.update(n1.id, { content: 'STALE3', baseRev: '' }), 'conflict', CONFLICT_MESSAGE)
      assert.equal((await svc.get(n1.id)).content, 'C2_bb22')
      const rawAfter = await readFile(file, 'utf8')
      assert.ok(!rawAfter.includes('STALE2'))
      assert.ok(!rawAfter.includes('STALE3'))
    })

    test('update：不带 baseRev 保持旧行为', async () => {
      const n = await svc.create({ title: 'NoBase Upd', content: 'origin', tags: [] })
      const u = await svc.update(n.id, { title: 'NoBase Upd 2' })
      assert.equal(u.title, 'NoBase Upd 2')
      assert.equal(u.content, 'origin')
      // 显式 baseRev: undefined / null 视作未传
      const u2 = await svc.update(n.id, { title: 'NoBase Upd 3', baseRev: null })
      assert.equal(u2.title, 'NoBase Upd 3')
    })

    test('append：正确 baseRev 成功、rev 变化；错误 baseRev → conflict 且不落盘；无 baseRev 仍可用', async () => {
      const n1 = await svc.create({ title: 'Append', content: 'A_BASE_1a2b', tags: [] })
      const n2 = await svc.append(n1.id, 'A_TAIL_3c4d', { baseRev: n1.rev })
      assert.equal(n2.content, 'A_BASE_1a2b\nA_TAIL_3c4d')
      assert.notEqual(n2.rev, n1.rev)
      const file = diskPath(svc.workspace, n2)

      let err
      try {
        await svc.append(n1.id, 'A_STALE_5e6f', { baseRev: n1.rev })
      } catch (error) {
        err = error
      }
      assert.ok(err instanceof NotesError)
      assert.equal(err.code, 'conflict')
      assert.equal(err.message, CONFLICT_MESSAGE)
      assert.equal(err.details.current.content, 'A_BASE_1a2b\nA_TAIL_3c4d')
      assert.equal(err.details.current.rev, n2.rev)
      const raw = await readFile(file, 'utf8')
      assert.ok(raw.includes('A_TAIL_3c4d'))
      assert.ok(!raw.includes('A_STALE_5e6f'), '冲突的 append 不应写入磁盘')

      await rejectsWith(() => svc.append(n1.id, 'A_STALE2', { baseRev: '0'.repeat(16) }), 'conflict', CONFLICT_MESSAGE)
      assert.ok(!(await readFile(file, 'utf8')).includes('A_STALE2'))

      // 不带 baseRev 仍可追加
      const n3 = await svc.append(n1.id, 'A_FREE_7a8b')
      assert.equal(n3.content, 'A_BASE_1a2b\nA_TAIL_3c4d\nA_FREE_7a8b')
      assert.notEqual(n3.rev, n2.rev)
      // 空追加仍报 bad_request
      await rejectsWith(() => svc.append(n1.id, '   '), 'bad_request', '追加内容不能为空')
    })

    // ===================== 2. 永久删除保护（service） =====================

    test('永久删除：active 拒绝；移入回收站后 permanent 成功', async () => {
      const n = await svc.create({ title: 'Delete Me', content: 'DEADBEEF', tags: [] })
      const activeFile = diskPath(svc.workspace, n)
      await rejectsWith(
        () => svc.delete(n.id, { permanent: true }),
        'bad_state',
        DELETE_ACTIVE_MESSAGE,
      )
      assert.equal((await svc.get(n.id)).status, 'active', 'active 笔记应保持存在')
      assert.ok(existsSync(activeFile), 'active 笔记文件不应被删除')

      const trashed = await svc.delete(n.id)
      assert.deepEqual(trashed, { id: n.id, deleted: 'trash', trashed: true })
      assert.equal((await svc.get(n.id)).status, 'trashed')
      // 重复移入回收站幂等
      assert.deepEqual(await svc.delete(n.id), { id: n.id, deleted: 'trash', trashed: true })

      const gone = await svc.delete(n.id, { permanent: true })
      assert.deepEqual(gone, { id: n.id, deleted: 'permanent' })
      await rejectsWith(() => svc.get(n.id), 'not_found')
      const all = await svc.list({ status: 'all' })
      assert.ok(!all.notes.some((x) => x.id === n.id))
    })

    // ===================== 3. annotation sidecar（service） =====================

    test('annotation：保存/读取/覆盖/删除，路径规范化，original 保留，原图不改', async () => {
      const origAbs = await makeImage(svc.workspace, 'assets/2026/12/orig.png')
      const editedAbs = await makeImage(svc.workspace, 'assets/2026/12/edited.png')
      const origBytes = await readFile(origAbs)
      const editedBytes = await readFile(editedAbs)
      const ann1 = { version: 1, width: 640, height: 480, canvas: { objects: [{ type: 'rect', left: 1 }] } }
      const ann2 = { version: 1, width: 640, height: 480, canvas: { objects: [] } }
      const ann3 = { version: 1, width: 320, height: 240, canvas: { objects: [{ type: 'path' }] } }

      assert.equal(await svc.getAnnotation('assets/2026/12/edited.png'), null)
      assert.equal(await svc.getAnnotation('../secret.png'), null)

      // 保存到重写后的新图，original 指向原图
      const saved1 = await svc.saveAnnotation({
        src: 'assets/2026/12/edited.png',
        original: 'assets/2026/12/orig.png',
        annotation: ann1,
      })
      assert.deepEqual(saved1, { src: 'assets/2026/12/edited.png', original: 'assets/2026/12/orig.png' })
      const g1 = await svc.getAnnotation('assets/2026/12/edited.png')
      assert.deepEqual(g1, {
        src: 'assets/2026/12/edited.png',
        original: 'assets/2026/12/orig.png',
        annotation: ann1,
      })
      // notes/ 前缀与对象入参
      assert.deepEqual(await svc.getAnnotation({ src: 'notes/assets/2026/12/edited.png' }), g1)

      // 保存标注不修改任何图片文件
      assert.deepEqual(await readFile(origAbs), origBytes, '原图字节不应被修改')
      assert.deepEqual(await readFile(editedAbs), editedBytes, '重写图字节不应被修改')

      // 覆盖：不传 original 时保留已有 original；src 传 notes/ 前缀会被规范化
      const saved2 = await svc.saveAnnotation({ src: 'notes/assets/2026/12/edited.png', annotation: ann2 })
      assert.deepEqual(saved2, { src: 'assets/2026/12/edited.png', original: 'assets/2026/12/orig.png' })
      const g2 = await svc.getAnnotation('assets/2026/12/edited.png')
      assert.deepEqual(g2, {
        src: 'assets/2026/12/edited.png',
        original: 'assets/2026/12/orig.png',
        annotation: ann2,
      })

      // sidecar 文件名 = sha1(归一化 src).json
      const metaFile = path.join(
        svc.workspace,
        'notes',
        'annotations',
        `${createHash('sha1').update('assets/2026/12/edited.png').digest('hex')}.json`,
      )
      assert.ok(existsSync(metaFile), 'annotation sidecar 应存在')
      const meta = JSON.parse(await readFile(metaFile, 'utf8'))
      assert.equal(meta.src, 'assets/2026/12/edited.png')
      assert.equal(meta.version, 1)
      assert.equal(meta.original, 'assets/2026/12/orig.png')

      // src === original：原图被就地重写后，记录仍可读
      const saved3 = await svc.saveAnnotation({ src: 'notes/assets/2026/12/orig.png', annotation: ann3 })
      assert.deepEqual(saved3, { src: 'assets/2026/12/orig.png', original: 'assets/2026/12/orig.png' })
      await writeFile(origAbs, Buffer.from('overwritten-original-bytes'))
      const g3 = await svc.getAnnotation('assets/2026/12/orig.png')
      assert.deepEqual(g3, {
        src: 'assets/2026/12/orig.png',
        original: 'assets/2026/12/orig.png',
        annotation: ann3,
      })

      // 删除
      assert.deepEqual(await svc.deleteAnnotation('assets/2026/12/edited.png'), { removed: true })
      assert.equal(await svc.getAnnotation('assets/2026/12/edited.png'), null)
      assert.deepEqual(await svc.deleteAnnotation('assets/2026/12/edited.png'), { removed: false })
      // 删除 edited 的标注不影响 orig 的记录
      assert.deepEqual(await svc.getAnnotation('assets/2026/12/orig.png'), g3)
      assert.ok(!existsSync(metaFile), '删除后 sidecar 文件应移除')
    })

    test('annotation：路径越界/绝对路径/非图片拒绝，且不改写已有记录', async () => {
      const before = await svc.getAnnotation('assets/2026/12/orig.png')
      assert.ok(before && before.annotation, '前置：orig 应有标注记录')

      const badSrcs = [
        '../secret.png',
        'assets/../secret.png',
        'assets/2026/../../secret.png',
        'assets/2026/12/../../../assets/2026/12/orig.png',
        'notes/../secret.png',
        'notes/../../secret.png',
        '/etc/passwd.png',
        'C:/Windows/win.png',
        'assets\\..\\secret.png',
        '',
        '   ',
      ]
      for (const src of badSrcs) {
        let err
        try {
          await svc.saveAnnotation({ src, annotation: { version: 1 } })
        } catch (error) {
          err = error
        }
        assert.ok(err instanceof NotesError, `src=${JSON.stringify(src)} 应被拒绝`)
        assert.equal(err.code, 'bad_request', `src=${JSON.stringify(src)}`)
        assert.equal(err.details.field, 'src', `src=${JSON.stringify(src)}`)
      }

      // original 越界 / 不存在
      let err
      try {
        await svc.saveAnnotation({
          src: 'assets/2026/12/orig.png',
          original: '../secret.png',
          annotation: { version: 1 },
        })
      } catch (error) {
        err = error
      }
      assert.ok(err instanceof NotesError)
      assert.equal(err.code, 'bad_request')
      assert.equal(err.details.field, 'original')

      await rejectsWith(
        () => svc.saveAnnotation({ src: 'assets/2026/12/orig.png', original: 'assets/2026/12/missing.png', annotation: { version: 1 } }),
        'bad_request',
        '图片文件不存在',
      )

      // 越界失败不改写已有记录
      assert.deepEqual(await svc.getAnnotation('assets/2026/12/orig.png'), before)

      // delete 的非法路径
      await rejectsWith(
        () => svc.deleteAnnotation('../secret.png'),
        'bad_request',
        'src 必须是 notes/assets 下的图片相对路径',
      )
      await rejectsWith(
        () => svc.deleteAnnotation('assets/2026/12/note.txt'),
        'bad_request',
        'src 必须是 notes/assets 下的图片相对路径',
      )
    })

    test('annotation：非图片、缺失文件与非法 annotation 拒绝', async () => {
      const dir = path.join(svc.workspace, 'notes', 'assets', '2026', '12')
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, 'note.txt'), 'plain text')

      await rejectsWith(
        () => svc.saveAnnotation({ src: 'assets/2026/12/note.txt', annotation: { version: 1 } }),
        'bad_request',
        '图片相对路径',
      )
      await rejectsWith(
        () => svc.saveAnnotation({ src: 'assets/2026/12/missing.png', annotation: { version: 1 } }),
        'bad_request',
        '图片文件不存在',
      )
      assert.equal(await svc.getAnnotation('assets/2026/12/note.txt'), null)
      assert.equal(await svc.getAnnotation('assets/2026/12/missing.png'), null)

      // annotation 必须是可 JSON.stringify 的对象
      await rejectsWith(
        () => svc.saveAnnotation({ src: 'assets/2026/12/orig.png', annotation: null }),
        'bad_request',
        'Fabric 标注 JSON 对象',
      )
      await rejectsWith(
        () => svc.saveAnnotation({ src: 'assets/2026/12/orig.png', annotation: [1, 2] }),
        'bad_request',
        'Fabric 标注 JSON 对象',
      )
      await rejectsWith(
        () => svc.saveAnnotation({ src: 'assets/2026/12/orig.png', annotation: 'not-an-object' }),
        'bad_request',
        'Fabric 标注 JSON 对象',
      )
      const circular = { version: 1, width: 1, height: 1, canvas: {} }
      circular.canvas.self = circular
      await rejectsWith(
        () => svc.saveAnnotation({ src: 'assets/2026/12/orig.png', annotation: circular }),
        'bad_request',
        '无法序列化',
      )

      // 3MB 上限
      const big = { version: 1, width: 1, height: 1, canvas: 'x'.repeat(3 * 1024 * 1024) }
      await rejectsWith(
        () => svc.saveAnnotation({ src: 'assets/2026/12/orig.png', annotation: big }),
        'too_large',
        '标注数据过大',
      )

      // 以上失败后，原有标注记录仍在
      const still = await svc.getAnnotation('assets/2026/12/orig.png')
      assert.ok(still && still.annotation && still.annotation.version === 1)
    })

    test('annotation：只读操作不创建目录/文件', async () => {
      const ro = new NotesService(roWorkspace)
      const notesDir = path.join(roWorkspace, 'notes')
      assert.equal(await ro.getAnnotation('assets/2026/12/none.png'), null)
      assert.equal(await ro.getAnnotation('../secret.png'), null)
      assert.equal(await ro.getAnnotation('notes/assets/x.txt'), null)
      assert.deepEqual(await ro.deleteAnnotation('assets/2026/12/none.png'), { removed: false })
      await rejectsWith(() => ro.deleteAnnotation('../secret.png'), 'bad_request', 'src 必须是 notes/assets 下的图片相对路径')
      assert.equal(existsSync(notesDir), false, '只读操作不应创建 notes/ 目录')
    })

    // ===================== 4. RPC 契约 =====================

    test('RPC：rev 暴露；update/append 的 baseRev、conflict 与 details.current', async () => {
      const created = await rpc('create', { title: 'RPC Note', content: 'RPC_V1_3f9a', tags: ['rpc'] })
      assert.equal(created.ok, true)
      const note = created.value
      assert.match(note.rev, /^[0-9a-f]{16}$/)
      assert.equal(note.content, 'RPC_V1_3f9a')

      const got = await rpc('get', { id: note.id })
      assert.equal(got.ok, true)
      assert.equal(got.value.rev, note.rev)
      assert.equal(got.value.content, 'RPC_V1_3f9a')
      assert.equal(got.value.status, 'active')

      const listed = await rpc('list', { status: 'all' })
      assert.equal(listed.ok, true)
      const row = listed.value.notes.find((n) => n.id === note.id)
      assert.ok(row)
      assert.equal(row.rev, note.rev, 'RPC list 的笔记应带 rev')

      // update 缺 baseRev → bad_request，不写盘
      const noRev = await rpc('update', { id: note.id, content: 'RPC_SHOULD_NOT_WRITE' })
      assert.equal(noRev.ok, false)
      assert.equal(noRev.error.code, 'bad_request')
      assert.ok(noRev.error.message.includes('baseRev'))

      // 正确 baseRev + patch 形式
      const updated = await rpc('update', { id: note.id, patch: { content: 'RPC_V2_7c1d' }, baseRev: note.rev })
      assert.equal(updated.ok, true)
      assert.equal(updated.value.content, 'RPC_V2_7c1d')
      assert.notEqual(updated.value.rev, note.rev)
      const rev2 = updated.value.rev
      const diskFile = diskPath(rpcWorkspace, updated.value)
      assert.ok((await readFile(diskFile, 'utf8')).includes('RPC_V2_7c1d'))

      // 过期 baseRev（扁平字段形式）→ conflict，details.current 为最新完整笔记
      const stale = await rpc('update', {
        id: note.id,
        title: 'RPC_STALE_TITLE',
        content: 'RPC_STALE_9e2f',
        baseRev: note.rev,
      })
      assert.equal(stale.ok, false)
      assert.equal(stale.error.code, 'conflict')
      assert.equal(stale.error.message, CONFLICT_MESSAGE)
      assert.ok(stale.error.details && stale.error.details.current)
      assert.equal(stale.error.details.current.id, note.id)
      assert.equal(stale.error.details.current.content, 'RPC_V2_7c1d')
      assert.equal(stale.error.details.current.title, 'RPC Note')
      assert.equal(stale.error.details.current.rev, rev2)
      const raw = await readFile(diskFile, 'utf8')
      assert.ok(raw.includes('RPC_V2_7c1d'))
      assert.ok(!raw.includes('RPC_STALE_9e2f'), '冲突时磁盘内容不应被覆盖')
      assert.ok(!raw.includes('RPC_SHOULD_NOT_WRITE'), '缺 baseRev 时不应写盘')

      // append 缺 baseRev → bad_request
      const appendNoRev = await rpc('append', { id: note.id, addition: 'RPC_APPEND_BAD' })
      assert.equal(appendNoRev.ok, false)
      assert.equal(appendNoRev.error.code, 'bad_request')
      assert.ok(appendNoRev.error.message.includes('baseRev'))
      assert.ok(!(await readFile(diskFile, 'utf8')).includes('RPC_APPEND_BAD'))

      // append 正确 baseRev（addition）
      const appended = await rpc('append', { id: note.id, addition: 'RPC_TAIL_4a5b', baseRev: rev2 })
      assert.equal(appended.ok, true)
      assert.ok(appended.value.content.endsWith('RPC_TAIL_4a5b'))
      const rev3 = appended.value.rev
      assert.notEqual(rev3, rev2)

      // append 过期 baseRev → conflict，current 为最新
      const appendStale = await rpc('append', { id: note.id, addition: 'RPC_APPEND_STALE', baseRev: rev2 })
      assert.equal(appendStale.ok, false)
      assert.equal(appendStale.error.code, 'conflict')
      assert.equal(appendStale.error.message, CONFLICT_MESSAGE)
      assert.equal(appendStale.error.details.current.rev, rev3)
      assert.ok(appendStale.error.details.current.content.endsWith('RPC_TAIL_4a5b'))
      assert.ok(!(await readFile(diskFile, 'utf8')).includes('RPC_APPEND_STALE'))

      // 旧客户端的 content 别名 + 新 baseRev 仍可用
      const legacy = await rpc('append', { id: note.id, content: 'RPC_LEGACY_6c7d', baseRev: rev3 })
      assert.equal(legacy.ok, true)
      assert.ok(legacy.value.content.endsWith('RPC_LEGACY_6c7d'))
    })

    test('RPC：delete permanent 仅限回收站，错误 details 保留', async () => {
      const created = await rpc('create', { title: 'RPC Trash', content: 'TRASH_ME', tags: [] })
      assert.equal(created.ok, true)
      const { id } = created.value

      const denied = await rpc('delete', { id, permanent: true })
      assert.equal(denied.ok, false)
      assert.equal(denied.error.code, 'bad_state')
      assert.equal(denied.error.message, DELETE_ACTIVE_MESSAGE)
      assert.deepEqual(denied.error.details, { id, status: 'active' })
      assert.equal((await rpc('get', { id })).ok, true, '被拒绝后 active 笔记仍在')

      const trashed = await rpc('delete', { id })
      assert.equal(trashed.ok, true)
      assert.deepEqual(trashed.value, { id, deleted: 'trash', trashed: true })
      assert.equal((await rpc('get', { id })).value.status, 'trashed')

      const gone = await rpc('delete', { id, permanent: true })
      assert.equal(gone.ok, true)
      assert.deepEqual(gone.value, { id, deleted: 'permanent' })
      const after = await rpc('get', { id })
      assert.equal(after.ok, false)
      assert.equal(after.error.code, 'not_found')
    })

    test('RPC：annotation 端点与错误 details', async () => {
      await makeImage(rpcWorkspace, 'assets/2026/12/rpc-orig.png')
      await makeImage(rpcWorkspace, 'assets/2026/12/rpc-edited.png')
      const ann = { version: 1, width: 200, height: 100, canvas: { objects: [{ type: 'ellipse' }] } }

      const before = await rpc('getAnnotation', { src: 'assets/2026/12/rpc-edited.png' })
      assert.equal(before.ok, true)
      assert.equal(before.value, null)

      const saved = await rpc('saveAnnotation', {
        src: 'assets/2026/12/rpc-edited.png',
        original: 'assets/2026/12/rpc-orig.png',
        annotation: ann,
      })
      assert.equal(saved.ok, true)
      assert.deepEqual(saved.value, { src: 'assets/2026/12/rpc-edited.png', original: 'assets/2026/12/rpc-orig.png' })

      const got = await rpc('getAnnotation', { src: 'assets/2026/12/rpc-edited.png' })
      assert.equal(got.ok, true)
      assert.deepEqual(got.value, {
        src: 'assets/2026/12/rpc-edited.png',
        original: 'assets/2026/12/rpc-orig.png',
        annotation: ann,
      })

      const bad = await rpc('saveAnnotation', { src: '../escape.png', annotation: ann })
      assert.equal(bad.ok, false)
      assert.equal(bad.error.code, 'bad_request')
      assert.equal(bad.error.details.field, 'src')

      const missing = await rpc('saveAnnotation', { src: 'assets/2026/12/rpc-missing.png', annotation: ann })
      assert.equal(missing.ok, false)
      assert.equal(missing.error.code, 'bad_request')
      assert.ok(missing.error.message.includes('图片文件不存在'))

      const removed = await rpc('deleteAnnotation', { src: 'assets/2026/12/rpc-edited.png' })
      assert.equal(removed.ok, true)
      assert.deepEqual(removed.value, { removed: true })
      const after = await rpc('getAnnotation', { src: 'assets/2026/12/rpc-edited.png' })
      assert.equal(after.ok, true)
      assert.equal(after.value, null)
    })

    // ===================== 5. AI 工具契约 =====================

    test('工具 schema：notes_update 必填 baseRev、notes_append 可选、notes_delete 不引导永久删除', async () => {
      const updateTool = tools.get('notes_update')
      assert.ok(updateTool.parameters.required.includes('baseRev'), 'notes_update schema 应要求 baseRev')
      assert.ok(updateTool.parameters.properties.baseRev)
      assert.ok(updateTool.description.includes('notes_get'))
      assert.ok(updateTool.description.includes('baseRev'))

      const appendTool = tools.get('notes_append')
      assert.ok(appendTool.parameters.properties.baseRev, 'notes_append schema 应暴露 baseRev')
      assert.ok(!appendTool.parameters.required.includes('baseRev'), 'notes_append 的 baseRev 应为可选')
      assert.ok(appendTool.description.includes('notes_get'))

      const deleteTool = tools.get('notes_delete')
      assert.ok(deleteTool.description.includes('回收站'))
      assert.ok(!deleteTool.description.includes('才传 permanent'), 'notes_delete 不应引导 permanent=true')
    })

    test('工具：notes_get/list 带修订；update/append 的 baseRev 与冲突提示；delete 禁止永久删除', async () => {
      const createOut = await runTool('notes_create', { title: 'AI Note', content: 'hello ai', tags: ['ai'] })
      const id = /^ID: (.+)$/m.exec(createOut)[1].trim()
      const rev1 = /^修订: ([0-9a-f]{16})$/m.exec(createOut)[1]
      assert.ok(createOut.includes('已创建笔记'))

      // notes_get 输出修订
      const getOut1 = await runTool('notes_get', { id })
      assert.match(getOut1, /^标题: AI Note$/m)
      assert.match(getOut1, /^ID: /m)
      assert.match(getOut1, new RegExp(`^修订: ${rev1}$`, 'm'))
      assert.ok(getOut1.includes('hello ai'))

      // notes_list 每行带修订
      const listOut = await runTool('notes_list', {})
      const listLine = listOut.split('\n').find((line) => line.includes(id))
      assert.ok(listLine, 'notes_list 应列出 AI Note')
      assert.ok(listLine.includes(`修订: ${rev1}`), `notes_list 行应带修订: ${listLine}`)

      // notes_update 缺 baseRev → 可读错误，提示先 notes_get
      let err
      try {
        await runTool('notes_update', { id, content: 'SHOULD_NOT_WRITE' })
      } catch (error) {
        err = error
      }
      assert.ok(err instanceof NotesError, '缺 baseRev 应抛 NotesError')
      assert.equal(err.code, 'bad_request')
      assert.ok(err.message.includes('缺少 baseRev'))
      assert.ok(err.message.includes('notes_get'))
      assert.ok((await runTool('notes_get', { id })).includes('hello ai'), '缺 baseRev 不应改写笔记')

      // 空白 baseRev 同样拒绝
      await rejectsWith(() => runTool('notes_update', { id, content: 'SHOULD_NOT_WRITE', baseRev: '   ' }), 'bad_request', '缺少 baseRev')

      // 过期/错误 baseRev → conflict，提示已被更新/重新读取，且带当前 rev
      let conflictErr
      try {
        await runTool('notes_update', { id, content: 'STALE_TOOL', baseRev: '0'.repeat(16) })
      } catch (error) {
        conflictErr = error
      }
      assert.ok(conflictErr instanceof NotesError)
      assert.equal(conflictErr.code, 'conflict')
      assert.ok(conflictErr.message.includes('已被更新'), conflictErr.message)
      assert.ok(conflictErr.message.includes('重新读取'), conflictErr.message)
      assert.ok(conflictErr.message.includes(rev1), conflictErr.message)
      assert.ok(conflictErr.details.current && conflictErr.details.current.rev === rev1)
      assert.ok((await runTool('notes_get', { id })).includes('hello ai'), '冲突不应改写笔记')

      // 正确 baseRev → 成功，返回新修订
      const updOut = await runTool('notes_update', { id, content: 'hello ai v2', baseRev: rev1 })
      const rev2 = /^修订: ([0-9a-f]{16})$/m.exec(updOut)[1]
      assert.notEqual(rev2, rev1)
      assert.ok(updOut.includes('hello ai v2'))
      const getOut2 = await runTool('notes_get', { id })
      assert.ok(getOut2.includes(`修订: ${rev2}`))
      assert.ok(getOut2.includes('hello ai v2'))

      // notes_append：过期 baseRev → conflict；正确 baseRev → 成功；不带 baseRev → 仍可用
      let appendErr
      try {
        await runTool('notes_append', { id, content: 'APPEND_STALE', baseRev: rev1 })
      } catch (error) {
        appendErr = error
      }
      assert.ok(appendErr instanceof NotesError)
      assert.equal(appendErr.code, 'conflict')
      assert.ok(appendErr.message.includes('已被更新') && appendErr.message.includes('重新读取'))
      assert.ok(!(await runTool('notes_get', { id })).includes('APPEND_STALE'))

      const appOut = await runTool('notes_append', { id, content: 'APPEND_TAIL', baseRev: rev2 })
      const rev3 = /^修订: ([0-9a-f]{16})$/m.exec(appOut)[1]
      assert.notEqual(rev3, rev2)
      assert.ok(appOut.includes('APPEND_TAIL'))
      assert.ok((await runTool('notes_get', { id })).includes('hello ai v2\nAPPEND_TAIL'))

      const appFree = await runTool('notes_append', { id, content: 'APPEND_FREE' })
      const rev4 = /^修订: ([0-9a-f]{16})$/m.exec(appFree)[1]
      assert.notEqual(rev4, rev3)
      assert.ok(appFree.includes('APPEND_FREE'))

      // notes_tag 仍工作并更新修订
      const tagOut = await runTool('notes_tag', { id, add: ['urgent'] })
      const rev5 = /^修订: ([0-9a-f]{16})$/m.exec(tagOut)[1]
      assert.notEqual(rev5, rev4)
      assert.ok(tagOut.includes('urgent'))

      // notes_current：带「修订」；dirty 时注明对应上次保存版本
      const pres = await rpc('presence', {
        sessionId: SESSION,
        open: true,
        noteId: id,
        status: 'active',
        view: 'editor',
        mode: 'edit',
        dirty: false,
        visible: true,
        title: 'AI Note',
      })
      assert.equal(pres.ok, true)
      const curOut = await runTool('notes_current', {})
      assert.match(curOut, new RegExp(`^修订: ${rev5}$`, 'm'), `notes_current 应带修订: ${curOut}`)
      assert.ok(curOut.includes(id))

      await rpc('presence', {
        sessionId: SESSION,
        open: true,
        noteId: id,
        status: 'active',
        view: 'editor',
        mode: 'edit',
        dirty: true,
        visible: true,
        title: 'AI Note 草稿',
      })
      const curDirty = await runTool('notes_current', {})
      assert.ok(curDirty.includes('有未保存改动'))
      assert.ok(curDirty.includes('上次保存'))
      assert.ok(curDirty.includes('面板标题（可能尚未保存）: AI Note 草稿'))
      assert.match(curDirty, new RegExp(`^修订: ${rev5}$`, 'm'))

      // notes_delete：AI 不能彻底删除（active 与 trashed 都拒绝）
      await rejectsWith(() => runTool('notes_delete', { id, permanent: true }), 'bad_request', AI_PERMANENT_MESSAGE)
      assert.ok((await runTool('notes_get', { id })).includes('hello ai v2'), '拒绝后笔记仍存在')

      const delOut = await runTool('notes_delete', { id })
      assert.ok(delOut.includes('移入回收站'))
      const trashed = await rpc('get', { id })
      assert.equal(trashed.value.status, 'trashed')
      await rejectsWith(() => runTool('notes_delete', { id, permanent: true }), 'bad_request', AI_PERMANENT_MESSAGE)
      await rejectsWith(
        () => runTool('notes_update', { id, content: 'TRASH_WRITE', baseRev: rev5 }),
        'bad_state',
        '回收站里的笔记不能直接编辑',
      )

      // 恢复后修订不变（内容未变）
      const restoreOut = await runTool('notes_restore', { id })
      assert.ok(restoreOut.includes(`修订: ${rev5}`), `恢复后应仍带修订: ${restoreOut}`)
      assert.ok((await runTool('notes_get', { id })).includes('hello ai v2'))

      // 清理 presence
      await rpc('presence', { sessionId: SESSION, clear: true })
    })

    // ===================== 6. SKILL.md 注册与内容 =====================

    test('SKILL.md：注册成功且包含 rev/baseRev、AI 禁止永久删除、标注说明', async () => {
      assert.equal(skillProviders.length, 1, '应注册一个 skill provider')
      const provider = skillProviders[0]()
      assert.equal(provider.name, 'dsh-notes')
      const summary = (await provider.list())[0]
      assert.equal(summary.name, 'dsh-notes')
      const skill = await provider.get({ rank: summary.rank, locator: summary.locator })
      const text = skill.content
      assert.ok(text.includes('baseRev'))
      assert.ok(text.includes('notes_get'))
      assert.ok(text.includes('冲突'))
      assert.ok(text.includes('AI 只能把笔记移入回收站，不能彻底删除'))
      assert.ok(text.includes('不要传 `permanent: true`'))
      assert.ok(text.includes('annotations'))
      assert.ok(text.includes('original'))
      assert.ok(!text.includes('才传 `permanent: true`'), '旧“才永久删除”指引应移除')
      assert.ok(!text.includes('才永久删除'), '旧“才永久删除”指引应移除')
    })

    // ---- 执行 -------------------------------------------------------------
    for (const { name, fn } of tests) {
      try {
        await fn()
        passed += 1
        console.log(`ok ${passed + failures.length} - ${name}`)
      } catch (error) {
        failures.push({ name, error })
        console.error(`not ok - ${name}`)
        console.error(error && error.stack ? error.stack : error)
      }
    }
  } finally {
    if (savedEnv.home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedEnv.home
    if (savedEnv.workspace === undefined) delete process.env.DSH_DEFAULT_WORKSPACE
    else process.env.DSH_DEFAULT_WORKSPACE = savedEnv.workspace
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }

  console.log(`\n${passed} passed, ${failures.length} failed`)
  if (failures.length > 0) {
    process.exitCode = 1
    for (const { name } of failures) console.error(`FAILED: ${name}`)
  }
  return failures.length
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  main().catch((error) => {
    console.error(error && error.stack ? error.stack : error)
    process.exitCode = 1
  })
}
