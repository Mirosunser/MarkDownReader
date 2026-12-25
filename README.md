# MarkDownReader

轻量、秒开、纯离线的 Windows 本地 Markdown 阅读器，面向 AI Agent 生成的文档工作流：阅读、目录管理、轻量源码编辑、外部改动热重载与行内 Diff。

采用路线 A：**.NET 9 + WPF + WebView2** 宿主 + **Vite / React 19 / TypeScript** 前端。复用系统 WebView2 运行时，不需要 Electron；所有前端依赖（GFM、highlight.js、KaTeX 含字体、Mermaid、CodeMirror 6）均打包进本地 `wwwroot`，运行时不访问任何 CDN。界面默认采用原创 clean-room **Aqua 液态玻璃**（低雾度通透玻璃、双层镜面内高光边、胶囊选中态、流体/图片/视频背景），同时保留 **Lab 实验室玻璃** 风格预设可随时切回。

## 界面预览

| Aqua 夜间 · Night（默认） | Aqua 日间 · Day |
| --- | --- |
| ![Aqua Night](docs/preview-aqua-night.png) | ![Aqua Day](docs/preview-aqua-day.png) |

| 设置 · 外观与配色 | 设置 · 背景与壁纸 | 设置 · 玻璃与弹层 |
| --- | --- | --- |
| ![设置外观](docs/preview-settings-appearance.png) | ![设置背景](docs/preview-settings-background.png) | ![设置玻璃](docs/preview-settings-glass.png) |

Lab 实验室玻璃（可切换预设，旧版截图保留）：[夜间](docs/preview-night.png) / [日间](docs/preview-day.png) / [护眼](docs/preview-eyecare.png)。  
更多实机截图：[自定义根目录玻璃下拉菜单](docs/preview-root-switcher.png)、[可折叠大纲](docs/preview-outline-collapsed.png)、[富文本与表格](docs/preview-night-rich.png)、[Alerts](docs/preview-night-alerts.png)、[KaTeX 与 Mermaid](docs/preview-night-math-mermaid.png)、[热重载提示](docs/preview-night-hot-reload.png)、[行内 Diff](docs/preview-night-diff.png)、[Aqua PDF 白纸导出第 1 页](docs/preview-pdf-aqua-page1.png)、[旧版 PDF 第 1 页](docs/preview-pdf-page1.png)、[第 2 页](docs/preview-pdf-page2.png)。

**幕布大纲 / 思维导图实机预览**：[夜间独立导图](docs/preview-mindmap-night.png) · [双栏大纲 + 导图](docs/preview-mindmap-dual.png) · [日间](docs/preview-mindmap-day.png) · [护眼](docs/preview-mindmap-eyecare.png) · [新建导图模板](docs/preview-mindmap-new.png) · [导出格式菜单](docs/preview-mindmap-export.png) · [导图整页 PDF（真导出渲染）](docs/preview-mindmap-pdf.png)

## 功能

