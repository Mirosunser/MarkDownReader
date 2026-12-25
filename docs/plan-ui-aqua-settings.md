# MarkDownReader 独立设置界面与 Aqua 液态玻璃升级方案

> 编写时间：2026-12-24  
> 前置基线：已完成 `#30`（免服务直启 + EmbeddedResource 兜底 + Win11 `AcrylicBackdrop` + `MaximizeWorkAreaHook` + 40px 无边框 `WindowChrome` + 红悬停关闭按钮 + 主题联动 `.ico` 图标 + 自定义根目录下拉 + 可折叠大纲）。  
> 参考设计：
> - 用户最偏爱的视觉风格：**`@zhubai0528/dsh-client-ui-aqua-community-fix`（Aqua 液态玻璃）** 的设计理念——超通透低雾度液态玻璃、1px 镜面内高光边、胶囊选中态、流体/图片/视频背景、独立可调滑块与两栏设置页（参考用户上传的「玻璃主题 → 背景与壁纸」截图及预览图 [ui-glass-preview.html](ui-glass-preview.html)）。
> - **版权与原创红线**：该插件为 **AGPL-3.0**，**严禁复制粘贴其源码（`lib/client.js` 等）或静态壁纸/字体文件**；全部 CSS/TS/C# 必须为本仓库原创 Clean-Room 实现。

---

## 一、核心升级目标

1. **新增独立全页「设置 / 玻璃主题」界面**：两栏结构（左侧固定 6 个分类导航 + 右侧独立滚动详情卡片），顶部标题卡 + 右上「实时生效」胶囊与全局磨砂开关，底部固定「已修改 N 项」+「一键还原」+「返回阅读」。
2. **默认视觉升级为 Aqua 液态玻璃（保留切换回 Protocol Lab 风格）**：
   - 将既有 `Lab Glass` 保留为可选风格预设，新增 **`aqua`（默认）** 风格预设：低雾度通透玻璃、细腻双层镜面内高光边（受光角亮 / 对角暗）、圆角胶囊选中态（`999px`）、独立弹层不透明度与模糊度、可选文字描边（text-halo）。
