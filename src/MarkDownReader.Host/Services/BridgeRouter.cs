using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text.Json;
using System.Windows.Threading;

namespace MarkDownReader.Host.Services;

/// <summary>UI-thread operations the router delegates to the WPF window.</summary>
public interface IHostActions
{
    void ApplyTheme(string theme);
    /// <summary>Normalized theme currently applied to the native host ("dark" / "light" / "sepia").</summary>
    string CurrentTheme { get; }
    /// <summary>First UI-ready report from the page; the window logs one end-to-end startup summary.</summary>
    void ReportUiReady(double? frontendInitMs);
    /// <summary>Actual system Acrylic state after startup and the latest glass / theme change.</summary>
    bool AcrylicEnabled { get; }
    /// <summary>Apply the glass setting immediately and return the resulting glass + Acrylic state.</summary>
    GlassToggleResult SetGlassEnabled(bool enabled);
    bool IsMaximized { get; }
    void StartWindowDrag();
    void MinimizeWindow();
    bool ToggleMaximizeWindow();
    void CloseWindow();
    string? PickFolder();
    string? PickWallpaperImage();
    string? PickWallpaperVideo();
    Task<object> ExportPdfAsync(string? defaultName, string? defaultDir);
    Task<object> SaveExportFileAsync(string? defaultName, string? defaultDir, string? filter, string? defaultExt, string? content, string? base64Content);
    void ConfirmClose();
}

/// <summary>Result of app.setGlassEnabled: the persisted switch plus the real Acrylic state.</summary>
public sealed record GlassToggleResult(bool Enabled, bool AcrylicEnabled);

/// <summary>First-screen data warmed in the background before app.getInit replies.</summary>
public sealed record InitPrewarmResult(
    IReadOnlyList<ReadFileResult> PreloadedFiles,
    IReadOnlyList<WallpaperItem>? Wallpapers);

/// <summary>
/// JSON-RPC style router for WebView2 WebMessageReceived. Requests are dispatched on the thread
/// pool; UI actions are marshalled back to the WPF Dispatcher. Responses and push events are
/// posted as JSON on the UI thread via <see cref="CoreWebView2.PostWebMessageAsJson"/> (through
/// the supplied post callback).
/// </summary>
public sealed class BridgeRouter : IDisposable
{
    private readonly StateStore _state;
    private readonly WorkspacePolicy _policy;
    private readonly FileService _files;
    private readonly WatcherService _watcher;
    private readonly WallpaperService _wallpapers;
    private readonly IHostActions _actions;
    private readonly Dispatcher _dispatcher;
    private readonly Action<string> _postJson;
    private readonly IReadOnlyList<InitialPathInfo> _initialPaths;
    private readonly Task<InitPrewarmResult> _initPrewarmTask;
    private readonly CancellationTokenSource _lifetime = new();
    private int _disposed;

    public BridgeRouter(
        StateStore state,
        WorkspacePolicy policy,
        FileService files,
        WatcherService watcher,
        WallpaperService wallpapers,
        IHostActions actions,
        Dispatcher dispatcher,
        Action<string> postJson,
        IReadOnlyList<InitialPathInfo> initialPaths,
        Task<InitPrewarmResult> initPrewarmTask)
    {
        _state = state ?? throw new ArgumentNullException(nameof(state));
        _policy = policy ?? throw new ArgumentNullException(nameof(policy));
        _files = files ?? throw new ArgumentNullException(nameof(files));
        _watcher = watcher ?? throw new ArgumentNullException(nameof(watcher));
        _wallpapers = wallpapers ?? throw new ArgumentNullException(nameof(wallpapers));
        _actions = actions ?? throw new ArgumentNullException(nameof(actions));
        _dispatcher = dispatcher ?? throw new ArgumentNullException(nameof(dispatcher));
        _postJson = postJson ?? throw new ArgumentNullException(nameof(postJson));
        _initialPaths = initialPaths ?? Array.Empty<InitialPathInfo>();
        _initPrewarmTask = initPrewarmTask ?? throw new ArgumentNullException(nameof(initPrewarmTask));

        // fs:changed push events originate from FileSystemWatcher threads; EmitEvent marshals them.
        _watcher.SetEmitter(payload => EmitEvent("fs:changed", payload));
    }

    // ================================================================== incoming requests

