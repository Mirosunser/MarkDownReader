# MarkDownReader 界面重构与免服务直启方案（参考 Protocol Lab）

> 编写时间：2026-12-24  
> 参考源：`D:\repos\ProtocolLab`（`docs/DesignStandards/DESIGN-SYSTEM.md`、`docs/DesignStandards/tokens.css`、`src/TcpUdpProtocolTestTool.App/Shell/AcrylicBackdrop.cs`、`src/TcpUdpProtocolTestTool.App/Theme/ThemeService.cs`、`docs/Designs/_preview/01-console-night.png`、`03-theme-family.png`、`04-glass-buttons.png`、`05-glass-surfaces.png`）  
> 目标：
> 1. **零服务依赖、双击 exe 直启零报错**：彻底消除任何“需要启动 Vite / 外部服务 / 构建脚本”的报错界面与困惑，确保发布目录或单独双击 `MarkDownReader.exe` 都能直接启动并进入完整应用。
> 2. **磨砂玻璃视觉升级（Protocol Lab 同款实验室玻璃风格）**：引入 Windows 11 系统 Acrylic 毛玻璃宿主 + 半透明分层卡片 + 静态环境光晕 + 玻璃高光按钮 + 少线高对比排版，在保留全部既有 MVP 功能与长文阅读舒适度的前提下大幅提升设计感。

---

## 一、问题 1：双击 exe 直启、彻底消除“启动服务”报错

### 现状排查
- `MainWindow.xaml.cs` 中存在两处容易让用户误解或触发报错的逻辑：
  1. 若 `wwwroot\index.html` 不在 exe 同级目录（例如用户单独拷贝/运行了 `MarkDownReader.exe`），会提示“前端资源尚未构建…请运行 `scripts\build.ps1`”。
  2. 若以 `--dev` 启动且 `127.0.0.1:5173` 未运行，会展示“无法连接 Vite 开发服务器…请运行 `scripts\dev.ps1`”。
  3. 日志里即使 `dev=False` 也打印了 `devUrl=http://127.0.0.1:5173/`，容易引起混淆。
  4. 上次 `Start-Process d:\MarkDownReader\publish\MarkDownReader.exe` 曾出现一次未签名 exe 拦截/取消提示，且 `publish\` 尚未纳入 `scripts/build.ps1` 自动更新流程。

### 改造要求
1. **内嵌 `wwwroot` 作为兜底资源（双轨加载）**：
   - 保持正常情况下磁盘 `wwwroot\` 目录的 `SetVirtualHostNameToFolderMapping("app.local", wwwroot, Allow)`（加载快、便于调试）。
   - 同时在 `MarkDownReader.Host.csproj` 将 `wwwroot\**\*` 额外标记为 `<EmbeddedResource>`（或按明确逻辑名称生成资源清单），新增 `EmbeddedAppHandler`：当磁盘 `wwwroot\index.html` 不存在时，自动拦截 `https://app.local/*` 并从嵌入资源返回对应文件与正确 `Content-Type`（`.html/.js/.css/.woff2/.woff/.ttf/.svg/.png/.json` 等）。
   - 结果：**即便用户把 `MarkDownReader.exe`（连同 `.dll`）单独拿去用，也绝不会再报“未找到 wwwroot / 请运行 build.ps1”**。
2. **禁止默认接触开发服务器 & `--dev` 友好回退**：
   - 正常双击启动（无 `--dev`）时：**绝不访问、绝不等待、绝不日志打印 `devUrl`/`5173`**（日志仅记录 `mode=standalone` 与实际加载源 `disk` 或 `embedded`）。
   - 即使显式传了 `--dev` 但 `127.0.0.1:5173` 无法连接（超时/重试 2 次即止，不超过 1.5s），**自动无缝回退加载本地打包的 `wwwroot`（磁盘优先，其次嵌入资源）**，不再弹出“无法连接 Vite 开发服务器”的报错白页！
