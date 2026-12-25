# MarkDownReader MVP 实施计划（路线 A：.NET 9 + WPF + WebView2）

> 目标：打造一款**轻量、秒开、纯离线**的 Windows 本地 Markdown 阅读器，专为 **AI Agent 生成的文档工作流** 设计：**阅读 + 轻编辑 + 目录管理 + 外部改动实时刷新 & 行内 Diff**。  
> 工作区：`d:\MarkDownReader`  
> 编写时间：2026-12-24  
> 预检环境（已确认）：`Node v24.22.3`、`pnpm 9.15.4`、`.NET 9.0.317`、`WebView2 159.0.4402.78`、`Git 2.55.0`

---

## 一、核心设计原则

1. **轻量秒开**：复用系统 WebView2 + 本机已安装的 .NET 9 运行时，框架依赖发布体积小、冷启动快、内存远低于 Electron。
2. **纯离线零 CDN**：GFM、代码高亮、KaTeX（含字体）、Mermaid、图标全部本地打包进 `wwwroot`。
3. **阅读优先、轻编辑保真**：默认纯净阅读态，按 `Ctrl+E` 切换到 CodeMirror 6 **源码编辑** 或 **分栏实时预览**；保存时严格保留原文件编码（UTF-8 / UTF-8 BOM / GBK）与换行符（CRLF / LF），绝不破坏 Agent 生成的 YAML Frontmatter 或表格缩进。
4. **专为 Agent 文档流优化**：
   - 监听磁盘变更，外部 Agent 改写后自动热重载，不打断当前编辑态（编辑态下提示冲突并支持对比）。
   - 自动保留上一版本快照，随时一键切换到**行内红绿 Diff 视图**（带 `+X / -Y` 统计与上一处/下一处变更跳转）。
   - 多根目录收藏（方便在多个 Agent 项目/文档目录间一键切换）。
   - 一键复制当前文件绝对路径 / 相对路径 / 选中引用片段（方便直接贴回给 Agent）。

---

## 二、目录结构

```text
d:\MarkDownReader\
├── MarkDownReader.sln
├── README.md
├── docs\
│   ├── github-markdown-readers-research.md   (已有调研)
│   └── plan-mvp.md                           (本方案)
├── scripts\
│   ├── build.ps1                             (构建前端 + .NET Host)
│   └── dev.ps1                               (Vite Dev + Host --dev 联调)
└── src\
    ├── MarkDownReader.Host\                  (.NET 9 WPF + WebView2 宿主)
    │   ├── MarkDownReader.Host.csproj
    │   ├── App.xaml / App.xaml.cs            (CLI 参数、单实例或直接打开)
    │   ├── MainWindow.xaml / MainWindow.xaml.cs
    │   ├── Services\
    │   │   ├── StateStore.cs                 (%LOCALAPPDATA%\MarkDownReader\state.json)
    │   │   ├── FileService.cs                (目录树、编码/EOL 检测、原子写入、回收站删除、全文搜索)
    │   │   ├── WatcherService.cs             (FileSystemWatcher + 180ms 防抖 + 自写回抑制)
    │   │   ├── LocalMediaHandler.cs          (安全代理本地相对路径图片)
    │   │   └── BridgeRouter.cs               (WebMessageReceived JSON-RPC 路由)
    │   └── wwwroot\                          (前端 Vite build 输出目录，勿手改)
    └── frontend\                             (Vite + React 19 + TypeScript)
        ├── package.json
        ├── index.html
        ├── tsconfig.json
        ├── vite.config.ts                    (outDir: '../src/MarkDownReader.Host/wwwroot')
        └── src\
            ├── main.tsx
            ├── App.tsx
            ├── styles\
            │   └── theme.css                 (亮/暗/护眼 CSS 变量 + 打印样式)
            ├── bridge\
            │   └── host.ts                   (postMessage Promise 封装 + 事件订阅)
            ├── types\
            │   └── index.ts
            ├── markdown\
            │   ├── renderer.ts               (markdown-it + GFM Alerts + Frontmatter + KaTeX + highlight.js + 本地图片重写)
            │   └── mermaidRunner.ts          (离线 Mermaid 渲染 + 主题同步 + 缩放弹窗)
            ├── components\
            │   ├── TopBar.tsx                (根目录切换、标签栏、模式切换、Diff/大纲/主题/导出 PDF 按钮)
            │   ├── Sidebar.tsx               (文件树 + 文件过滤 + 目录 CRUD 右键菜单 + 全文搜索 tab)
            │   ├── ReaderView.tsx            (渲染正文、代码复制、Mermaid 点击放大、相对 .md 互跳、外链交系统浏览器)
            │   ├── EditorView.tsx            (CodeMirror 6 源码编辑 / 分屏实时预览 + 双向比例滚动同步)
            │   ├── DiffView.tsx              (基于 jsdiff diffLines 的红绿行级 Diff + +X/-Y 统计 + 变更跳转)
            │   ├── OutlinePanel.tsx          (可折叠右侧 TOC 大纲 + 当前滚动章节高亮)
            │   ├── QuickOpenModal.tsx        (Ctrl+P 文件快速跳转)
            │   └── MermaidModal.tsx          (Mermaid 图表全屏缩放/拖动查看)
            └── state\
                └── useAppStore.ts            (工作区、标签、快照、防抖保存与状态持久化)
```

