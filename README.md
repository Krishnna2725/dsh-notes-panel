<p align="center">
  <img src="icon.png" width="112" height="112" alt="侧栏笔记图标">
</p>

<h1 align="center">侧栏笔记 · Sidebar notes</h1>

<p align="center"><strong>在右侧栏里写 Markdown，让 AI 只看你点名的那一篇。</strong></p>

<p align="center">
  <a href="#安装">安装</a> ·
  <a href="#使用">使用</a> ·
  <a href="#让-ai-读写笔记">AI 读写</a> ·
  <a href="#数据与隐私">数据与隐私</a> ·
  <a href="#开发">开发</a>
</p>

---

侧栏笔记把一本 **Markdown 笔记**放进 DeepSeek Harness 每个会话的右侧栏：排版、写代码块、画 Mermaid 图、贴图，并且可以直接在笔记里标注图片。

笔记集中存放在默认工作区的 `notes/` 目录，所有工作区共用同一本笔记，不按会话或工作区隔离。AI **不会**自动读取或注入笔记；只有你明确让它看某一篇、或通过 `@` 点名一篇笔记时，它才会打开，并用配套的 `notes_*` 工具读取或修改。

## 安装

要求：DSH `>= 0.2.2-rc.3 < 0.3.0`，Node.js 20+。桌面端与 Web 端均可用。

插件市场收录后，可直接搜索 **dsh-notes-panel** 安装；也可以从 GitHub 安装：

```bash
dsh plugin add github:Krishnna2725/dsh-notes-panel
```

本地源码安装（开发时）：

```bash
git clone https://github.com/Krishnna2725/dsh-notes-panel.git
dsh plugin --profile <your-profile> add ./dsh-notes-panel
```