3. **统一 Release 发布入口**：
   - 更新 `scripts/build.ps1`：在编译 `Release` 成功后，可同步输出/提供清晰的 `d:\MarkDownReader\publish\` 发布包（或增加 `-Publish` 开关并默认在构建说明中标明可直接双击 `d:\MarkDownReader\publish\MarkDownReader.exe`）。
   - 验证在**未启动任何 Vite/Node/后端服务**的情况下，直接启动 `MarkDownReader.exe` 与 `publish\MarkDownReader.exe`（含 `dotnet publish\MarkDownReader.dll`）均能秒开进入界面且无任何报错或控制台黑框。
   - **可选加分**：在 `MarkDownReader.Host.csproj` 确认 `<OutputType>WinExe</OutputType>`（无黑框），并在启动检查中只保留真正必要的 `WebView2RuntimeNotFoundException` 中文提示。

---

## 二、问题 2：磨砂玻璃界面重构（复刻 Protocol Lab 设计语言）

严格对照 `D:\repos\ProtocolLab\docs\DesignStandards\DESIGN-SYSTEM.md` 与 `tokens.css` 的规范，将 **MarkDownReader** 升级为「**实验室玻璃（Lab Glass）**」阅读工作台。

### 2.1 宿主层（WPF + Windows 11 Acrylic）
1. **移植 `AcrylicBackdrop.cs`**（参考 `D:\repos\ProtocolLab\src\TcpUdpProtocolTestTool.App\Shell\AcrylicBackdrop.cs`）：
   - Win11 优先使用 `DwmExtendFrameIntoClientArea`（四边 `-1`）+ `DwmSetWindowAttribute(DWMWA_SYSTEMBACKDROP_TYPE = 3 /* Acrylic */)` + `DWMWA_USE_IMMERSIVE_DARK_MODE`。
   - Win10/低版本回退 `SetWindowCompositionAttribute` 的 `ACCENT_ENABLE_ACRYLICBLURBEHIND`。
   - **必须做好降级兜底**：若系统不支持 Acrylic 或禁用透明效果，窗口与 WebView2 自动使用带有柔和径向光晕的深色/浅色/护眼底色，视觉依然是通透磨砂玻璃质感，绝不出现黑底或花屏。
2. **无边框玻璃窗体 + 原生窗控（WindowChrome）**：
   - `MainWindow.xaml`：`WindowStyle="None"`、`AllowsTransparency="False"`、`Background="Transparent"`，配置 `<WindowChrome.WindowChrome>`：`CaptionHeight="40"`、`ResizeBorderThickness="6"`、`GlassFrameThickness="-1"`、`UseAeroCaptionButtons="False"`、`CornerPreference="Round"`（如 Win11 支持）。
   - 做好**最大化不遮挡任务栏**处理（`WM_GETMINMAXINFO` / 工作区裁剪，参考 `ProtocolLab\Shell\MaximizeWorkAreaHook.cs` 的思路）。
   - 顶部右侧原生放置 **46×40 窗控按钮（最小化 / 最大化·还原 / 关闭）**，无边框默认透明：
     - 最小化/最大化悬停：`TopHover` 底 + `HeadStrong` 图标；
     - **关闭按钮悬停永远是 `#E24B4A` 白图标，按下 `#C43B3A`（全主题固定，不随主题改变）**。
   - **WebView2 透明背景**：在初始化完成后设置 `WebView.DefaultBackgroundColor = System.Drawing.Color.Transparent`（注意 `Microsoft.Web.WebView2.Wpf.WebView2.DefaultBackgroundColor`），并确保 `RootGrid.Background = Brushes.Transparent`，让系统 Acrylic 真正透进前端界面！
   - 顶部 **40px** 标题条留出拖拽区（WPF 原生标题栏承载品牌小方块 + 当前文档标题 + 右侧窗控按钮，或通过 `WindowChrome.IsHitTestVisibleInChrome="True"` 把可交互按钮放行，确保**拖动窗口、双击最大化、边缘缩放、Aero Snap** 100% 顺滑无 WebView2 冲突）。
   - 支持 **`app.setGlassEnabled`** IPC（持久化于 `state.json` 的 `glassEnabled`，默认 `true`），让用户可随时在设置/顶栏切换磨砂强度/开关。

### 2.2 前端三层磨砂玻璃架构（参考 `05-glass-surfaces.png` & `04-glass-buttons.png`）