    /// <summary>Entry point for CoreWebView2.WebMessageReceived. Never throws.</summary>
    public void HandleWebMessage(string? json)
    {
        if (string.IsNullOrWhiteSpace(json) || Volatile.Read(ref _disposed) != 0) return;

        JsonElement? id = null;
        string method;
        JsonElement paramsElement = default;

        try
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                _ = PostFailureAsync(null, "请求格式无效：应为 JSON 对象。", "BAD_REQUEST");
                return;
            }
            if (root.TryGetProperty("id", out var idElement)) id = idElement.Clone();
            if (root.TryGetProperty("params", out var paramsProperty)) paramsElement = paramsProperty.Clone();

            if (!root.TryGetProperty("method", out var methodElement) || methodElement.ValueKind != JsonValueKind.String)
            {
                _ = PostFailureAsync(id, "请求缺少 method 字段。", "BAD_REQUEST");
                return;
            }
            method = methodElement.GetString() ?? string.Empty;
            if (method.Length == 0)
            {
                _ = PostFailureAsync(id, "请求缺少 method 字段。", "BAD_REQUEST");
                return;
            }
        }
        catch (JsonException)
        {
            _ = PostFailureAsync(null, "请求不是有效的 JSON。", "BAD_REQUEST");
            return;
        }
        catch (Exception ex)
        {
            HostLog.Error("Failed to parse WebMessage.", ex);
            _ = PostFailureAsync(null, "无法解析宿主请求。", "BAD_REQUEST");
            return;
        }

        _ = ProcessRequestAsync(id, method, paramsElement);
    }

    private async Task ProcessRequestAsync(JsonElement? id, string method, JsonElement paramsElement)
    {
        var token = _lifetime.Token;
        string responseJson;
        try
        {
            var result = await Task.Run<object?>(() => DispatchAsync(method, new JsonParams(paramsElement), token), token)
                .ConfigureAwait(false);
            responseJson = BridgeJson.Success(id, result);
        }
        catch (OperationCanceledException)
        {
            responseJson = BridgeJson.Failure(id, "操作已取消。", "CANCELLED");
        }
        catch (BridgeException ex)
        {
            responseJson = BridgeJson.Failure(id, ex.Message, ex.Code);
        }
        catch (UnauthorizedAccessException ex)
        {
            HostLog.Warn($"{method} failed: {ex.Message}");
            responseJson = BridgeJson.Failure(id, "没有权限执行该操作：" + ex.Message, "ACCESS_DENIED");
        }
        catch (FileNotFoundException ex)
        {
            responseJson = BridgeJson.Failure(id, "文件不存在：" + ex.Message, "NOT_FOUND");
        }
        catch (DirectoryNotFoundException ex)
        {
            responseJson = BridgeJson.Failure(id, "目录不存在：" + ex.Message, "NOT_FOUND");
        }
        catch (IOException ex)
        {
            HostLog.Warn($"{method} I/O failure: {ex.Message}");
            responseJson = BridgeJson.Failure(id, "文件操作失败：" + ex.Message, "IO_ERROR");
        }
        catch (Exception ex)
        {
            HostLog.Error($"Request '{method}' failed.", ex);
            responseJson = BridgeJson.Failure(id, "宿主处理请求时发生错误：" + ex.Message, "INTERNAL_ERROR");
        }

        await PostJsonOnUiAsync(responseJson).ConfigureAwait(false);

        if (method.Equals("app.confirmClose", StringComparison.Ordinal))
        {
            // Give the response a moment to reach the page, then close the window on the UI thread.
            try { await Task.Delay(80, CancellationToken.None).ConfigureAwait(false); } catch { /* ignore */ }
            try
            {
                await _dispatcher.InvokeAsync(() => _actions.ConfirmClose()).Task.ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                HostLog.Warn("ConfirmClose dispatch failed: " + ex.Message);
            }
        }
    }

    private async Task PostFailureAsync(JsonElement? id, string error, string code)
    {
        await PostJsonOnUiAsync(BridgeJson.Failure(id, error, code)).ConfigureAwait(false);
    }

    // ================================================================== dispatch

    private async Task<object?> DispatchAsync(string method, JsonParams p, CancellationToken ct)
    {
        switch (method)
        {
            // ---------------------------------------------------------- app
            case "app.getInit":
            {
                InitPrewarmResult prewarm;
                try
                {
                    prewarm = await _initPrewarmTask.ConfigureAwait(false);
                }
                catch (Exception ex)
                {
                    HostLog.Warn("First-screen prewarm failed; returning an empty preload. " + ex.Message);
                    prewarm = new InitPrewarmResult(Array.Empty<ReadFileResult>(), null);
                }
                return new
                {
                    InitialPaths = _initialPaths,
                    State = _state.GetSnapshot(),
                    AcrylicEnabled = _actions.AcrylicEnabled,
                    SystemTheme = ReadSystemTheme(),
                    PreloadedFiles = prewarm.PreloadedFiles,
                    Wallpapers = prewarm.Wallpapers,
                    HostTheme = _actions.CurrentTheme,
                };
            }

            case "app.getSystemTheme":
            {
                // HKCU\...\Themes\Personalize\AppsUseLightTheme: 0 = dark, non-zero = light.
                // Any failure defaults to dark so the page never gets an unusable value.
                return ReadSystemTheme();
            }

            case "app.reportStartupMetrics":
            {
                var initMs = ReadOptionalNumber(p, "initMs");
                // tabCount / preloadedHit are optional forward-compatible diagnostics; accept and
                // ignore unknown light fields so older/newer page builds remain compatible.
                _ = p.GetElement("tabCount");
                _ = p.GetElement("preloadedHit");
                await _dispatcher.InvokeAsync(() => _actions.ReportUiReady(initMs)).Task.ConfigureAwait(false);
                return true;
            }

            case "state.save":
            {
                var stateElement = p.GetElement("state")
                    ?? throw new BridgeException("INVALID_PARAMS", "缺少参数 state。");
                _state.SaveFromFrontend(stateElement, out var roots);
                if (roots != null)
                {
                    // Keep the allowed-root list in sync with the persisted workspace roots.
                    _policy.SetRoots(roots);
                }
                return true;
            }

            case "app.setTheme":
            {
                var theme = (p.RequireString("theme") ?? string.Empty).Trim().ToLowerInvariant();
                if (theme != "light" && theme != "dark" && theme != "sepia")
                {
                    throw new BridgeException("INVALID_PARAMS", $"不支持的主题: {theme}（可选 light / dark / sepia）。");
                }
                await _dispatcher.InvokeAsync(() => _actions.ApplyTheme(theme)).Task.ConfigureAwait(false);
                _state.SaveTheme(theme); // best effort; the frontend also persists theme via state.save
                return true;
            }

            case "app.setGlassEnabled":
            {
                if (!p.Has("enabled"))
                {
                    throw new BridgeException("INVALID_PARAMS", "缺少参数 enabled。");
                }
                var enabled = p.GetBool("enabled");
                var result = await _dispatcher.InvokeAsync(() => _actions.SetGlassEnabled(enabled)).Task.ConfigureAwait(false);
                _state.SaveGlassEnabled(result.Enabled); // best effort; frontend state.save also keeps glassEnabled
                return new { Enabled = result.Enabled, AcrylicEnabled = result.AcrylicEnabled };
            }

            case "app.confirmClose":
            {
                return true;
            }

            case "window.getState":
            {
                var maximized = await _dispatcher.InvokeAsync(() => _actions.IsMaximized).Task.ConfigureAwait(false);
                return new { IsMaximized = maximized };
            }

            case "window.startDrag":
            {
                // BeginInvoke so SendMessage(WM_NCLBUTTONDOWN, HTCAPTION) enters the OS drag loop
                // without blocking this JSON-RPC response.
                _ = _dispatcher.BeginInvoke(() => _actions.StartWindowDrag());
                return true;
            }

            case "window.minimize":
            {
                await _dispatcher.InvokeAsync(() => _actions.MinimizeWindow()).Task.ConfigureAwait(false);
                return true;
            }

            case "window.toggleMaximize":
            {
                var maximized = await _dispatcher.InvokeAsync(() => _actions.ToggleMaximizeWindow()).Task.ConfigureAwait(false);
                return new { IsMaximized = maximized };
            }

            case "window.close":
            {
                _ = _dispatcher.BeginInvoke(() => _actions.CloseWindow());
                return true;
            }

            case "app.classifyPaths":
            {
                var paths = p.GetStringList("paths", required: true)!;
                return FileService.ClassifyPaths(paths);
            }

            // ---------------------------------------------------------- workspace / dialog
            case "workspace.setRoots":
            {
                var roots = p.GetStringList("roots", required: true)!;
                _policy.SetRoots(roots);
                return true;
            }

            case "dialog.pickFolder":
            {
                var picked = await _dispatcher.InvokeAsync(() => _actions.PickFolder()).Task.ConfigureAwait(false);
                if (string.IsNullOrWhiteSpace(picked)) return null;
                _policy.AddRoot(picked);
                return picked;
            }

            // ---------------------------------------------------------- wallpapers
            case "wallpaper.list":
            {
                return _wallpapers.List();
            }

            case "wallpaper.pickAndImportImage":
            {
                // Only a path chosen in the native WPF dialog ever reaches ImportImageAsync.
                var picked = await _dispatcher.InvokeAsync(() => _actions.PickWallpaperImage()).Task.ConfigureAwait(false);
                if (string.IsNullOrWhiteSpace(picked)) return null;
                return await _wallpapers.ImportImageAsync(picked, ct).ConfigureAwait(false);
            }

            case "wallpaper.pickAndImportVideo":
            {
                // Only a path chosen in the native WPF dialog ever reaches ImportVideoAsync.
                var picked = await _dispatcher.InvokeAsync(() => _actions.PickWallpaperVideo()).Task.ConfigureAwait(false);
                if (string.IsNullOrWhiteSpace(picked)) return null;
                return await _wallpapers.ImportVideoAsync(picked, ct).ConfigureAwait(false);
            }

            case "wallpaper.delete":
            {
                // Delete only looks the id up in the manifest; it is never used as a path.
                var id = p.RequireString("id");
                return _wallpapers.Delete(id);
            }

            // ---------------------------------------------------------- fs
            case "fs.listTree":
            {
                var rootPath = p.RequireString("rootPath");
                var onlyMarkdown = p.GetBool("onlyMarkdown", false);
                return await _files.ListTreeAsync(rootPath, onlyMarkdown, ct).ConfigureAwait(false);
            }

            case "fs.readFile":
            {
                var path = p.RequireString("path");
                return await _files.ReadFileAsync(path, ct).ConfigureAwait(false);
            }

            case "fs.statFile":
            {
                var path = p.RequireString("path");
                return await _files.StatFileAsync(path, ct).ConfigureAwait(false);
            }

            case "fs.writeFile":
            {
                var path = p.RequireString("path");
                var content = p.RequireString("content");
                var encoding = p.GetString("encoding");
                var eol = p.GetString("eol");
                var baseSha256 = p.GetString("baseSha256");
                return await _files.WriteFileAsync(path, content, encoding, eol, baseSha256, ct).ConfigureAwait(false);
            }

            case "fs.createFile":
            {
                var dirPath = p.RequireString("dirPath");
                var name = p.RequireString("name");
                return await _files.CreateFileAsync(dirPath, name, ct).ConfigureAwait(false);
            }

            case "fs.createFolder":
            {
                var dirPath = p.RequireString("dirPath");
                var name = p.RequireString("name");
                return await _files.CreateFolderAsync(dirPath, name, ct).ConfigureAwait(false);
            }

            case "fs.rename":
            {
                var path = p.RequireString("path");
                var newName = p.RequireString("newName");
                return await _files.RenameAsync(path, newName, ct).ConfigureAwait(false);
            }

            case "fs.delete":
            {
                var path = p.RequireString("path");
                return await _files.DeleteAsync(path, ct).ConfigureAwait(false);
            }

            case "fs.revealInExplorer":
            {
                var path = p.RequireString("path");
                return await _files.RevealInExplorerAsync(path, ct).ConfigureAwait(false);
            }

            case "fs.searchContent":
            {
                var query = p.RequireString("query");
                var caseSensitive = p.GetBool("caseSensitive", false);
                var rootPaths = p.GetStringList("rootPaths", required: false);
                if (rootPaths != null && rootPaths.Count > 0)
                {
                    return await _files.SearchContentMultiAsync(rootPaths, query, caseSensitive, ct).ConfigureAwait(false);
                }
                var rootPath = p.RequireString("rootPath");
                return await _files.SearchContentAsync(rootPath, query, caseSensitive, ct).ConfigureAwait(false);
            }

            // ---------------------------------------------------------- watcher
            case "watcher.watchRoot":
            {
                var rootPath = p.RequireString("rootPath");
                // Authorize first: a new root may only be watched once it is part of the workspace
                // (seeded state roots, CLI paths, a picked folder, a dropped folder, or setRoots).
                var rootFull = _policy.EnsureAllowed(rootPath);
                var result = _watcher.WatchRoot(rootFull, ct);
                _policy.AddRoot(rootFull);
                return result;
            }

            case "watcher.stop":
            {
                _watcher.StopWatching();
                return true;
            }

            // ---------------------------------------------------------- shell / export
            case "shell.openExternal":
            {
                var url = p.RequireString("url");
                OpenExternal(url);
                return true;
            }

            case "export.pdf":
            {
                var defaultName = p.GetString("defaultName");
                var defaultDir = p.GetString("defaultDir");
                Task<object> operation = await _dispatcher.InvokeAsync(() => _actions.ExportPdfAsync(defaultName, defaultDir)).Task.ConfigureAwait(false);
                return await operation.ConfigureAwait(false);
            }

            case "export.saveFile":
            {
                var defaultName = p.GetString("defaultName");
                var defaultDir = p.GetString("defaultDir");
                var filter = p.GetString("filter");
                var defaultExt = p.GetString("defaultExt");
                var content = p.GetString("content");
                var base64Content = p.GetString("base64Content");
                if (content is null && base64Content is null)
                {
                    throw new BridgeException("INVALID_PARAMS", "导出内容不能为空。");
                }
                Task<object> operation = await _dispatcher.InvokeAsync(() =>
                    _actions.SaveExportFileAsync(defaultName, defaultDir, filter, defaultExt, content, base64Content)).Task.ConfigureAwait(false);
                return await operation.ConfigureAwait(false);
            }

            default:
                throw new BridgeException("UNKNOWN_METHOD", $"未知的宿主方法: {method}");
        }
    }

    private static void OpenExternal(string url)
    {
        var trimmed = (url ?? string.Empty).Trim();
        if (trimmed.Length == 0)
        {
            throw new BridgeException("INVALID_PARAMS", "url 不能为空。");
        }
        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri))
        {
            throw new BridgeException("UNSUPPORTED_URL", "链接格式无效，无法打开。");
        }

        var scheme = uri.Scheme.ToLowerInvariant();
        if (scheme != "http" && scheme != "https" && scheme != "mailto")
        {
            throw new BridgeException("UNSUPPORTED_URL", "只允许打开 http://、https:// 或 mailto: 链接。");
        }
        if ((scheme == "http" || scheme == "https") && string.IsNullOrEmpty(uri.Host))
        {
            throw new BridgeException("UNSUPPORTED_URL", "链接缺少主机名，无法打开。");
        }

        try
        {
            var startInfo = new ProcessStartInfo
            {
                FileName = uri.AbsoluteUri,
                UseShellExecute = true,
            };
            Process.Start(startInfo);
        }
        catch (Exception ex) when (ex is Win32Exception or InvalidOperationException or IOException)
        {
            throw new BridgeException("IO_ERROR", "无法使用系统默认程序打开链接：" + ex.Message, ex);
        }
    }

    /// <summary>Read an optional finite JSON number without failing telemetry on bad input.</summary>
    private static double? ReadOptionalNumber(JsonParams p, string name)
    {
        var element = p.GetElement(name);
        if (element == null || element.Value.ValueKind != JsonValueKind.Number) return null;
        return element.Value.TryGetDouble(out var number) && double.IsFinite(number) ? number : null;
    }

    /// <summary>Current Windows app theme from HKCU\...\Themes\Personalize\AppsUseLightTheme; default "dark".</summary>
    private static string ReadSystemTheme()
    {
        try
        {
            using var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(
                @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", writable: false);
            if (key?.GetValue("AppsUseLightTheme") is int value)
            {
                return value != 0 ? "light" : "dark";
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn("Failed to read system theme; defaulting to dark: " + ex.Message);
        }
        return "dark";
    }

    // ================================================================== outgoing events / responses

    /// <summary>Push an event to the page. Safe to call from any thread; delivered on the UI dispatcher.</summary>
    public void EmitEvent(string eventName, object? payload)
    {
        if (Volatile.Read(ref _disposed) != 0) return;
        string json;
        try
        {
            json = BridgeJson.Event(eventName, payload);
        }
        catch (Exception ex)
        {
            HostLog.Error($"Failed to serialize event '{eventName}'.", ex);
            return;
        }
        _ = SendOnUiAsync(json);
    }

    private async Task PostJsonOnUiAsync(string json)
    {
        if (Volatile.Read(ref _disposed) != 0) return;
        await SendOnUiAsync(json).ConfigureAwait(false);
    }

    private async Task SendOnUiAsync(string json)
    {
        try
        {
            await _dispatcher.InvokeAsync(() =>
            {
                if (Volatile.Read(ref _disposed) != 0) return;
                try
                {
                    _postJson(json);
                }
                catch (Exception ex)
                {
                    HostLog.Warn("PostWebMessageAsJson failed: " + ex.Message);
                }
            }).Task.ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            // Dispatcher shutting down / window closed: nothing to deliver to.
            HostLog.Warn("Dispatching message to UI failed: " + ex.Message);
        }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
        try { _watcher.SetEmitter(null); } catch { /* ignore */ }
        try { _lifetime.Cancel(); } catch { /* ignore */ }
    }
}
