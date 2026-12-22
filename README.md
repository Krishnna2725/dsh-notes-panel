<p align="center">
  <img src="icon.png" width="112" height="112" alt="侧栏笔记图标">
</p>

<h1 align="center">侧栏笔记 · dsh-notes-panel</h1>

<p align="center"><strong>放在 DSH 右侧栏的极简 Markdown 笔记：功能够用、全本地保存，支持 AI 感知当前页、@ 引用与直接读写。</strong></p>

<p align="center">
  <a href="#核心特性">核心特性</a> ·
  <a href="#安装">安装</a> ·
  <a href="#日常使用">日常使用</a> ·
  <a href="#ai-协作">AI 协作</a> ·
  <a href="#数据与隐私">数据与隐私</a> ·
  <a href="#开发">开发</a>
</p>

---

在 DeepSeek Harness 每个会话的右侧栏里放一本干净的 Markdown 笔记：没做复杂的知识库和同步体系，只留日常真用得上的编辑、图片标注、标签和回收站，并顺手接好了和 AI 的配合。

<p align="center">
  <img src="screenshots/01-notes-overview.png" alt="笔记总览：列表、标签与右侧栏编辑器" width="860">
</p>

## 核心特性

- **极简够用的编辑**：所见即所得 Markdown，支持标题、列表、待办、表格、代码块、Mermaid 图、图片、块拖拽和自动保存；跟随 DSH 深浅色主题。
- **图片内联标注**：不用跳出应用，直接在笔记里画笔、框选、拉箭头、加文字，保存即合成新图，右键可复制带标注的结果。
- **输入栏 `@` 快捷引用**：聊天框输入 `@` 就能搜笔记并插入引用，点击消息里的引用链接还能跳回右侧对应笔记。
- **感知当前编辑页**：不用每次报标题或复制粘贴，直接说「看下我右边正在编辑的这篇」，AI 会通过 `notes_current` 定位当前会话打开的笔记（有未保存改动也会提醒）。
- **AI 按需阅读与管理**：自带 9 个 `notes_*` 工具，支持查、读、建、改、追加、打标签、移入回收站和恢复；平时不会后台扫目录或往对话里塞内容，修改带修订号检查，且 AI 无权彻底删除笔记。
- **全本地、跨工作区共用**：纯文本 Markdown + YAML front matter，存在默认工作区的 `notes/` 下，无云同步、无遥测、不主动联网。

## 安装

环境要求：DSH `>= 0.2.2-rc.3 < 0.3.0`，Node.js 20+。桌面端与 Web 端均可用。

**方式一：DSH Market 安装**

在插件市场搜索 **`dsh-notes-panel`** 直接安装。

**方式二：从 GitHub 安装**

```bash
dsh plugin add github:Krishnna2725/dsh-notes-panel
```

**方式三：本地源码安装（开发用）**

```bash
git clone https://github.com/Krishnna2725/dsh-notes-panel.git
dsh plugin --profile <your-profile> add ./dsh-notes-panel
```

仓库已包含构建好的 `lib/`，安装后无需再构建。

启用后，在任意会话右侧栏点 **＋** → **笔记**，或从「开始」页卡片进入。打开一次后会记住这个标签页。

## 日常使用

### 列表、搜索与切换

- 左侧列表显示标题、摘要和标签，支持按标题 / 正文 / 标签搜索与点击标签筛选。
- 新建笔记默认叫「未命名笔记」，输入标题后文件名会跟随变化（笔记 ID 不变）。
- 点击顶部面包屑，或悬停约 1 秒，可展开「最近更新」下拉，在最近改动的 10 篇笔记间快速切换。
- AI 或外部编辑器改动磁盘上的当前笔记后，面板约 4 秒内会自动载入最新内容并刷新列表；若本地有未保存修改不会强行覆盖，可选择覆盖、重载或另存为。

![从顶部面包屑展开「最近更新」下拉](screenshots/02-recent-notes.png)

*从顶部面包屑展开「最近更新」下拉，在最近改动的笔记间快速切换。*

### 编辑器与工具栏