3. **支持三种背景来源（纯离线、零 CDN）**：
   - **流体（默认）**：纯 CSS / 轻量 SVG 柔和流动渐变板（可调色调 `0–360°`、浓度 `0–100%`、流体波动开关）。
   - **图片壁纸**：通过原生文件对话框选择本地 `.png/.jpg/.jpeg/.webp/.gif/.bmp`（≤ 20 MB），拷贝至 `%LOCALAPPDATA%\MarkDownReader\wallpapers\` 持久化管理（列表展示缩略图、选中激活、`+ 自定义图片` 虚线玻璃卡、`删除` 按钮）。
   - **视频壁纸**：选择本地 `.mp4/.webm/.mov`（≤ 200 MB，最多 3 个），同样存至 `%LOCALAPPDATA%\MarkDownReader\wallpapers\`；支持本地视频自动静音循环播放、自动压暗保可读、`视频模糊度` 与 `视频亮度` 调节，并在 `LocalMediaHandler` 中实现 **HTTP `Range`（`206 Partial Content`）** 播放支持（若 WebView2 内某编码无法解码则优雅提示并回退到封面/流体，不崩溃）。
4. **「正文字色 · 强调色」双色配色方案卡片**：
   - 4 列自适应网格（窄窗自动降列），每张卡片展示 `Aa` 样例 + 中文名（如 `云雾白 · 蜜橙`、`冷月白 · 暖金`、`象牙白 · 雾蓝`、`玫瑰白 · 冰蓝`、`薄荷白 · 浅粉`、`暖米白 · 天青`、`深海青 · 电光蓝`、`墨黑 · 朱橙`）+ 正文色/强调色两个圆点；浅色/深色/护眼自动映射对应明暗版本，选中态使用该方案自己的强调色细框 + 胶囊内高光。
5. **保持全部既有能力与安全红线**：免服务直启（磁盘+嵌入 `wwwroot`）、`LocalMediaHandler` 路径白名单校验（新增壁纸目录独立白名单，不扩大任意盘读取权限）、`html: false`、Mermaid `strict`、删除进回收站、`@media print` 纯白 PDF 导出（打印时完全禁用壁纸、视频、光晕、文字描边与玻璃透明）。

---

## 二、数据结构与持久化设计（`state.json`）

在 `state.json` 新增 `appearance` 对象（向后兼容旧版顶层 `theme`、`glassEnabled`、`contentFontSize`）：

```json
{
  "appearance": {
    "stylePreset": "aqua",            // "aqua" (默认) | "lab"
    "themeMode": "dark",              // "dark" | "light" | "sepia" | "system"
    "colorSchemeId": "mist-peach",    // 双色配色方案 ID（随明暗自动适配）
    "glassEnabled": true,
    "glassBlurPx": 20,                // 0–40 (step 0.5)
    "glassFrostPct": 14,              // 0–100 (step 1)
    "glassBrightnessPct": 0,          // -100..100 (step 1)
    "popupOpacityPct": 68,            // 20–100 (step 1)
    "popupBlurPx": 20,                // 0–40 (step 0.5)
    "bgSource": "fluid",              // "fluid" | "image" | "video"
    "fluidHueDeg": 215,               // 0–360 (step 1)
    "fluidSaturationPct": 38,         // 0–100 (step 1)
    "fluidAnimated": true,
    "selectedWallpaperId": null,      // wallpaper 文件 ID
    "wallpaperBlurPx": 0,             // 0–40 (step 0.5)
    "wallpaperFrostPct": 0,           // 0–100 (step 1)
    "videoBlurPx": 6,                 // 0–40 (step 0.5)
    "videoBrightnessPct": 45,         // 0–100 (step 1)
    "bgBrightnessPct": 0,             // -100..100 (step 1)
    "textHaloEnabled": true,          // 壁纸/视频文字描边开关
    "fontFamilyUi": "default",        // default | yahei | dengxian | pingfang | system
    "fontFamilyMono": "default",      // default | cascadia | consolas | jetbrains
    "contentFontSize": 16,            // 12–24 (step 1)
    "codeFontSize": 13,               // 11–20 (step 1)
    "lineHeight": 1.72,               // 1.2–2.2 (step 0.05)
    "contentMaxWidth": 860,           // 640–1200 或 0=铺满
    "capsuleMotionEnabled": true,
    "ambientBreathEnabled": false,
    "hoverGlowEnabled": true,
    "defaultViewMode": "read",        // "read" | "split" | "source"
    "autoReloadExternal": true
  }
}
```

*(若 `appearance` 不存在但旧版 `state.json` 有 `theme`/`glassEnabled`/`contentFontSize`，前端初始化时自动迁入对应字段，不丢旧设置。)*

---

## 三、后端宿主改动（.NET 9 WPF）

1. **`Services/HostPaths`（位于 `HostLog.cs`）**：
   - 新增 `public static string WallpapersDirectory => Path.Combine(AppDataDirectory, "wallpapers");`
   - 新增壁纸元数据清单文件 `wallpapers/manifest.json`（记录 `id`, `kind: "image"|"video"`, `name`, `fileName`, `ext`, `size`, `createdAt`, `posterFileName?`）。
2. **`Services/WallpaperService.cs`（新增）**：
   - 严格校验扩展名白名单（图片：`.png/.jpg/.jpeg/.webp/.gif/.bmp`；视频：`.mp4/.webm/.mov`）及大小上限（图片 20 MB，视频 200 MB）。
   - 生成安全文件名（`<guid><ext>`），拷贝至 `WallpapersDirectory`；视频限制最多 3 个（超出给出清晰中文错误）。
   - 方法：`List()`、`ImportImageAsync(sourcePath)`、`ImportVideoAsync(sourcePath)`、`Delete(id)`、`TryResolveWallpaperPath(id, out fullPath, out contentType)`。
   - **安全要求**：绝不允许通过 id 注入 `..` 或路径分隔符，解析后必须 `FsUtil.IsSameOrInside(WallpapersDirectory, fullPath)`。
3. **`Services/LocalMediaHandler.cs`**：
   - 新增支持 `https://local-media.invalid/wallpaper?id=<id>`（仅允许查 `WallpaperService.TryResolveWallpaperPath`）。
   - 为视频请求（及可选常规请求）实现标准 **HTTP `Range: bytes=start-end`** 响应（返回 `206 Partial Content`、`Accept-Ranges: bytes`、`Content-Range`、`Content-Length`），保证本地 `.mp4/.webm/.mov` 流畅循环播放与拖拽；非法 Range 返回 `416`。
   - 图片仍返回 `X-Content-Type-Options: nosniff`，SVG 保留 `sandbox` CSP。