- **多根目录工作区**：自定义玻璃下拉菜单展示收藏目录的完整路径，可切换、移除或添加根目录，并保留每个目录打开的标签；支持命令行参数和拖入文件夹/文件。
- **Aqua 液态玻璃（默认）**：原创 clean-room 实现，不复制第三方 AGPL 源码或静态素材——低雾度通透玻璃、受光角/对角双层镜面内高光边、`999px` 胶囊选中态、圆角玻璃卡片与渐变强调色；顶部品牌标志、标题栏、任务栏图标仍随外观模式同步。
- **独立两栏「玻璃主题 / 设置」页**：顶栏齿轮按钮或 `Ctrl+,` 进入；顶部标题卡 + `实时生效` 胶囊 + 全局毛玻璃开关，左侧 6 个分类（外观与配色 / 玻璃与弹层 / 背景与壁纸 / 字体与排版 / 阅读与编辑 / 动效与装饰），右侧独立滚动玻璃卡片，底部固定 `已修改 N 项` + `一键还原` + `返回阅读`；`Esc` 或返回后恢复原标签与滚动位置。包含 8 套「正文字色 · 强调色」双色方案（深色/浅色/护眼自动适配）。
- **可独立调节的玻璃与弹层**：玻璃模糊度 `0–40px`、磨砂度 `0–100%`、玻璃亮度 `±100%`；弹层（菜单 / QuickOpen / 对话框 / 根目录下拉）有不透明度 `20–100%` 与模糊度 `0–40px`。每个滑块带渐变填充、数字框与单项 `↺` 还原，修改实时生效并写入 `state.json`。
- **纯离线背景与壁纸**：`流体`（色调 `0–360°`、浓度 `0–100%`、波动开关）/ `图片`（PNG/JPG/WEBP/GIF/BMP，≤20MB）/ `视频`（MP4/WEBM/MOV，≤200MB，最多 3 个；静音循环、自动压暗、视频模糊/亮度调节；无法解码时提示并回退流体）。素材只通过原生文件对话框导入并复制到应用私有壁纸目录，删除后安全回退流体；`LocalMediaHandler` 的 `/wallpaper?id=` 独立白名单 + HTTP `Range` 206 流式播放，不扩大任意盘读取权限。
- **排版与阅读偏好**：界面/代码字体、正文字号 12–24px、代码字号 11–20px、行高 1.2–2.2、正文最大宽度 640–1200px 或铺满、默认打开模式、仅 Markdown/文本默认开关、外部改动自动热重载；壁纸/视频上可选文字描边（代码、输入框、公式不受影响）。
- **免服务直启 / 嵌入资源兜底**：`wwwroot` 同时嵌入宿主程序集；磁盘 `wwwroot` 缺失时自动改用嵌入资源加载全部界面、字体和 Mermaid 分块。非开发模式不会接触或探测 Vite；即使显式 `--dev` 但本地开发服务器未启动，也会静默回退到本地资源，不再显示「启动服务 / 找不到 wwwroot」报错页。
- **Lab Glass 磨砂玻璃界面**：Win11 系统 Acrylic + 无边框 40px 可拖动玻璃标题栏 + 原生最小化/最大化/关闭按钮；关闭按钮悬停固定 `#E24B4A`、按下 `#C43B3A`。三枚静态环境光晕、浮层玻璃卡片/胶囊、Primary 渐变按钮、聚焦发光输入框与细滚动条；顶栏可一键开关毛玻璃，Acrylic 不可用时自动回退到实色光晕底。
- **文件树与目录管理**：展开/折叠、文件名过滤、仅 Markdown/文本开关、全文搜索、右键新建 `.md`/文件夹、重命名、移入回收站、复制绝对/相对路径、在资源管理器中显示。
- **全文搜索**：当前根目录下扫描 `.md` / `.markdown` / `.mdx` / `.txt`，跳过超过 5MB 的文件，返回行号与片段，最多 200 条；无权限与瞬时锁定的文件会自动跳过。
- **离线 GFM 阅读**：CommonMark + GFM 表格、删除线、任务列表、自动链接、脚注、YAML Frontmatter 元信息卡片、GitHub Alerts、highlight.js 代码高亮与复制、KaTeX 数学公式、Mermaid 流程图/时序图等。
- **Mermaid 放大查看**：点击图表或「放大」打开全屏弹窗，支持鼠标滚轮/按钮缩放、拖动平移、重置和源码查看；跟随亮/暗/护眼主题重绘。
- **幕布大纲与交互式思维导图**：顶栏「导图」或 `Ctrl+E` 进入；幕布式大纲（Enter 同级、Tab/Shift+Tab 升降级、Shift+Enter 备注、Alt+↑↓ 排序、拖动圆点排序、点击圆点聚焦 + 面包屑）与贝塞尔连接思维导图（滚轮缩放、空白拖拽平移、自适应居中、节点折叠/计数徽标、Tab/Enter 新建并原位编辑、F2 编辑、Delete 删除、Ctrl+↑/↓ 折叠/展开、左右分布/向右逻辑）。大文档首次打开自动折叠深层分支，避免一屏过小。
- **大纲 ↔ Markdown 双向同步（不丢内容块）**：Frontmatter、代码块、Mermaid、公式、表格、引用、段落等非大纲节点作为 raw 节点完整保留，默认「精简节点」隐藏、点「含内容块」可查看/编辑；有序列表、嵌套列表与列表内代码/引用/表格均按 Markdown 语义无损往返序列化。每次大纲编辑即时同步到当前标签，可在阅读 / 分屏 / 源码间切换查看。
- **导图模板与导出**：顶栏「新建导图」提供空白 / 会议纪要 / 项目拆解 / 读书笔记四套模板；「导出」支持 PNG（2x）/ SVG / PDF / Markdown / OPML / JSON / 独立 HTML。导图 PDF 使用独立整图打印页（不打印当前画布裁切），Markdown 导出默认另存为 `*-outline.md` 避免覆盖源文件。
- **阅读辅助**：右侧层级化大纲（H1–H6）——每个含子标题的条目可单独折叠/展开，顶栏提供全部折叠/展开按钮，并保持当前章节滚动高亮；本地相对图片安全加载；相对 Markdown 链接应用内互跳（含 `#anchor`）；外链仅允许 `http(s)` / `mailto` 交给系统浏览器。
- **外观模式**：深色 Night（全新默认）/ 浅色 Day / 护眼 EyeCare / 跟随系统。切换后正文、玻璃、弹层、WPF 标题栏、Acrylic 与任务栏图标实时同步；`Ctrl++` / `Ctrl+-` / `Ctrl+0` 调整正文字号。
- **任务栏图标同步**：程序图标与窗口标题栏品牌一致（圆角 M 标志）；`ApplicationIcon` 写入 exe，`Window.Icon` 随夜间/日间/护眼主题切换为对应配色（Night 青绿 / Day 矿物青 / EyeCare 橄榄绿）。
- **CodeMirror 6 轻编辑**：默认阅读态，`Ctrl+E` 在阅读 / 分屏实时预览 / 源码模式 / 导图间循环；行号、自动换行、查找/替换、Tab 缩进、Markdown 语法高亮；分屏双向行号锚点插值同步（大块/代码/Mermaid/表格尽量对齐）。
- **保真保存**：`Ctrl+S` 原子写入，保留原编码（UTF-8 / UTF-8 BOM / GBK）与换行符（LF / CRLF），不改动 YAML Frontmatter 或缩进；基础哈希冲突检测防止悄悄覆盖外部修改。
- **外部改动热重载**：180ms 防抖 + 自写回抑制。干净标签自动重读并保留滚动位置，提示「文件已更新（+X / -Y）」；有未保存编辑时绝不覆盖，提供「查看 Diff / 用磁盘覆盖 / 保留我的编辑」。
- **行级红绿 Diff**：基于 jsdiff `diffLines`，显示 `+X / -Y`、上下文折叠、上一处/下一处变更跳转、`退出 Diff`；顶栏 `Diff` 可随时查看本会话最近一次变化。
- **复制引用给 Agent**：状态栏点击路径复制绝对路径；文件树右键复制绝对/相对路径；阅读时选中文字可一键「复制引用」为带相对路径的 Markdown 引用块。
- **导出 PDF**：`Ctrl+Shift+E` 或顶栏 PDF 按钮，使用 WebView2 `PrintToPdfAsync` 和专用 `@media print` 排版。

