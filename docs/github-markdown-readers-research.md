# GitHub 本地 Markdown 阅读器调研报告

> 调研日期：2026-12-24  
> 调研范围：GitHub 上开源、支持本地离线阅读（重点关注 Windows 兼容性）的 Markdown 阅读器 / 编辑器，以及可作为自研参考的轻量化技术栈与项目。

---

## 一、快速结论与选型建议

| 使用诉求 | 首选推荐 | 备选 |
| --- | --- | --- |
| **开箱即用、最接近 Typora 的阅读+编辑体验** | **MarkText** (`marktext/marktext`) | **Zettlr** (`Zettlr/Zettlr`) |
| **轻量原生、双击 `.md` 秒开、纯离线阅读** | **MDLook** (`drhenriquetea/MDLook`) | **Marky** (`GRVYDEV/marky`) / **Inlyne** (`Inlyne-Project/inlyne`) |
| **Windows 资源管理器空格快速预览** | **QuickLook** (`QL-Win/QuickLook`) + Markdown 插件 | 浏览器扩展 **Markdown Viewer** (`simov/markdown-viewer`) |
| **管理程序员本地目录/多格式笔记本** | **VNote** (`vnotex/vnote`) | **QOwnNotes** (`pbek/QOwnNotes`) |
| **终端/CLI 党** | **Glow** (`charmbracelet/glow`) | **mdcat** (`swsnr/mdcat`) |
| **计划自己做一个轻量桌面端 Markdown 阅读器** | **Tauri v2 + Rust + WebView2** 参考架构 | 纯 Rust GPU 渲染（`wgpu` / `egui`） |

---

## 二、主流成熟项目（高 Star、生态完善）

### 1. MarkText — `marktext/marktext`
- **GitHub**：https://github.com/marktext/marktext
- **热度与状态**：约 **65.2k Stars**，MIT 协议。此前自 2022 年 v0.17.1 后曾停更约四年，但 **2026 年 5 月原作者 `@Jocs` 已宣布恢复官方维护**，已连续发布至 `v0.23.0` / `v0.24.0-rc.1`，近期仍在活跃提交。
- **技术栈 / 平台**：Electron；支持 Windows / macOS / Linux（含 ARM64）。
- **核心亮点**：
  - 实时所见即所得（WYSIWYG）预览，无需双栏分屏；新增/强化了 **Reading Mode（阅读模式）**。
  - 支持 CommonMark、GFM（含 GitHub Alerts 警告块）、KaTeX 数学公式、Mermaid / Vega / Vega-Lite 图表、脚注、Front Matter。
  - 支持源码模式、专注模式、打字机模式、多文件夹工作区、自定义 CSS、导出 PDF/HTML。
- **不足**：基于 Electron，安装包与内存占用相对偏大，冷启动不如 Rust/Tauri 或 Qt 原生应用快。

### 2. VNote — `vnotex/vnote`
- **GitHub**：https://github.com/vnotex/vnote
- **热度与状态**：约 **13.1k Stars**，LGPL-3.0 协议，持续活跃维护。
- **技术栈 / 平台**：**C++ / Qt 6**（原生桌面应用）；支持 Windows / macOS / Linux。
- **核心亮点**：
  - 面向程序员的本地文件与笔记本管理，无私有数据库锁定，所有文件直接以纯文本保存在磁盘。
  - 除 Markdown 外，还支持 AsciiDoc、Typst（实时 PDF 预览）、思维导图、TODO、源码文件及内置 PDF/图片查看。
  - 原生 Qt 性能好，带 Vim 风格操作体验。
- **不足**：定位偏“综合笔记本/写作管理平台”，如果只是想双击快速看单个 `.md` 文件略显功能繁杂。

### 3. Zettlr — `Zettlr/Zettlr`
- **GitHub**：https://github.com/Zettlr/Zettlr
- **热度与状态**：约 **14.1k Stars**，GPL-3.0 协议，活跃维护。
- **技术栈 / 平台**：Electron；支持 Windows / macOS / Linux。
- **核心亮点**：主打学术写作、文献引用（集成 Zotero）与 Pandoc 导出（PDF / Word 等），也支持本地文件夹管理与阅读。
- **不足**：面向研究者与长文作者，纯阅读场景偏重。