4. **`Services/BridgeRouter.cs` + `MainWindow.xaml.cs`**：
   - 新增 IPC 方法：
     - `dialog.pickWallpaperImage`（原生 `OpenFileDialog`，过滤图片扩展名）
     - `dialog.pickWallpaperVideo`（原生 `OpenFileDialog`，过滤视频扩展名）
     - `wallpaper.list`
     - `wallpaper.importImage`（接收对话框选出的或直传的已授权路径，或直接合并为 `wallpaper.pickAndImportImage` 避免暴露额外任意路径导入 IPC——**推荐合并为 `wallpaper.pickAndImportImage` / `wallpaper.pickAndImportVideo`，安全性最高！**）
     - `wallpaper.delete`
     - `app.setTheme` 继续同步 `Window.Icon`（Night/Day/EyeCare）+ DWM 深浅色 + `AcrylicBackdrop`。
     - 可选：`themeMode === 'system'` 时读取系统当前浅/深色（`AppsUseLightTheme` 注册表值）并在 `app.getInit` / `app.getSystemTheme` 返回。

---

## 四、前端界面设计（独立设置界面 + Aqua 液态玻璃）

### 4.1 入口与切换交互
- **TopBar** 右侧新增简洁的 **「设置」齿轮按钮**（`aria-label="打开设置"`, 快捷键 `Ctrl+,`）。
- 点击后主内容区切换为**全幅独立设置界面**（覆盖文件树+阅读区，保留顶部 40px 原生玻璃标题栏；背景实时透出流体/图片/视频，拖滑块当场实时看到整个界面的变化！）。
- 按 `Esc` 或点击底部/右上 **「返回阅读」** 立即回到刚才的标签页和滚动位置，零数据丢失。

### 4.2 独立设置界面布局（严格对标用户截图）

```text
┌──────────────────────────────────────────────────────────────────────┐
│ 顶部标题卡 (Glass)                                                    │
│  玻璃主题                                          [● 实时生效] [✓ 开启] │
│  全局玻璃质感、模糊度、磨砂度、背景与配色都可自由调节                     │
├───────────────┬──────────────────────────────────────────────────────┤
│ 左侧分类导航   │ 右侧详情区（独立滚动，按分类切换）                      │
│ (固定 ~204px)  │                                                      │
│  外观与配色    │  玻璃主题 / {当前分类}                                │
│  玻璃与弹层    │  {大标题}                                             │
│ > 背景与壁纸   │  {简短说明}                                           │
│  字体与排版    │                                                      │
│  阅读与编辑    │  ┌─ 玻璃设置卡片 ─────────────────────────────────┐  │
│  动效与装饰    │  │ 背景来源                         [流体][图片][视频] │  │
│               │  │ ┌──────┐ ┌──────┐ ┌────────┐                    │  │
│               │  │ │封面1 │ │封面2 │ │   +    │  [删除]             │  │
│               │  │ └──────┘ └──────┘ │自定义  │                    │  │
│               │  │ └──────┘ └──────┘ └────────┘                    │  │
│               │  │ 模糊度            ━━━━●─────  [  6 px] [↺]      │  │
│               │  │ 视频亮度          ━━━━━━━●──  [ 45  %] [↺]      │  │
│               │  │ 背景亮度          ━━━━━●────  [  0  %] [↺]      │  │
│               │  │ 壁纸文字描边                               [●]  │  │
│               │  └─────────────────────────────────────────────────┘  │
├───────────────┴──────────────────────────────────────────────────────┤
│ 底部固定栏：已修改 N 项                          [↺ 一键还原] [返回阅读] │
└──────────────────────────────────────────────────────────────────────┘
```

### 4.3 6 个分类详情