## 目录结构

```text
MarkDownReader/
├── MarkDownReader.sln
├── README.md
├── docs/                              实机预览截图（preview-*.png）与原型预览（ui-glass-preview.html）
├── scripts/
│   ├── build.ps1                      安装依赖、类型检查、构建前端与 Host；-SkipInstall 可跳过安装，-Publish 同步 publish/
│   └── dev.ps1                        Vite Dev Server + Host --dev 联调
└── src/
    ├── MarkDownReader.Host/            .NET 9 WPF + WebView2 宿主
    │   ├── App.xaml(.cs)               CLI 参数与启动
    │   ├── MainWindow.xaml(.cs)        无边框 WindowChrome、40px 玻璃标题栏、WebView2
    │   ├── Shell/
    │   │   ├── AcrylicBackdrop.cs      Win11 Acrylic / Win10 模糊回退
    │   │   └── MaximizeWorkAreaHook.cs 最大化尊重工作区、不遮任务栏
    │   ├── Services/
    │   │   ├── StateStore.cs           state.json 原子读写
    │   │   ├── FileService.cs          目录树/编码/EOL/原子写入/回收站/搜索
    │   │   ├── WatcherService.cs       FileSystemWatcher + 防抖 + 自写回抑制
    │   │   ├── LocalMediaHandler.cs    本地图片安全代理 + /wallpaper?id=（Range 206）
    │   │   ├── WallpaperService.cs     壁纸导入/清单/删除与私有目录白名单
    │   │   ├── EmbeddedAppHandler.cs   wwwroot 缺失时的嵌入资源加载
    │   │   ├── BridgeRouter.cs         JSON-RPC 路由
    │   │   └── WorkspacePolicy.cs      允许路径范围
    │   └── wwwroot/                    前端构建产物（勿手改）
    └── frontend/
        ├── package.json
        ├── vite.config.ts              outDir → Host/wwwroot，base: './'
        └── src/
            ├── App.tsx / main.tsx
            ├── bridge/host.ts          postMessage Promise 封装与事件
            ├── markdown/               renderer.ts / mermaidRunner.ts
            ├── components/             TopBar、Sidebar、ReaderView、EditorView、DiffView、SettingsView、BackgroundLayer、MindMapOutlinerView、OutlinerEditor、MindMapCanvas、NewMindMapModal…
            ├── outliner/               types / parser / serializer / treeOps / layout / exporter
            ├── data/appearance.ts       Aqua 默认值、8 套双色方案、字体、外观校验与 DOM 变量映射
            ├── state/useAppStore.ts    Zustand 状态、appearance 持久化、壁纸状态、热重载与冲突处理
            ├── styles/                 theme.css / markdown.css / app.css / aqua.css / settings.css / mindmap.css
            ├── types/                  共享 TypeScript 类型
            └── utils/                  路径、DOM、Diff、剪贴板工具
```