停止输入约 1.2 秒自动保存，顶部显示保存状态。顶部单行工具栏收纳常用命令：

| 入口 | 内容 |
| --- | --- |
| 正文 ▾ | 正文、标题 1–6 |
| 格式 | 加粗、斜体、删除线、行内代码、链接 |
| 列表 | 项目符号、编号、待办清单 |
| 表格 ▾ | 光标在表格内时出现：增删行列、删除表格 |
| 插入 ▾ | 图片、表格（8×8 选择器）、代码块、Mermaid、引用、分割线 |

空行输入 `/` 可打开插入菜单；选中文本会出现气泡菜单。

### 块操作与 Mermaid

- **块把手**：悬停段落左侧出现三横线把手，拖动可上下移动（`Esc` 取消）；单击可打开块菜单（转换类型、复制、上下移、下方插入、删除，图片块可直接进入标注）。
- **Mermaid**：支持编辑源码、复制源码和重试。采用按需懒渲染与本机缓存，含图笔记打开时正文先出，大图也不拖慢打开速度。

![Markdown 正文与 Mermaid 图](screenshots/03-sop-markdown.png)

*Markdown 正文与 Mermaid 图混排。*

### 图片与内联标注

插入的图片复制到 `notes/assets/YYYY/MM/`，正文以相对路径引用。图片工具条提供 **标注 / 替换 / 删除**，右键图片可 **复制图片**（保存过标注后复制的是合成图）。

点「标注」打开内联标注层：

- 支持实心画笔、矩形、椭圆、箭头、直线、文字、橡皮擦和 6 种常用色；切换到「鼠标」工具可选中对象拖动、缩放、旋转，双击文字重新编辑。
- 绘制限制在图片范围内，超出部分自动裁剪。
- 支持撤销 / 重做、清空、恢复原图。保存时合成为新的 PNG 并替换正文引用，原图保留在 `assets/`。

![图片内联标注：框选、文字和颜色](screenshots/04-image-annotation.png)

*图片内联标注：直接在笔记里框选、标重点。*

### 标签与回收站

- 选中笔记后在页头添加或移除标签；列表顶部按标签筛选。
- 删除笔记只是移入 `notes/trash/`，在回收站中可只读预览、恢复或手动彻底删除（二次确认，不可恢复）。

## AI 协作

插件**不会**把笔记注入系统提示词，也不会后台扫描 `notes/`。只有下面三种情况 AI 才会接触笔记：

1. **输入栏 `@` 引用**：在输入框打 `@`，从「笔记」分组里选一篇（发送给模型的是 `[@标题](dsh-note:<id>)`）。点击消息里的引用可直接打开右侧栏并跳回该笔记。
2. **直接聊当前页**：说「看下我右边打开的这篇 / 当前笔记」，AI 会调用 `notes_current` 读取当前会话右侧面板状态（含标题、ID、修订号、编辑/预览状态及是否有未保存改动）。
3. **让它帮你搜、记、改**：用自然语言让 AI 新建、追加、整理、打标签或移入回收站。

![输入 @ 弹出笔记列表](screenshots/06-note-picker.png)

*在输入框输入 `@`，从「笔记」分组里选一篇。*

![笔记引用已插入输入框](screenshots/07-note-reference-ready.png)

*选中后，笔记会作为引用插入输入框；发送后模型收到对应的 `dsh-note:` 链接。*

### 工具一览

| 工具 | 作用 |
| --- | --- |
| `notes_current` | 查看当前会话右侧面板正在打开 / 编辑的笔记状态 |
| `notes_list` | 按关键词、标签或状态（正常 / 回收站 / 全部）列出笔记 |
| `notes_get` | 读取完整 Markdown 正文、元信息与修订号（`rev`） |
| `notes_create` | 新建笔记（标题、正文、标签） |
| `notes_update` | 替换标题、正文或整体标签（需先 `notes_get` 并传 `baseRev` 防冲突） |
| `notes_append` | 在末尾追加 Markdown（建议传 `baseRev`） |
| `notes_tag` | 添加或移除标签 |
| `notes_restore` | 恢复回收站里的笔记 |
| `notes_delete` | 仅限移入回收站（AI 禁止 `permanent: true`，彻底删除需用户在回收站手动操作） |