1. **外观与配色**
   - 风格预设分段按钮：`Aqua 液态玻璃`（默认） / `Lab 实验室玻璃`
   - 外观模式分段按钮：`深色` / `浅色` / `护眼` / `跟随系统`
   - **「Aa」双色配色方案卡片网格**（4 列自适应，内置至少 8 套协调的双色方案，每张卡含 `Aa`、中文名、正文色/强调色圆点；选中卡片使用该方案自己的强调色细描边 + 内高光）：
     - `mist-peach`：云雾白 · 蜜橙（`#EBECEE` / `#FFA26B`；浅色版 墨黑 · 朱橙）
     - `moon-gold`：冷月白 · 暖金（`#E8EEF7` / `#F5C76B`；浅色版 黛墨 · 琥珀）
     - `ivory-blue`：象牙白 · 雾蓝（`#F2EFE9` / `#6E9BE8`；浅色版 灰石 · 湖蓝）
     - `rose-ice`：玫瑰白 · 冰蓝（`#F3ECEF` / `#7FD2F0`；浅色版 深梅 · 冰青）
     - `mint-pink`：薄荷白 · 浅粉（`#E9F3EF` / `#F09AC2`；浅色版 松墨 · 樱粉）
     - `rice-cyan`：暖米白 · 天青（`#F0ECE1` / `#4DCFD4`；浅色版 茶墨 · 天青）
     - `lab-teal`：极夜白 · 实验室青（`#F2F8FC` / `#35E0C8`；浅色版 墨蓝 · 青绿）
     - `sage-olive`：米绢 · 橄榄绿（护眼推荐，`#E8E2CE` / `#8FAF3E`；浅色版 深褐 · 橄榄）
2. **玻璃与弹层**
   - 实时玻璃预览块（直观展示模糊/磨砂/高光/文字清晰度）
   - 滑块 + 数字框 + 单独 `↺`：`玻璃模糊度`、`磨砂度`、`玻璃亮度`、`弹层不透明度`、`弹层模糊度`
3. **背景与壁纸**
   - 背景来源：`流体` / `图片` / `视频`
   - 流体模式：色调 `0–360°`、颜色深浅 `0–100%`、流体波动开关
   - 图片模式：缩略图网格 + `+ 自定义图片` 卡片 + 删除按钮 + `壁纸模糊度` + `壁纸磨砂度`
   - 视频模式：缩略图网格（最多 3 个；无封面则用 `<video>` 首帧/优雅占位）+ `+ 自定义视频` 卡片 + 删除按钮 + `视频模糊度` + `视频亮度` + 自动压暗说明提示
   - 通用：`背景亮度`（-100..100%，向右提亮向左压暗，0 为原样）+ `壁纸文字描边` 开关
4. **字体与排版**
   - 正文字体、等宽代码字体下拉（系统内置字体候选，纯离线）
   - 滑块 + 数字框 + `↺`：正文字号（12–24px）、代码字号（11–20px）、正文行高（1.2–2.2）、正文最大阅读宽（640–1200px）+「铺满」开关
5. **阅读与编辑**
   - 默认打开模式（阅读 / 分屏 / 源码）
   - 默认仅显示 Markdown/文本
   - 外部改动自动热重载开关
   - 默认主题图标同步说明
6. **动效与装饰**
   - 液态胶囊过渡动效开关
   - 静态/呼吸环境光晕开关
   - 悬停微高光开关

### 4.4 专属控件规范（`SettingsSlider.tsx`）
- 轨道高度 4px 圆角，已填充段使用 **发光主题渐变**（如 `#6E9BE8 → #98C6FF` 或当前配色方案强调色），末端配 **白色发光圆点拇指**。
- 右侧紧接**紧凑玻璃数字输入框**（`min/max/step` 收敛校验）+ 单位标签 + 独立 **`↺` 单项还原按钮**（仅在偏离默认值时高亮可用）。
- 所有修改即时写入 Zustand + CSS 变量（零卡顿），并防抖 300ms 持久化至 `state.json`。

### 4.5 Aqua 液态玻璃 CSS 规范
- `--aqua-rim`：
  ```css
  box-shadow:
    inset 0 0 0 1px rgba(255, 255, 255, 0.22),
    inset 1px 1px 0 rgba(255, 255, 255, 0.14),
    inset -1px -1px 0 rgba(0, 8, 18, 0.36),
    inset 0 2px 6px -3px rgba(255, 255, 255, 0.42);
  ```
  （浅色/护眼主题对应调柔暗边，增强白边质感。）