## 环境要求

- Windows 10/11，已安装 WebView2 Evergreen Runtime（本机已验证 159.x）
- .NET 9 SDK/Runtime（本机 9.0.317）
- Node.js 24 + pnpm 9（本机 Node 24.22.3、pnpm 9.15.4）

## 构建与运行

```powershell
# 一键构建并同步 publish\（pnpm install + tsc + vite build + dotnet build + dotnet publish）
pwsh -File .\scripts\build.ps1 -Publish

# 运行 Release 宿主
.\src\MarkDownReader.Host\bin\Release\net9.0-windows\MarkDownReader.exe "D:\MarkDownReader"

# 直接运行发布包（无需 Vite / Node / 外部服务；wwwroot 缺失时使用嵌入资源）
.\publish\MarkDownReader.exe "D:\MarkDownReader"

# 打开单个文件
.\src\MarkDownReader.Host\bin\Release\net9.0-windows\MarkDownReader.exe "D:\MarkDownReader\README.md"

# 开发联调（Vite 127.0.0.1:5173 + Host --dev）
pwsh -File .\scripts\dev.ps1
```

框架依赖发布（体积小，需要目标机安装 .NET 9 Desktop Runtime / Windows Desktop）：

```powershell
dotnet publish .\src\MarkDownReader.Host\MarkDownReader.Host.csproj -c Release --no-self-contained -o .\publish
```

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl+P` | 快速打开当前根目录下的文件（模糊匹配文件名/路径） |
| `Ctrl+Shift+F` | 打开侧栏并聚焦全文搜索 |
| `Ctrl+E` | 阅读 → 分屏 → 源码 → 阅读 |
| `Ctrl+S` | 保存当前标签（保留原编码/EOL，原子写入） |
| `Ctrl+W` | 关闭当前标签（有未保存修改时确认） |
| `Ctrl+F` / `Ctrl+H` | CodeMirror 内查找 / 查找替换（分屏与源码模式） |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | 放大 / 缩小 / 重置正文字号 |
| `Ctrl+Shift+E` | 导出当前文档为 PDF |
| `Ctrl+,` | 打开独立全页「玻璃主题 / 设置」界面 |
| `Esc` | 关闭设置页（返回原阅读标签）、弹窗、Mermaid 放大视图等 |

## 数据与状态

- 持久化状态：`%LOCALAPPDATA%\MarkDownReader\state.json`
- 壁纸素材：`%LOCALAPPDATA%\MarkDownReader\wallpapers\`（`manifest.json` + 私有副本，原图片/视频路径不入库）
- WebView2 用户数据：`%LOCALAPPDATA%\MarkDownReader\WebView2`

`state.json` 保存根目录、当前根目录、各标签、当前标签、视图模式、侧栏宽度与开关、大纲开关、每文件滚动比例以及窗口大小/位置/最大化状态，并保存完整 `appearance` 外观对象（`stylePreset: "aqua"`、`themeMode: "dark"`、`colorSchemeId: "mist-peach"`、玻璃/弹层/流体/壁纸/排版/动效/阅读偏好等）；同时保留旧版顶层 `theme`、`glassEnabled`、`fontSize` 以向后兼容旧状态（无 `appearance` 时自动从旧字段迁移）。写状态采用临时文件 + 原子替换。

## 安全设计

- WebView2 只加载 `https://app.local`（磁盘虚拟主机映射或嵌入资源处理器，开发模式为本地 Vite）；顶层外网导航会被取消。嵌入处理器拒绝路径穿越，只响应 `app.local` 的构建资源。
- Markdown 渲染使用 `markdown-it` 且 `html: false`，原始 HTML 一律转义；KaTeX 关闭 `trust`，Mermaid 使用 `securityLevel: 'strict'`。页面附加 CSP，禁止外部脚本/图片/连接。
- 外链只允许 `http://`、`https://`、`mailto:`，经宿主白名单校验后由系统默认应用打开。
- 本地相对图片重写为 `https://local-media.invalid/?path=…`，宿主在 `WebResourceRequested` 中规范化路径并校验必须位于已打开根目录或当前活动文件目录内，只允许常见图片扩展名并返回正确 Content-Type；不满足时返回 403/404/415。
- 壁纸仅通过原生文件对话框选择，渲染层没有任何文件路径入参；`WallpaperService` 校验扩展名白名单与体积上限（图片 20MB / 视频 200MB、视频最多 3 个），以 GUID 文件名复制到私有 `wallpapers\` 目录并原子写清单。`/wallpaper?id=` 只解析清单中的条目并再次验证解析路径在壁纸目录内（未知/穿越 → 404），视频支持单范围 `200/206/416` 流式播放与 `Accept-Ranges`，不会提供任意路径读取。
- 图片、文件操作和搜索均限制在工作区允许路径范围内；HTML 里外链图片被替换为离线占位，不会发出网络请求。
- 删除文件/目录移入系统回收站（`RecycleOption.SendToRecycleBin`），不直接永久删除。
- 写入采用同目录临时文件 + `File.Move(overwrite: true)`；自写回按 `(路径, 新哈希, 到期时间)` 抑制，不会误吞内容不同的外部修改。
- 无边框窗口仍使用 Windows 标准命中区：标题栏拖动/双击最大化、6px 边缘缩放；`MaximizeWorkAreaHook` 保证最大化不覆盖任务栏。

## 验证

```powershell
# 一条命令：类型检查 → Vite build → Host Release build → publish（已安装依赖时可加 -SkipInstall）
pwsh -File "D:\MarkDownReader\scripts\build.ps1" -SkipInstall -Publish