---

## 三、前后端通信协议（IPC）

通过 `window.chrome.webview.postMessage` / `CoreWebView2.WebMessageReceived` 通信，全部为 JSON：

- **请求**：`{ "id": "req_1", "method": "fs.readFile", "params": { ... } }`
- **响应**：`{ "id": "req_1", "ok": true, "result": ... }` 或 `{ "id": "req_1", "ok": false, "error": "原因" }`
- **后端推送事件**：`{ "event": "fs:changed", "payload": { ... } }`

### 必需方法清单

| Method | 说明 |
| --- | --- |
| `app.getInit` | 返回启动参数（CLI 传入的文件/目录路径）与持久化状态 |
| `state.save` | 持久化根目录列表、当前根目录、打开标签、当前标签、主题、侧栏宽度、各文件滚动比例 |
| `app.setTheme` | 同步 Windows 原生窗口标题栏亮/暗色（`DwmSetWindowAttribute` `DWMWA_USE_IMMUTABLE_DARK_MODE`） |
| `dialog.pickFolder` | 原生选择文件夹对话框（WPF `OpenFolderDialog`，.NET 9 内置） |
| `fs.listTree` | 递归列出目录树（忽略 `.git`、`node_modules`、`bin`、`obj`、`dist`、`.vs`；支持 `onlyMarkdown` 过滤，同时保留含匹配文件的目录） |
| `fs.readFile` | 读取文件：检测 BOM/UTF-8/GBK（注册 `CodePagesEncodingProvider`）、EOL（`CRLF`/`LF`），返回 `{ path, content, encoding, eol, size, mtimeMs, sha256 }` |
| `fs.writeFile` | 原子写入（同目录写临时文件再 `File.Move(tmp, path, overwrite: true)`），保留原 `encoding` 和 `eol`，通知 `WatcherService` 抑制此次自写事件 |
| `fs.createFile` | 在指定目录新建 `.md` 文件（重名则报错，不覆盖） |
| `fs.createFolder` | 新建子目录 |
| `fs.rename` | 重命名文件或目录 |
| `fs.delete` | **移入系统回收站**（`Microsoft.VisualBasic.FileIO.FileSystem.DeleteFile` / `DeleteDirectory` + `RecycleOption.SendToRecycleBin`），防止误删 |
| `fs.revealInExplorer` | `explorer.exe /select,"<path>"` |
| `fs.searchContent` | 根目录全文子串搜索（仅扫 `.md`/`.markdown`/`.mdx`/`.txt`，跳过 >5MB 文件，最多返回 200 条命中，带行号与片段） |
| `watcher.watchRoot` | 切换/启动 `FileSystemWatcher`（`IncludeSubdirectories = true`，180ms 防抖），推送 `fs:changed`（`created` / `changed` / `deleted` / `renamed`） |
| `shell.openExternal` | 仅允许 `http://`、`https://`、`mailto:` 用系统默认浏览器打开，严禁在 WebView2 内直接跳转外网 |
| `export.pdf` | 调用 `CoreWebView2.PrintToPdfAsync` 导出 PDF（配合 `SaveFileDialog` 和 `@media print` 样式） |

### 安全与本地图片加载