### 关于 AI 看图

`notes_get` 只返回 Markdown 文本，不会自动把图片像素塞进上下文；需要看图时，AI 按正文里的相对路径（`assets/...`）自行读取文件。保存过标注的笔记指向合成后的 PNG，因此 AI 看到的是图片范围内的标注结果，`annotations/` 中的标注元数据不会发给 AI。

## 数据与隐私

所有数据集中在默认工作区的 `notes/` 目录，所有工作区共用同一本笔记：

```text
<默认工作区>/notes/
├── 笔记标题-<id前8位>.md      # 普通 Markdown + YAML front matter
├── trash/                     # 回收站
├── assets/YYYY/MM/            # 插入与标注后的图片
├── annotations/<sha1>.json    # 标注数据（按图片内容哈希命名）
└── files/                     # 预留目录
```

- **路径来源**：优先读取 DSH 的 `~/.dsh/storages/workspace.json`（兼容 `DSH_HOME`），其次读取 `workspaceRegistry` 服务，最后回退到 `DSH_DEFAULT_WORKSPACE` 环境变量。
- **纯本地**：无云同步、无遥测、不主动请求外部网络；`notes/` 未加密，敏感内容请自行做好磁盘保护。
- **并发策略**：写入基于 `rev` 做冲突提示，不做自动合并；AI 修改已有笔记前须先读取最新修订号。
- **卸载**：移除插件不会删除 `notes/`，不再需要时可手动删除该目录。

## 已知限制

- 仅挂载单个默认工作区的 `notes/`，不支持多笔记库或按工作区隔离。
- 多窗口同时编辑同一篇时不提供自动合并，也不保留版本历史。
- GIF 等动图标注保存后会变为静态 PNG；超大图片保存时会按画布尺寸缩小。
- 永久删除笔记不会自动清理孤立的图片和标注文件；回收站只读预览，不会自动清空。
- 不提供云同步、端到端加密和多人协作。

## 开发

```bash
cd dsh-notes-panel
npm install
npm run build       # 构建 lib/index.js、lib/service.js、lib/client.js
npm test            # 运行数据层、块操作、表格、图片查看与 Markdown 往返测试
```

目录结构：

```text
src/
├── index.js                 # Host 插件：RPC 路由、工具与技能注册
├── service.js               # 笔记、标签、回收站、标注与并发控制
└── client/
    ├── index.jsx            # 右侧栏标签页、@ 引用来源与样式入口
    ├── Panel.jsx            # 列表、编辑器、回收站与标注调度
    ├── editor.jsx           # Tiptap 编辑器、工具栏、块菜单与拖拽
    ├── editor-extensions.jsx # 表格、Mermaid、图片与 Markdown 序列化
    ├── editor.css           # 编辑器样式
    ├── annotator.jsx        # Fabric 内联标注层
    ├── annotator.css        # 标注层样式
    ├── block-actions.js     # 块操作
    ├── table-actions.js     # 表格操作
    ├── icons.jsx            # lucide 图标映射
    ├── trigger.js           # @ 笔记插入、反跳与序列化
    └── api.js / utils.js / styles.css
skills/dsh-notes/SKILL.md    # AI 使用笔记工具的配套说明
locale/{en,zh}.json          # 插件市场标题与简介
tests/                       # 回归测试（Node + jsdom）
```

插件标识：包名 `dsh-notes-panel` · 技能名 `dsh-notes` · RPC 接口 `POST /api/dsh-notes`（同源、仅插件所有者）· 工具前缀 `notes_`。

## 第三方组件与许可

核心依赖：Tiptap（MIT）、ProseMirror（MIT）、tiptap-markdown（MIT）、Fabric.js（MIT）、Mermaid（MIT）、highlight.js（BSD-3-Clause）、lowlight（MIT）、lucide-react（ISC）、esbuild（MIT）。完整列表见 `package.json` 与 `package-lock.json`。

[MIT](LICENSE) © 2026 Krishnna2725