仓库里已包含构建好的 `lib/`，安装后不需要再构建。重新构建和测试见[开发](#开发)。

安装并启用后，在任意会话的右侧栏点 **＋**，选择 **笔记**；也可以从右侧栏「开始」页的卡片进入。打开一次后，插件会记住这个标签页。

## 使用

### 列表与搜索

左侧是笔记列表，显示标题、摘要和标签。顶部可以搜索标题、正文和标签；点标签筛选；点刷新按钮重新读取磁盘。新建的笔记默认叫「未命名笔记」，输入标题后文件名会跟着标题变化。

### 编辑

正文是所见即所得的 Markdown 编辑器：自动保存（停止输入约 1.2 秒后写入），顶部显示保存状态。编辑内容来自外部变更时会提示冲突，可选覆盖、重载或另存为。标题、标签和正文共用同一份文件，改标题会重命名文件，但笔记 ID 不变。

### 工具栏

顶部只有一行工具栏，常用命令按功能收纳：

| 位置 | 内容 |
| --- | --- |
| 正文 ▾ | 正文、标题 1–6 |
| 格式 | 加粗、斜体、删除线、行内代码、链接 |
| 列表 | 项目符号、编号、待办清单 |
| 表格 ▾ | 光标在表格内时出现：上方/下方插入行、左侧/右侧插入列、删除行、删除列、删除表格 |
| 插入 ▾ | 图片、表格（8×8 选择器）、代码块、Mermaid、引用、分割线 |

在空行输入 `/` 也会打开插入菜单；选中文字会出现气泡菜单。

### 块

把鼠标移到段落左侧，会出现三横线把手：

- **拖动**把手可以把整块上下移动，落点会显示一条蓝线；拖动时按 `Esc` 取消。
- **单击**把手打开块菜单：转换当前块（正文、标题 1–6、项目符号列表、编号列表、待办清单、引用、代码块）、复制块、上移、下移、在下方插入内容、删除块；图片块的菜单里还可以直接进入标注。
- 块菜单是给鼠标用的；键盘用户可以直接用工具栏的「正文」下拉完成转换。

### 图片与标注

插入的图片会复制到 `notes/assets/YYYY/MM/`，正文里引用相对路径。图片工具条提供 **标注 / 替换 / 删除**，不再有 Alt 输入框；图片加载失败时显示「加载失败」。

点「标注」进入内联标注层（不遮挡整个应用）：

- 实心画笔（笔形光标）、矩形、椭圆、箭头、直线、文字、橡皮擦；6 种常用颜色。
- 只能画在图片范围内，起点在图片外不会落笔，超出图片的部分会被裁掉。
- 撤销/重做、清空、恢复原图、关闭、保存。
- 保存时把标注合成进一张新的 PNG 并替换正文中的图片；原图仍保留在 `assets/`，标注数据另存为 `annotations/<sha1>.json`，重新打开标注层时可以继续编辑（包括在图片范围内的旧标注）。
- 标注保存后，插件会删除旧的标注 sidecar；重新打开时按当前图片对应的原图加载。

GIF 等动图在保存标注后会变成静态 PNG；特别大的图片在保存时会按画布尺寸缩小。

### 标签、回收站与整理

- 标签：列表顶部可按标签筛选；选中笔记后在笔记页头部的标签栏添加或移除标签。
- 回收站：删除只是移入 `notes/trash/`；回收站里可以只读预览、恢复或永久删除。永久删除会二次确认，且不可恢复。
- 回收站只保留笔记文件；被永久删除笔记引用的图片和标注文件不会自动清理，需要时可以手动删除 `notes/assets/`、`notes/annotations/` 里的孤儿文件。

## 让 AI 读写笔记

### 只在你点名时读取

插件不会把笔记注入系统提示词，也不会在后台把笔记发给模型。AI 只有在以下情况才会接触笔记：

1. 你让它看、总结、修改、整理笔记，它调用 `notes_*` 工具；
2. 你在输入框输入 `@`，从「笔记」分组里选一篇（或直接粘贴 `dsh-note:<id>` 引用）。

AI 需要想知道你此刻正在编辑哪篇时，会调用 `notes_current`；它只返回当前会话里通过界面打开的笔记，不会扫描你的全部笔记。`@` 选择笔记后，发送给模型的是 `[@标题](dsh-note:<id>)` 形式的引用；模型用它定位笔记。

### 九个工具

| 工具 | 作用 |
| --- | --- |
| `notes_current` | 返回当前会话正在查看的笔记（标题、id、路径、状态） |
| `notes_list` | 按关键词/标签/回收站状态列出笔记与摘要 |
| `notes_get` | 读取一篇笔记的 Markdown 正文、标签和元信息 |
| `notes_create` | 新建笔记，可同时给标题、正文、标签 |
| `notes_update` | 全文修改正文/标题/标签/置顶状态，支持基于 revision 的并发检查 |
| `notes_append` | 在笔记末尾追加 Markdown |
| `notes_restore` | 恢复回收站里的笔记 |
| `notes_delete` | 删除笔记；默认移入回收站，`permanent` 才彻底删除 |
| `notes_tag` | 增加或移除标签 |

工具没有工作区过滤：默认工作区 `notes/` 是唯一数据源，因此任何工作区的会话在**你要求时**都能读写同一本笔记。

### AI 与图片

`notes_get` 返回的是 Markdown，不会把图片像素自动塞进上下文。正文里的图片是相对路径（`assets/...`），AI 需要看图时再按文件工具打开对应图片。保存过标注的笔记，正文指向的是合成后的 PNG；因此 AI 看到的是**图片范围内**的标注结果，图片外被裁掉的内容和 `annotations/` sidecar 不会发给 AI。

## 数据与隐私

默认数据目录：

```text
<默认工作区>/notes/
├── 笔记标题-<id前8位>.md      # 普通 Markdown + YAML front matter
├── trash/                     # 回收站里的笔记
├── assets/YYYY/MM/            # 插入/标注后的图片
├── annotations/<sha1>.json    # 可编辑的标注数据（按图片内容哈希命名）
└── files/                     # 预留目录，不要手动放文件
```

- **位置**：默认工作区来自 DSH 的 `~/.dsh/storages/workspace.json`；找不到时回退到 `DSH_DEFAULT_WORKSPACE` 环境变量，再回退到进程当前目录。它**不是**每个会话各自的工作区。
- **格式**：笔记是纯文本 Markdown，用任意编辑器都能读；元数据在文件开头的 front matter（`id`、`title`、`tags`、`created`、`updated`、`trashed`）里。
- **本地优先**：插件没有云同步、没有遥测，也不主动访问外部网络。**AI 是否能看到笔记，取决于你是否让它读**——你让它读时，内容会随工具结果进入模型上下文。
- **边界**：多窗口同时编辑同一篇时，后写入者生效，revision 只用于给出冲突提示，不做自动合并；`notes/` 没有加密，敏感笔记请自行保护磁盘。
- **卸载**：移除插件不会删除 `notes/`。如果不想保留数据，卸载后手动删除该目录即可。

## 已知边界

- 仅支持单个默认工作区里的 `notes/`，不按工作区过滤，也不支持同时挂载多个笔记库。
- 多窗口同时编辑同一篇时没有自动合并。
- GIF 等动图标注后变成静态 PNG；非常大的图片保存时会按画布尺寸缩小。
- 历史遗留的越界标注在显示和合成时会被裁剪，但 sidecar 里可能仍保留越界坐标；再次保存不会把它们带回图片里。
- 永久删除笔记不会自动清理孤立的图片和标注文件。
- 回收站只读预览；不提供版本历史或回收站自动清空。
- 未做云同步、端到端加密或多人协作。

## 开发

```bash
cd dsh-notes-panel
npm install
npm run build       # 生成 lib/index.js、lib/service.js、lib/client.js
npm test            # 数据层、块操作、表格操作、Markdown 往返
```

目录结构：

```text
src/
├── index.js              # Host 插件：RPC 路由、工具、技能注册
├── service.js            # 笔记/标签/回收站/标注/并发
├── client/
│   ├── index.jsx         # 右侧栏标签页、@ 来源、样式入口
│   ├── Panel.jsx         # 笔记列表、编辑器、回收站、标注调度
│   ├── editor.jsx        # Tiptap 编辑器、工具栏、块菜单、拖拽
│   ├── editor-extensions.jsx  # 表格、Mermaid、图片、Markdown 序列化
│   ├── editor.css        # 编辑器与工具栏样式
│   ├── annotator.jsx     # Fabric 内联标注层
│   ├── block-actions.js  # 块转换/移动/复制/删除
│   ├── table-actions.js  # 表格行列操作
│   ├── icons.jsx         # lucide 图标映射
│   ├── trigger.js        # @ 笔记插入与序列化
│   ├── api.js / utils.js / styles.css
skills/dsh-notes/SKILL.md # AI 使用笔记工具的说明
locale/{en,zh}.json       # 插件市场/插件详情页标题与介绍
tests/                    # 不依赖界面的回归测试（Node + jsdom）
```

插件标识：包名 `dsh-notes-panel`；技能名 `dsh-notes`；界面 RPC 为 `POST /api/dsh-notes`（同源、仅插件所有者）；工具名以 `notes_` 开头。测试命令会分别验证数据层（rev、回收站、标注、RPC 路由）、块操作、表格归一化、Markdown 往返等。

## 第三方组件

核心依赖及许可：Tiptap（MIT）、ProseMirror（MIT）、tiptap-markdown（MIT）、Fabric.js（MIT）、Mermaid（MIT）、highlight.js（BSD-3-Clause）、lowlight（MIT）、lucide-react（ISC）、esbuild（MIT）。完整依赖列表见 `package.json` 与 `package-lock.json`。插件图标由作者提供。

## 许可

[MIT](LICENSE) © 2026 Krishnna2725