#### L0：环境画布 + 静态光晕（Ambient Canvas）
- `html, body` 背景在磨砂开启时为半透明主题罩层（如 `color-mix(in srgb, var(--pl-bg) 36%, transparent)`；若宿主的 Acrylic 未启用或 `glassEnabled=false`，则提高到 `94–100%` 渐变实底）。
- 在 `#root` 底层放置 **3 枚固定、不可点击、低透明度柔和环境光斑**（`filter: blur(70px)`，`pointer-events: none`，无逐帧动画，零性能负担）：
  - **Night (`dark`)**：左下 `--pl-blue` (`#35E0C8`, `0.16`)、右上 `--pl-accent-alt` (`#3D8BFF`, `0.15`)、中下 `--pl-green` (`#3DDC97`, `0.09`)。
  - **Day (`light`)**：左下 `#0FA394` (`0.12`)、右上 `#2F6FE0` (`0.10`)、中下 `#1F9D63` (`0.06`)。
  - **EyeCare (`sepia`)**：左下 `#55803A` (`0.10`)、右上 `#8FAF3E` (`0.09`)、中下 `#C8B98A` (`0.12`)。
- *(注意：打印 / 导出 PDF 时 `@media print` 必须彻底隐藏光晕、关闭透明与 `backdrop-filter`，强制纯白纸面深色文字！)*

#### L1：分层玻璃容器（少线原则）
- **去掉生硬的 1px 实心竖线/横线分割**，改用 **`10–12px` 窗口内间距 + `border-radius: 14px` 独立悬浮玻璃面板**（左侧栏卡片、中央阅读/编辑/Diff 主卡、右侧大纲卡片、顶栏胶囊/操作条）。
- 每个玻璃容器规范：
  - **夜间 (`dark`)**：`background: color-mix(in srgb, var(--pl-card) 58%, transparent);`、`backdrop-filter: blur(22px) saturate(135%);`、`border: 1px solid rgba(255, 255, 255, 0.14);`、柔和深阴影 `0 12px 32px rgba(5, 13, 22, 0.35)`。
  - **日间 (`light`)**：`background: color-mix(in srgb, #FFFFFF 62%, transparent);`、`backdrop-filter: blur(22px) saturate(125%);`、`border: 1px solid rgba(255, 255, 255, 0.65);`、`box-shadow: 0 8px 28px rgba(31, 56, 84, 0.08), inset 0 1px 0 rgba(255,255,255,0.8);`。
  - **护眼 (`sepia`)**：`background: color-mix(in srgb, #F6EFDA 68%, transparent);`、`backdrop-filter: blur(20px);`、`border: 1px solid rgba(216, 203, 166, 0.72);`。
  - **内高光（GlassHighlight）**：顶部叠加 `linear-gradient(180deg, rgba(255,255,255,0.16) 0%, rgba(255,255,255,0.03) 42%, transparent 50%)`（浅色主题提高到 `0.45→0`），圆角 = 外圆角 − 1px，`pointer-events: none`。
- **可读性铁律（来自 Protocol Lab 规范）**：
  - 只有**容器外壳**做透光磨砂；**Markdown 正文阅读区**适当提高底板不透明度（如 72%–82%）保证长文阅读零疲劳；**标题、正文文字、代码块、表格斑马纹、输入框、Diff 行文字**全部保持清晰高对比度！

#### L2：玻璃按钮、输入、导航与芯片
- **Primary 主按钮**（同一视图最多 1 个，如「保存」或确认弹窗确定）：
  - `background: linear-gradient(90deg, var(--pl-accent-soft), var(--pl-accent-alt));`（配合 `0.78–0.85` 不透明度质感）
  - 顶部 `1px` 内高光（白 `45% → 0%`），外描边 `1px solid rgba(255,255,255,0.32)`，圆角 `9px`
  - 主题色阴影 `0 6px 14px color-mix(in srgb, var(--pl-blue) 30%, transparent)`
  - 悬停 `transform: translateY(-2px)`（`140ms cubic-bezier(0.25, 0.1, 0.25, 1)`）+ 阴影增强；按下 `opacity: 0.88`
  - **夜间文字必须为深色 `#06131F`（`--pl-on-accent`）**，日间为 `#FFFFFF`，护眼为 `#F6EFDA`（严格按 `tokens.css`）！
- **Secondary / Ghost 按钮 & 工具栏图标按钮**：
  - 半透明玻璃底（`SecondaryBg` / `GhostBg`），圆角 `8px`，无生硬实框，悬停上浮 `-2px` + 柔和阴影。