### 4. QOwnNotes — `pbek/QOwnNotes` & Ghostwriter — `KDE/ghostwriter`
- **QOwnNotes**（约 **5.8k–6k Stars**，https://github.com/pbek/QOwnNotes）：纯文本本地 Markdown 笔记与待办工具，可联动 Nextcloud / ownCloud，支持脚本扩展。
- **Ghostwriter**（约 **5k–5.1k Stars**，https://github.com/KDE/ghostwriter）：KDE 出品的沉浸式无干扰 Markdown 写作/阅读器，支持实时 HTML 预览、大纲导航与 Hemingway 模式。

### 5. 大型知识库类（供区分参考，非轻量阅读器）
- **SiYuan 思源笔记**（`siyuan-note/siyuan`，约 **47.5k+ Stars**）：本地优先、块级双链知识库。
- **Logseq**（`logseq/logseq`，约 **45k–46k+ Stars**）：大纲与图谱驱动的知识管理工具。
- **Notable**（`notable/notable`，约 **23.5k+ Stars**）：类 VS Code 界面的本地 Markdown 笔记应用。

*(注：Typora、Obsidian、MWeb 均为闭源/商业软件，不在本次 GitHub 开源项目主力清单中。)*

---

## 三、轻量级 / 现代原生阅读器（低内存、秒开）

这一类项目大多避开 Electron，转用 **Rust + Tauri + 系统 WebView2**、**Photino + Blazor** 或 **纯 Rust GPU (`wgpu`/`egui`)**，非常适合作为日常“只读/轻编辑”的本地 `.md` 阅读器。