- 前端页面通过 `SetVirtualHostNameToFolderMapping("app.local", wwwrootPath, CoreWebView2HostResourceAccessKind.Allow)` 加载：`https://app.local/index.html`。
- Markdown 中的本地相对图片（如 `./img/arch.png` 或 `../assets/a.jpg`）在 `renderer.ts` 中解析为绝对路径后，重写为 `https://local-media.invalid/?path=<encodeURIComponent(absPath)>`。
- `LocalMediaHandler` 拦截 `https://local-media.invalid/*` 的 `WebResourceRequested` 事件：
  - 校验路径规范化（`Path.GetFullPath`）后**必须位于已打开的某个根目录或当前活动文件所在目录下**，防止任意文件读取；
  - 返回正确 `Content-Type`（png/jpg/jpeg/gif/svg/webp/bmp/ico）及流内容。
- 渲染 HTML 前注意安全性：禁止 `<script>` 与危险内联事件（如 `markdown-it` 配置 `html: false`，或经 `dompurify` 清洗后渲染；若开启 HTML 支持必须使用 `dompurify` 严格过滤）。

---

## 四、功能与交互细节（验收标准）

### 1. 窗口与多根目录工作区
- 支持命令行参数：`MarkDownReader.exe "D:\some\dir"` 或 `MarkDownReader.exe "D:\some\file.md"`。
- 支持拖入文件夹或 `.md` 文件到窗口打开。
- 顶部或侧栏顶部提供**多根目录快速切换下拉**，可添加/移除收藏目录，并在切换时保留各目录最近打开的标签或按需刷新。
- 记住上次窗口大小/位置、打开的根目录与标签、当前激活文件、主题、侧栏/大纲开关状态。

### 2. 侧栏目录管理
- 文件树支持展开/折叠、当前文件高亮、仅显示 Markdown/文本开关、文件名过滤框。
- 顶栏快捷按钮与右键菜单支持：**新建 `.md` 文件**、**新建文件夹**、**重命名**、**移入回收站**、**复制绝对路径**、**复制相对路径**、**在资源管理器中显示**。
- 侧栏带切换 Tab：`文件树` / `全文搜索`（`Ctrl+Shift+F`）。
- 支持 `Ctrl+P` 快速打开当前根目录下的文件（模糊匹配文件名/路径）。

### 3. 阅读渲染体验
- 完整离线支持：
  - CommonMark + GFM（表格、删除线、任务列表、自动链接）
  - **GitHub Alerts**：`> [!NOTE]`、`> [!TIP]`、`> [!IMPORTANT]`、`> [!WARNING]`、`> [!CAUTION]`
  - **YAML Frontmatter**：渲染为可折叠的元信息卡片（编辑态保留原始 YAML 文本不动）
  - **代码高亮**：`highlight.js`（带语言标签与右上角「复制代码」按钮）
  - **数学公式**：`KaTeX`（行内 `$...$` 与块级 `$$...$$`，注意本地打包 CSS 与字体）
  - **流程图**：`Mermaid`（跟随亮/暗主题重绘，支持点击全屏弹窗缩放/拖动）
  - **脚注**
  - **本地图片**（相对路径）与 **相对 `.md` 链接互跳**（点击直接在应用内打开或切到对应标签，支持 `#锚点` 滚动）
- 可折叠右侧大纲（TOC）：自动提取 `H1`–`H6`，点击跳转，滚动正文高亮当前章节。
- 主题切换：亮色（默认）/ 暗色 / 护眼米黄，同时更新窗体标题栏颜色。
- 正文字号缩放（`Ctrl++` / `Ctrl+-` / `Ctrl+0`）。
- 导出 PDF（`Ctrl+Shift+E` 或顶栏按钮）。

### 4. 轻编辑体验
- 默认进入**阅读态**。
- 按 **`Ctrl+E`** 在「阅读态 / 分屏预览 / 源码编辑」间切换（或顶栏三段式按钮直选）。
- 使用 **CodeMirror 6**：行号、自动换行、查找替换（`Ctrl+F` / `Ctrl+H`）、`Tab` 缩进、Markdown 语法高亮。
- **`Ctrl+S`** 手动保存，标签标题显示未保存圆点 `•`，关闭未保存标签时提示确认。
- 分屏模式下左右按比例同步滚动。