- **输入框 / 过滤框 / QuickOpen**：
  - 凹陷玻璃底 `Input`（不透明度偏高保可读），圆角 `8px`，聚焦时显示 **主题强调色色辉**（`border-color: var(--pl-blue); box-shadow: 0 0 0 1px var(--pl-blue), 0 0 14px color-mix(in srgb, var(--pl-blue) 35%, transparent);`），禁止使用系统默认蓝轮廓。
- **导航项 / 文件树节点 / 大纲项**：
  - 圆角 `8–10px`，无横线分割；选中项用柔和玻璃选中底 `SelectBg`/`TopActiveBg` + 强调色文字/图标（或左侧 3px 圆角强调色细条）；悬停轻推 `translateX(2–3px)`（`120ms`）。
- **标签栏 & 模式切换芯片（阅读 / 分屏 / 源码）**：
  - 分段式玻璃胶囊（Segmented Control）+ 选中芯片 `ChipOn` 底色 + `Blue` 加粗文字，未选透明/低对比，过渡顺滑。
- **Eyebrow 标签 & 品牌标识**：
  - 顶栏/侧栏/空状态加入 Protocol Lab 标志性的品牌小方块（圆角 `6px`，`--pl-logo-bg` + `--pl-logo-ink`）与 `10px Bold` 全大写追踪标签（如 `MARKDOWN READER / WORKSPACE`、`OUTLINE`、`SEARCH`、`DIFF`）。
- **状态胶囊（StatusBar / 热重载提示）**：
  - 圆角 `18px` 胶囊状磨砂微浮条，显示状态圆点（`#3DDC97` 已同步 / 琥珀 未保存）、编码、EOL、字数、文件绝对路径（点击复制）。
- **弹出层 / Modal / 右键菜单 / MermaidModal / QuickOpenModal**：
  - 高密度磨砂玻璃实底（避免透字看不清），圆角 `12px–14px`，`1px` 细描边，深阴影 `0 16px 48px rgba(0,0,0,0.45)`，顶部内高光。
- **滚动条**：极细半透明玻璃拇指，悬停提亮，无轨道背景。

### 2.3 三套主题调色板精确映射（保持 `state.json` 键名兼容）

| 应用键名 | 对应 Protocol Lab 主题 | 视觉故事 | 主强调渐变 |
| --- | --- | --- | --- |
| `dark`（**无历史状态时默认推荐**） | **Night（夜间）** | 深海青实验室玻璃（最能体现磨砂玻璃质感） | `#35E0C8` → `#3D8BFF` |
| `light` | **Day（日间）** | 矿物晨光白玻璃 | `#0FA394` → `#2F6FE0` |
| `sepia` | **EyeCare（护眼）** | 米绢底 + 橄榄绿低饱和 | `#55803A` → `#8FAF3E` |

*(注：若用户已保存过 `state.json` 的 `theme`，尊重用户选择；全新启动默认 `dark`，顶栏一键在「夜间 / 日间 / 护眼」三套玻璃主题间切换，并同步 DWM 深浅色与 Acrylic 参数。)*

---

## 三、改动范围清单（约束）