| 项目 | GitHub / Stars | 技术栈 | 平台 | 核心特点 |
| --- | --- | --- | --- | --- |
| **Inlyne** | [`Inlyne-Project/inlyne`](https://github.com/Inlyne-Project/inlyne) (~1.4k+) | Rust + `wgpu`（无浏览器内核） | 跨平台 | 纯 GPU 渲染、不依赖 Electron 或 WebView，支持表格、图片、文件改动热重载 |
| **Marky** | [`GRVYDEV/marky`](https://github.com/GRVYDEV/marky) (~280) | Rust + Tauri | 跨平台 | CLI 优先（`marky file.md` 秒开）也支持目录工作区、Shiki 高亮、KaTeX、Mermaid、热重载 |
| **MDLook** | [`drhenriquetea/MDLook`](https://github.com/drhenriquetea/MDLook) (~133) | WebView2 便携版 | Windows | 免安装便携、完全离线、内置 KaTeX 与 Mermaid、大纲侧边栏、暗黑/Zen 模式 |
| **Inkwell** | [`Amoner/inkwell`](https://github.com/Amoner/inkwell) (~30) | Rust + Tauri 2 + CodeMirror 6 | 跨平台 | 约 5MB 体积，分栏预览 + 滚动同步 + 文件监听 + GFM |
| **FastMarkdownViewer** | [`Quetzalcohuatl/fastmarkdownviewer`](https://github.com/Quetzalcohuatl/fastmarkdownviewer) (~9) | 桌面原生 | Win/Linux/macOS | 纯只读定位，防误改，支持 WinGet 安装与多标签页 |
| **MDViewer+** | [`trsdn/mdviewerplus-windows`](https://github.com/trsdn/mdviewerplus-windows) (~8) | Rust + Tauri v2 + WebView2 | Windows | 双向滚动同步、文件夹浏览、GFM Alerts、Mermaid 懒加载 |
| **md-view-win** | [`ahbencat/md-view-win`](https://github.com/ahbencat/md-view-win) (~3) | Rust + Tauri 2 | Windows | 完全离线 KaTeX/Mermaid（支持缩放）渲染与 PDF 导出 |
| **MarkdownBlaze** | [`bwets/MarkdownBlaze`](https://github.com/bwets/MarkdownBlaze) | Photino + Blazor + WebView2 | Windows | 把本地 `.md` 目录渲染成离线 Wiki 站点，支持相对链接跳转、大纲与热刷新 |
| **MDHero** | `mdhero.app`（开源项目，安装包 <8MB） | Rust + Tauri | Windows | 多标签、内置 Mermaid/KaTeX、LLM 粘贴格式修复 |
| **md-reader (`mdread`)** | [`mmoselhy/md-reader`](https://github.com/mmoselhy/md-reader) | Rust + Tauri + WebView2 | Windows | 极简双击秒开、亮暗主题、文件变化自动刷新 |
| **mdview (`mdpeek`)** | [`mdview2026/mdview`](https://github.com/mdview2026/mdview) | Rust + Tauri + WebView2 | 跨平台 | 约 3MB，像网页一样读 `.md`，可切就地编辑 |
| **MarkDownly** | [`MatilyLabs/MarkDownly`](https://github.com/MatilyLabs/MarkDownly) | 轻量桌面 (~4MB) | Win/macOS/Linux | 完全离线、分栏预览、Mermaid/KaTeX、双击预览跳转源码行、导出 PDF |

---

## 四、极速辅助 / 终端阅读方案

### 1. 桌面快速预览与浏览器扩展
- **QuickLook**（[`QL-Win/QuickLook`](https://github.com/QL-Win/QuickLook)，约 **26.5k Stars**）：把 macOS 的“空格键快速预览”带到 Windows 资源管理器，配合 Markdown 插件即可秒看 `.md` 文件。
- **Markdown Viewer**（[`simov/markdown-viewer`](https://github.com/simov/markdown-viewer)，约 **1.8k Stars**）：Chrome/Edge/Firefox 浏览器扩展，直接把本地 `.md` 文件拖入浏览器渲染阅读。

### 2. 终端 / CLI 阅读器
- **Glow**（[`charmbracelet/glow`](https://github.com/charmbracelet/glow)，约 **27.9k+ Stars**）：高颜值终端 Markdown 阅读器，支持代码高亮和交互式 TUI 目录浏览。
- **mdcat**（[`swsnr/mdcat`](https://github.com/swsnr/mdcat)）：Rust 编写的 CLI 工具，支持支持 Kitty/iTerm2 等终端内联图片、语法高亮、脚注与公式。

---

## 五、如果后续计划在 `d:\MarkDownReader` 自研，可参考的开源核心组件

- **桌面壳子**：**Tauri v2 + WebView2**（Windows 体积小、内存低、生态成熟；相比纯 Electron 轻量一个数量级）。
- **Markdown 解析与渲染**：
  - 前端编辑器/预览内核：**Milkdown**（[`milkdown/milkdown`](https://github.com/milkdown/milkdown)，~12.1k Stars，插件化所见即所得框架）、**Vditor**（[`Vanessa219/vditor`](https://github.com/Vanessa219/vditor)，~11.5k Stars，支持所见即所得/即时渲染/分屏三种模式，中文生态友好）。
  - Rust 端高速解析：`comrak`（GFM 兼容）+ `syntect` / 前端 `shiki` 代码高亮。
- **图表与公式（离线打包，避免依赖 CDN）**：`KaTeX` + `Mermaid`。
- **阅读器核心体验清单**：
  1. 双击 `.md` 文件关联打开 + 单实例多标签页
  2. 左侧目录树（文件夹模式）+ 右侧/可折叠文档大纲（TOC）
  3. 文件变更自动热重载（适合 AI 生成文档/边改边看场景）
  4. 完整离线支持：GFM 表格/任务列表/Alerts、代码高亮、KaTeX、Mermaid（可缩放）、本地相对路径图片与 `.md` 互跳
  5. 亮/暗主题、护眼排版、字体缩放、全文搜索（Ctrl+F / 跨文件搜索）
  6. 导出 PDF / HTML

---

## 六、专项精选：「轻量秒开 + 阅读/轻编辑 + 目录管理 + Agent 文档流」

针对“**文档主要来自各类 AI Agent、偶尔简单修改、需要轻量快速启动与目录管理**”的典型工作流，重点看 5 个能力：Tauri 2 低内存秒开、目录树管理、阅读+轻编辑无缝切换、外部改动监听/Diff、离线 KaTeX/Mermaid 支持。

| 项目 | GitHub | 大小 / 技术栈 | 阅读+编辑 | 目录管理 | Agent 工作流亮点 |
| --- | --- | --- | --- | --- | --- |
| **SoloMD** ⭐ 首选 | [`zhitongblog/solomd`](https://github.com/zhitongblog/solomd) (~1.5k–1.8k+ Stars, MIT) | ~15MB / Tauri 2 + Rust + Vue 3 + CodeMirror 6 | 实时所见即所得 + 分屏 + 源码 | 完整侧边栏文件树（支持新建文件/文件夹）、大纲、多标签、全局搜索 | **内置本地 `stdio` MCP Server**（支持 `solomd mcp-config` 接入 Claude Code/Cursor/Codex）、AutoGit 历史与 Diff、多编码（UTF-8/GBK/Big5/Shift_JIS） |
| **mdPlusPlus (md++)** ⭐ 偏阅读+Diff | [`Gitleonan/mdPlusPlus`](https://github.com/Gitleonan/mdPlusPlus) | 轻量 / Tauri v2 + Rust + React | 阅读为主 + `Ctrl+E` 快速编辑 | 双栏 TOC + 左侧目录文件树、多标签记忆滚动位置 | 专为看 AI 生成 PRD/文档设计；**AST 级外部变更监听 + 行级红绿 Diff 预览**与变更跳转浮条 |
| **MerMark Editor** | [`Vesperino/MerMarkEditor`](https://github.com/Vesperino/MerMarkEditor) (~120+ Stars) | ~15MB / Tauri + Rust | 所见即所得 + 多窗口 | 标签/文件拖拽管理 | 内置 **LLM Token 计数器**、变更对比、Mermaid 图表缩放/全屏 |
| **LMD** | [`TaylorChen/lmd`](https://github.com/TaylorChen/lmd) | 轻量 / Tauri + React + Rust | 分屏编辑 + 实时预览 | 拖入文件夹即工作区 + 侧边栏文件树 | 本地历史快照、Git 操作、KaTeX + Mermaid + PlantUML |
| **blue-editor** | [`betterblueblue/blue-editor`](https://github.com/betterblueblue/blue-editor) | ~3.3MB–极轻量 / Tauri 2 + Rust + ProseMirror | 所见即所得 + 分屏源码 (`Ctrl+\`) | 可缩放嵌套文件树、工作区搜索、折叠大纲 | 纯本地零账号、原生 Mermaid 渲染 |

> **避坑提示**：此前提到的 **`GRVYDEV/marky`** 虽然界面干净、支持目录树且适合看 Agent 输出，但它是**纯只读**（不支持应用内编辑、重命名或删除）；**`trsdn/mdviewerplus-windows`** 的目录导航栏目前也是**只读浏览**（仅支持编辑已打开的文件内容）。

### 实操推荐

1. **最均衡的一步到位选择：SoloMD**
   - 满足“轻量 (~15MB) + 秒开 + 阅读/编辑 + 完整目录管理 + 中文编码友好 + Windows 多渠道安装 + MCP/AutoGit”。
   - Windows 安装命令（任选其一）：
     - `winget install zhitongblog.SoloMD`
     - `scoop bucket add extras && scoop install solomd`
     - `choco install solomd`
     - 或前往 [Releases](https://github.com/zhitongblog/solomd/releases) 下载 `.msi` / `.exe` / 便携版 `.zip`。
2. **如果你更偏向“只看 Agent 改了什么、偶尔敲快捷键改两行”：mdPlusPlus (`md++`)**
   - 其外部文件变更监听 + AST 级红绿行内 Diff 体验非常适合盯 Agent 反复改写的 `plan.md` / `PRD.md` / 设计文档。
   - 前往 [Releases](https://github.com/Gitleonan/mdPlusPlus/releases) 获取 Windows 安装包。