pnpm --dir "D:\MarkDownReader\src\frontend" install
pnpm --dir "D:\MarkDownReader\src\frontend" exec tsc --noEmit
pnpm --dir "D:\MarkDownReader\src\frontend" build
dotnet build "D:\MarkDownReader\src\MarkDownReader.Host\MarkDownReader.Host.csproj" -c Release
dotnet publish "D:\MarkDownReader\src\MarkDownReader.Host\MarkDownReader.Host.csproj" -c Release --no-self-contained -o "D:\MarkDownReader\publish"

# 离线产出检查
Get-ChildItem "D:\MarkDownReader\src\MarkDownReader.Host\wwwroot" -Recurse | Select-Object -First 20
```

## 说明与边界

- MVP 仅面向 Markdown/文本文件阅读；非文本文件可管理但不提供预览。
- 本地相对 `.md` 链接应用内跳转；其他协议/外链按白名单交给系统浏览器。
- 导出 PDF 打印的是当前内容的渲染视图（含未保存的编辑），打印样式自动隐藏应用界面。
- `@media print` 在任意主题 / 毛玻璃 / Aqua / Lab 状态下强制纯白纸面 + 深色文字，隐藏壁纸、图片/视频背景、光晕、文字描边、透明、阴影、设置界面与其它界面元素，并重置正文字号/行高/阅读宽度。
- 外部文件被重命名/删除时，监听器会刷新文件树并给打开标签提示；不会静默丢失未保存内容。
- Aqua 液态玻璃与设置页为原创 clean-room 实现（包含 8 套双色配色、CSS 流体场、壁纸服务等），未复制 AGPL 插件源码或静态壁纸/字体。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