- 选中导航项 / 激活标签 / 激活模式芯片：圆角 **`999px`** 胶囊 + 柔和顶底渐变 `linear-gradient(180deg, rgba(255,255,255,0.18), rgba(255,255,255,0.06))` + 镜面高光内影。
- 弹层 / 右键菜单 / QuickOpen / 根目录下拉：独立使用 `--popup-opacity` 与 `--popup-blur`（默认 68% + 20px），避免透明叠字。
- 文字描边（`textHaloEnabled` 开启且当前背景为图片/视频时生效）：`text-shadow: 0 1px 2px rgba(0,0,0,0.45), 0 0 10px rgba(0,0,0,0.24)`（浅色用柔和白晕），代码块与输入框内禁用，避免代码发虚。

---

## 五、改动文件清单与约束

- **新增**：
  - `src/MarkDownReader.Host/Services/WallpaperService.cs`
  - `src/frontend/src/data/appearance.ts`（默认值、双色方案表、字体候选表、工具函数）
  - `src/frontend/src/components/SettingsView.tsx`
  - `src/frontend/src/components/SettingsSlider.tsx`
  - `src/frontend/src/components/BackgroundLayer.tsx`（L0 流体/图片/视频背景层）
  - `src/frontend/src/styles/settings.css`
- **修改**：
  - `src/MarkDownReader.Host/Services/HostLog.cs`（补 `WallpapersDirectory`）
  - `src/MarkDownReader.Host/Services/LocalMediaHandler.cs`（壁纸端点 + HTTP Range `206`）
  - `src/MarkDownReader.Host/Services/BridgeRouter.cs`（壁纸 pick/import/list/delete + system theme）
  - `src/MarkDownReader.Host/MainWindow.xaml.cs`（壁纸文件对话框）
  - `src/frontend/src/types/index.ts`、`src/frontend/src/bridge/host.ts`、`src/frontend/src/state/useAppStore.ts`
  - `src/frontend/src/App.tsx`、`src/frontend/src/components/TopBar.tsx`、`src/frontend/src/styles/theme.css`、`src/frontend/src/styles/app.css`、`src/frontend/src/styles/markdown.css`
- **严禁改动**：
  - `docs/` 下已有 markdown 文档与 `ui-glass-preview.html`（但可覆盖更新或新增 `preview-settings-*.png` 截图）。
  - 不要修改 `%USERPROFILE%\.dsh\` 或 `D:\repos\ProtocolLab\` 下的任何文件。
  - 不要引入新 npm 依赖或任何外部 CDN。
  - 不要回退已验收的任何安全校验与功能。

---

## 六、验收与验证命令

```powershell
pnpm --dir "d:\MarkDownReader\src\frontend" exec tsc --noEmit
pnpm --dir "d:\MarkDownReader\src\frontend" build
pwsh -File "d:\MarkDownReader\scripts\build.ps1" -SkipInstall -Publish
```

验收清单：
- [ ] `tsc --noEmit`、`pnpm build`、`dotnet build -c Release`、`publish` 全部 0 错误 / 0 警告。
- [ ] 无外部 CDN 命中；无新增 npm 依赖；未抄袭 AGPL 插件源码/资源。
- [ ] 默认进入 **Aqua 液态玻璃** 风格（通透低雾度、镜面高光边、胶囊选中态、流体背景）；仍可在设置页切回 `Lab 实验室玻璃`。
- [ ] 顶栏「设置」按钮或 `Ctrl+,` 可打开全页两栏独立设置界面；6 个分类切换顺滑、`实时生效`、底部「已修改 N 项」与「一键还原」工作正常、`Esc` /「返回阅读」恢复原阅读标签与滚动位置。
- [ ] 「背景与壁纸」支持 `流体 / 图片 / 视频` 切换；实测导入一张本地图片壁纸后重启仍保持；删除壁纸后自动安全回退流体。
- [ ] 所有滑块、数字框、单项 `↺` 还原均即时生效并持久化到 `state.json`。
- [ ] 导出 PDF 仍为纯白背景深色文字，无壁纸/视频/光晕/文字描边/设置界面泄漏。
- [ ] 请截取实际运行截图保存至 `d:\MarkDownReader\docs\`：`preview-aqua-night.png`、`preview-aqua-day.png`、`preview-settings-appearance.png`、`preview-settings-background.png`、`preview-settings-glass.png`。