1. **允许新增/修改**：
   - `src/MarkDownReader.Host/Shell/AcrylicBackdrop.cs`（新增，移植自 Protocol Lab）
   - `src/MarkDownReader.Host/Shell/MaximizeWorkAreaHook.cs`（新增，修复无边框窗口最大化不遮任务栏）
   - `src/MarkDownReader.Host/Services/EmbeddedAppHandler.cs`（新增，`wwwroot` 嵌入兜底处理器）
   - `src/MarkDownReader.Host/MarkDownReader.Host.csproj`（嵌入 `wwwroot` 资源，保证 `CopyToOutputDirectory` & `CopyToPublishDirectory` 保留）
   - `src/MarkDownReader.Host/MainWindow.xaml` & `MainWindow.xaml.cs`（无边框 `WindowChrome`、40px 原生玻璃标题栏+红悬停关闭按钮、`AcrylicBackdrop`、`WebView.DefaultBackgroundColor = Transparent`、消除 dev 报错弹窗并自动回退、日志不再在非 dev 模式打印 `devUrl`）
   - `src/MarkDownReader.Host/Services/BridgeRouter.cs` & `StateStore.cs`（支持 `app.setGlassEnabled` 与返回 `acrylicEnabled` 初始化字段；默认主题改为 `dark` 仅在缺失时生效）
   - `src/frontend/src/styles/theme.css`、`app.css`、`markdown.css`（全量切换为 Protocol Lab 磨砂玻璃 Token、光晕、卡片、按钮、芯片、输入框、滚动条、弹窗、动效、`@media print` 白纸还原）
   - `src/frontend/src/components/`（`TopBar.tsx`、`Sidebar.tsx`、`OutlinePanel.tsx`、`ReaderView.tsx`、`EditorView.tsx`、`DiffView.tsx`、`QuickOpenModal.tsx`、`MermaidModal.tsx`、`Modal.tsx`、`UpdateBanner.tsx`、`StatusBar.tsx`：配合无边框顶部标题栏结构调整、少线玻璃卡片布局、新增磨砂开关按钮、Protocol Lab Eyebrow/胶囊/按钮样式类）
   - `src/frontend/src/bridge/host.ts`、`src/frontend/src/state/useAppStore.ts`、`src/frontend/src/types/index.ts`、`src/frontend/src/App.tsx`（对接 `acrylicEnabled` / `glassEnabled`）
   - `scripts/build.ps1`（支持 `-Publish` 并同步生成最新 `d:\MarkDownReader\publish\`，便于直接双击运行）
2. **严禁修改**：
   - `d:\MarkDownReader\docs\github-markdown-readers-research.md`
   - `d:\MarkDownReader\docs\plan-mvp.md`
   - `d:\MarkDownReader\docs\plan-ui-glass-redesign.md`
   - 不要改动 `D:\repos\ProtocolLab` 里的任何文件（**严格只读参考**）。
   - 不要引入任何外部 CDN 或新 npm 依赖（零额外包体积）。
   - 不要回退已验收的安全性（`LocalMediaHandler` 双重校验、`html: false`、Mermaid `strict`、`shell.openExternal` 白名单、回收站删除、乐观锁原子写入）。

---

## 四、验收标准与验证命令

```powershell
# 1. 前端类型检查 + 构建（输出到 src/MarkDownReader.Host/wwwroot）
pnpm --dir "d:\MarkDownReader\src\frontend" exec tsc --noEmit
pnpm --dir "d:\MarkDownReader\src\frontend" build

# 2. .NET 9 Release 编译 + 发布到 publish\（确保嵌入最新 wwwroot）
dotnet build "d:\MarkDownReader\MarkDownReader.sln" -c Release
dotnet publish "d:\MarkDownReader\src\MarkDownReader.Host\MarkDownReader.Host.csproj" -c Release --no-self-contained -o "d:\MarkDownReader\publish"

# 3. 核验免服务直启与无外部 CDN
# - 在无 Vite 进程情况下运行 MarkDownReader.exe 与 --dev 回退测试
# - 将 publish\ 中除 wwwroot 外的内容复制到临时目录单独运行，验证内嵌资源兜底无报错
# - 扫描 wwwroot 与 src/frontend/src 无任何 CDN URL
```

验收清单：
- [ ] `tsc --noEmit`、`pnpm build`、`dotnet build -c Release`、`dotnet publish` 全部 0 错误、0 警告（允许 Vite Mermaid chunk 提示）。
- [ ] 无 Vite / 无任何外部服务时双击 `MarkDownReader.exe` 直接打开进入主界面，无任何“启动服务 / 未找到 wwwroot”报错；即使传 `--dev` 且 5173 未开也会优雅回退。
- [ ] 即使临时移走/缺失磁盘 `wwwroot\`，仍可从嵌入资源正常启动加载完整界面（含 KaTeX 字体与 Mermaid）。
- [ ] Win11 Acrylic 毛玻璃真实透出桌面/壁纸模糊，标题栏 40px 可拖动/双击最大化/贴边缩放，关闭按钮悬停永远是 `#E24B4A` 红色，最大化不遮挡任务栏。
- [ ] 夜间（默认）/ 日间 / 护眼三套 Protocol Lab 玻璃主题完整切换（含光晕、玻璃高光、Primary 按钮渐变与文字对比、输入聚焦强调色辉光），切换 `毛玻璃` 开关可即时生效并持久化。
- [ ] 所有既有功能（目录树 CRUD、搜索、快开、阅读/分屏/源码、热重载、Diff、Mermaid 放大、PDF 白纸导出）回归正常。
- [ ] 导出 PDF 为纯白背景深色文字，无光晕/透明/界面元素泄漏。