### 5. Agent 文档流专项体验
- **外部改写热重载**：
  - 当前标签在「阅读态」且无未保存改动时：收到 `fs:changed` 自动重新读取，把旧内容存为该标签的 `prevSnapshot`，**保持滚动位置**，右上角弹出轻提示条：「文件已更新（+X / -Y）」+ `[查看 Diff]` + `[忽略]`。
  - 当前标签有未保存编辑时：绝不覆盖用户输入，弹出提示条：「磁盘文件已被外部修改」+ `[查看 Diff]` / `[用磁盘覆盖]` / `[保留我的编辑]`。
- **行内红绿 Diff 视图**：
  - 基于 `jsdiff` `diffLines(prevSnapshot, currentContent)` 渲染行级新增（绿底）、删除（红底+删除线）与上下文折叠/显示。
  - 顶部显示 `+X / -Y` 变更统计、`上一处` / `下一处` 变更块跳转按钮、以及 `退出 Diff` 按钮。
  - 允许用户在顶栏随时点击 `Diff` 按钮查看本会话内最近一次变化（若尚无历史变化则友好提示“暂无变更记录”）。
- **快捷复制给 Agent**：文件树右键或顶栏提供复制绝对路径/相对路径按钮。

---

## 五、实施注意事项（避坑提示）

1. **WebView2 与 WPF 线程**：所有 `CoreWebView2` 调用必须在 UI 线程（`Dispatcher.InvokeAsync`）执行；`FileSystemWatcher` 与全文搜索放后台线程并做好取消与异常捕获（无权限目录、占用中文件）。
2. **自写回抑制**：保存文件时记录 `(normalizedPath, sha256, expiry)` 到 `WatcherService`，收到相同内容/窗口期内的 `fs:changed` 时跳过外部更新提示。
3. **Agent 原子写入兼容**：Agent 工具常通过“写临时文件再 rename/replace”更新 `.md`，因此 `WatcherService` 需监听 `Changed`、`Created`、`Renamed`，并在 180ms 防抖后以目标文件当前状态为准去重读取（最多重试 3 次，每次间隔 80ms，应对瞬时文件锁）。
4. **中文路径与编码**：`FileService` 需注册 `CodePagesEncodingProvider.Instance`；UTF-8 严格解码（`new UTF8Encoding(false, true)`）失败时再回退 GBK（CodePage 936），避免中文乱码。
5. **Mermaid & KaTeX 离线构建**：确认 Vite 打包后 `wwwroot/assets/` 包含 KaTeX `.woff2` 字体且 `base: './'`（或虚拟主机根路径 `/`），验证无任何外网请求。
6. **严禁改动无关文件**：不要删除或覆盖 `d:\MarkDownReader\docs\` 下已有文档。

---

## 六、验收与验证命令

交付前必须通过以下全部构建与冒烟验证：

```powershell
# 1. 前端依赖安装与类型检查 + 生产构建（输出到 src/MarkDownReader.Host/wwwroot）
pnpm --dir "d:\MarkDownReader\src\frontend" install
pnpm --dir "d:\MarkDownReader\src\frontend" exec tsc --noEmit
pnpm --dir "d:\MarkDownReader\src\frontend" build

# 2. .NET 9 WPF 宿主构建
dotnet build "d:\MarkDownReader\src\MarkDownReader.Host\MarkDownReader.Host.csproj" -c Release

# 3. 检查 wwwroot 产出
Get-ChildItem "d:\MarkDownReader\src\MarkDownReader.Host\wwwroot" -Recurse | Select-Object -First 20

# 4. 可选：框架依赖发布，确认产物体积轻量
dotnet publish "d:\MarkDownReader\src\MarkDownReader.Host\MarkDownReader.Host.csproj" -c Release --no-self-contained -o "d:\MarkDownReader\publish"
```

验收清单：
- [ ] `tsc --noEmit`、`pnpm build`、`dotnet build -c Release` 均 0 Error。
- [ ] 无外部 CDN 引用（全文搜索 `https://cdn.`、`unpkg.com`、`fonts.googleapis.com` 为空）。
- [ ] 启动 `MarkDownReader.exe "d:\MarkDownReader"` 后能正常加载目录树、打开本 `docs/plan-mvp.md` 并完整渲染表格、代码块、Alerts/大纲。
- [ ] 编辑保存、新建/重命名/删除（进回收站）、外部脚本改写触发热重载与 Diff 均工作正常。
- [ ] 亮/暗/护眼主题切换及窗口标题栏同步正常。
