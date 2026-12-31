using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using MarkDownReader.Host.Shell;
using MarkDownReader.Host.Services;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace MarkDownReader.Host;

public partial class MainWindow : Window, IHostActions
{
    private const string AppHostName = "appassets.example";
    private const string AppStartUrl = "https://appassets.example/index.html";
    private const string EmbeddedAppFilter = "https://appassets.example/*";

    // DWM window attributes (see dwmapi.h).
    private const int DwmwaUseImmersiveDarkMode = 20;
    private const int DwmwaUseImmersiveDarkModeFallback = 19;
    private const int DwmwaWindowCornerPreference = 33;
    private const int DwmwcpRound = 2;
    private const int DwmwaBorderColor = 34;
    private const int DwmwaCaptionColor = 35;
    private const int DwmwaTextColor = 36;

    private readonly CliOptions _cli;
    private readonly StateStore _state;
    private readonly WorkspacePolicy _policy;
    private readonly FileService _files;
    private readonly WatcherService _watcher;
    private readonly WallpaperService _wallpapers;
    private readonly IReadOnlyList<InitialPathInfo> _initialPaths;
    private readonly Task<CoreWebView2Environment> _wv2EnvironmentTask;
    private readonly Task<InitPrewarmResult> _initPrewarmTask;
    private readonly Stopwatch _startupWatch;

    private BridgeRouter? _router;
    private LocalMediaHandler? _media;
    private EmbeddedAppHandler? _embedded;

    private bool _initialized;
    private bool _closing;
    private bool _webReady;
    private bool _allowClose;
    private bool _closeRequestedPending;
    private DateTime _lastCloseRequestAtUtc = DateTime.MinValue;
    private bool _sourceInitialized;
    private string _currentTheme = "dark";
    private string? _appliedVisualTheme;
    private bool? _appliedVisualAcrylic;
    private string? _appliedIconTheme;
    private readonly Dictionary<string, BitmapFrame> _taskbarIconCache = new(StringComparer.Ordinal);
    private bool _glassEnabled = true;
    private volatile bool _acrylicActive;
    private bool _acrylicUnavailableLogged;
    private string _localSource = "embedded";
    private string _navigationMode = "standalone";
    private bool _devServerReachable;
    private bool _devRuntimeFallbackAttempted;
    private long _lastDropTick;
    private long? _windowShownMs;
    private long? _wv2ReadyMs;
    private long? _navDoneMs;
    private bool _startupMetricsLogged;
    private bool _startupReadyLogged;

    public MainWindow(
        CliOptions cli,
        StateStore state,
        WorkspacePolicy policy,
        FileService files,
        WatcherService watcher,
        WallpaperService wallpapers,
        IReadOnlyList<InitialPathInfo> initialPaths,
        Task<CoreWebView2Environment> wv2EnvironmentTask,
        Task<InitPrewarmResult> initPrewarmTask,
        Stopwatch startupWatch)
    {
        _cli = cli ?? throw new ArgumentNullException(nameof(cli));
        _state = state ?? throw new ArgumentNullException(nameof(state));
        _policy = policy ?? throw new ArgumentNullException(nameof(policy));
        _files = files ?? throw new ArgumentNullException(nameof(files));
        _watcher = watcher ?? throw new ArgumentNullException(nameof(watcher));
        _wallpapers = wallpapers ?? throw new ArgumentNullException(nameof(wallpapers));
        _initialPaths = initialPaths ?? Array.Empty<InitialPathInfo>();
        _wv2EnvironmentTask = wv2EnvironmentTask ?? throw new ArgumentNullException(nameof(wv2EnvironmentTask));
        _initPrewarmTask = initPrewarmTask ?? throw new ArgumentNullException(nameof(initPrewarmTask));
        _startupWatch = startupWatch ?? throw new ArgumentNullException(nameof(startupWatch));

        InitializeComponent();

        _currentTheme = NormalizeTheme(_state.GetStoredTheme());
        _glassEnabled = _state.GetGlassEnabled();
        MaximizeWorkAreaHook.Attach(this);
        RestoreWindowBounds();
        UpdateWindowChromeState();
        ApplyThemeVisuals(_currentTheme);
    }

    // ================================================================== window lifecycle

    /// <summary>Records the moment the host window became visible for the startup metrics summary.</summary>
    public void MarkWindowShown()
    {
        _windowShownMs = _startupWatch.ElapsedMilliseconds;
    }

    private void OnSourceInitialized(object? sender, EventArgs e)
    {
        _sourceInitialized = true;
        ApplyNativeTitleBarTheme(_currentTheme);
        RefreshAcrylicBackdrop();
        ApplyThemeVisuals(_currentTheme);
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        if (_initialized) return;
        _initialized = true;
        // Acrylic is normally enabled at SourceInitialized; retry once the window is fully shown.
        RefreshAcrylicBackdrop();
        ApplyThemeVisuals(_currentTheme);
        try
        {
            await InitializeWebViewAsync();
        }
        catch (Exception ex)
        {
            HostLog.Error("WebView2 initialization failed.", ex);
            ShowInitFailure(ex);
        }
    }

    private async Task InitializeWebViewAsync()
    {
        if (_closing) return;

        // The environment task was started in App.StartHost() before MainWindow was constructed,
        // so it has been warming up in parallel with XAML, WPF layout, DWM and Acrylic setup.
        var environment = await _wv2EnvironmentTask.ConfigureAwait(true);
        if (_closing) return;

        await WebView.EnsureCoreWebView2Async(environment).ConfigureAwait(true);
        if (_closing) return;
        _wv2ReadyMs = _startupWatch.ElapsedMilliseconds;

        var core = WebView.CoreWebView2;
        if (core == null)
        {
            throw new InvalidOperationException("WebView2 初始化失败：CoreWebView2 为空。");
        }

        // Two local sources, in order: the fast virtual-host mapping to <exe dir>\wwwroot when
        // index.html exists on disk, otherwise the frontend embedded in this assembly. The mapping
        // is installed in dev too so the local fallback can load without another code path.
        var wwwroot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
        var diskIndex = Path.Combine(wwwroot, "index.html");
        var source = SafeFileExists(diskIndex) ? "disk" : "embedded";
        if (source == "disk")
        {
            try
            {
                core.SetVirtualHostNameToFolderMapping(AppHostName, wwwroot, CoreWebView2HostResourceAccessKind.Allow);
            }
            catch (Exception ex)
            {
                HostLog.Warn("Disk wwwroot virtual-host mapping failed; using embedded app resources: " + ex.Message);
                source = "embedded";
            }
        }

        if (source == "embedded")
        {
            // No disk wwwroot => serve every https://appassets.example/* request (HTML, JS/CSS chunks,
            // KaTeX fonts, images) from the embedded manifest via WebResourceRequested.
            _embedded = new EmbeddedAppHandler(environment);
            core.AddWebResourceRequestedFilter(EmbeddedAppFilter, CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += OnWebResourceRequested;
            if (!_embedded.HasIndex)
            {
                HostLog.Error("Embedded app resources contain no index.html; UI resources are missing from this build.");
            }
        }
        _localSource = source;

        ConfigureSettings(core);

        _router = new BridgeRouter(
            _state, _policy, _files, _watcher, _wallpapers, this, Dispatcher, PostJsonToWebView,
            _initialPaths, _initPrewarmTask);
        _media = new LocalMediaHandler(core, _policy, _wallpapers);
        _media.Attach();

        core.WebMessageReceived += OnWebMessageReceived;
        core.NavigationStarting += OnNavigationStarting;
        core.NavigationCompleted += OnNavigationCompleted;
        core.NewWindowRequested += OnNewWindowRequested;
        core.DocumentTitleChanged += OnDocumentTitleChanged;
        core.ProcessFailed += OnProcessFailed;
        core.WindowCloseRequested += OnWindowCloseRequested;

        // Reflect persisted theme / glass settings before the first paint to avoid a wrong-color flash.
        _currentTheme = NormalizeTheme(_state.GetStoredTheme());
        _glassEnabled = _state.GetGlassEnabled();
        RefreshAcrylicBackdrop();
        ApplyThemeVisuals(_currentTheme);
        if (_sourceInitialized) ApplyNativeTitleBarTheme(_currentTheme);

        await NavigateToStartPageAsync().ConfigureAwait(true);
    }

    private void ConfigureSettings(CoreWebView2 core)
    {
        var settings = core.Settings;
        settings.AreBrowserAcceleratorKeysEnabled = false;
        settings.AreDefaultContextMenusEnabled = false;
        settings.IsStatusBarEnabled = false;
        settings.AreDevToolsEnabled = _cli.Dev;
        settings.IsZoomControlEnabled = false;
        settings.IsPinchZoomEnabled = false;
        settings.IsSwipeNavigationEnabled = false;
        settings.IsGeneralAutofillEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;
        settings.AreHostObjectsAllowed = false;
        settings.IsWebMessageEnabled = true;
        settings.IsBuiltInErrorPageEnabled = true;
    }

    private void OnWindowClosing(object? sender, CancelEventArgs e)
    {
        if (_allowClose || !_webReady || _router == null)
        {
            // The page is not ready to answer (startup / init failure): allow closing.
            _allowClose = true;
            _closing = true;
            SaveWindowBounds();
            return;
        }

        // The page is live: never close without an explicit app.confirmClose. This is the
        // unsaved-changes gate.
        e.Cancel = true;
        var now = DateTime.UtcNow;
        // Re-notify on repeated close attempts, but throttled so the frontend does not get a
        // burst of duplicate confirm dialogs.
        if (!_closeRequestedPending || (now - _lastCloseRequestAtUtc) > TimeSpan.FromSeconds(1.0))
        {
            _closeRequestedPending = true;
            _lastCloseRequestAtUtc = now;
            _router.EmitEvent("app:closeRequested", new { });
        }
    }

    private void OnWindowClosed(object? sender, EventArgs e)
    {
        _closing = true;
        _allowClose = true;
        try { _watcher.Dispose(); } catch (Exception ex) { HostLog.Warn("Watcher dispose failed: " + ex.Message); }
        try { _router?.Dispose(); } catch (Exception ex) { HostLog.Warn("Router dispose failed: " + ex.Message); }
        try { _media?.Dispose(); } catch (Exception ex) { HostLog.Warn("Media handler dispose failed: " + ex.Message); }
        HostLog.Info("Main window closed.");
    }

    // ================================================================== window bounds

    private void RestoreWindowBounds()
    {
        var saved = _state.GetWindowBounds();
        if (saved == null) return;

        try
        {
            var vLeft = SystemParameters.VirtualScreenLeft;
            var vTop = SystemParameters.VirtualScreenTop;
            var vWidth = SystemParameters.VirtualScreenWidth;
            var vHeight = SystemParameters.VirtualScreenHeight;
            if (!(vWidth > 0) || !(vHeight > 0)) return;

            var minWidth = Math.Min(MinWidth, vWidth);
            var minHeight = Math.Min(MinHeight, vHeight);
            var width = Math.Clamp(saved.Width, minWidth, Math.Max(minWidth, vWidth));
            var height = Math.Clamp(saved.Height, minHeight, Math.Max(minHeight, vHeight));
            var left = Math.Clamp(saved.Left, vLeft, vLeft + Math.Max(0, vWidth - width));
            var top = Math.Clamp(saved.Top, vTop, vTop + Math.Max(0, vHeight - height));

            WindowStartupLocation = WindowStartupLocation.Manual;
            Left = left;
            Top = top;
            Width = width;
            Height = height;
            if (saved.IsMaximized) WindowState = WindowState.Maximized;
        }
        catch (Exception ex)
        {
            HostLog.Warn("Failed to restore window bounds; using defaults.", ex);
            try { WindowStartupLocation = WindowStartupLocation.CenterScreen; } catch { /* ignore */ }
        }
    }

    private void SaveWindowBounds()
    {
        try
        {
            WindowBoundsState bounds;
            if (WindowState == WindowState.Maximized)
            {
                var restore = RestoreBounds;
                if (restore.IsEmpty || double.IsInfinity(restore.Width) || restore.Width < 1 || restore.Height < 1)
                {
                    restore = new Rect(Left, Top, ActualWidth > 0 ? ActualWidth : Width, ActualHeight > 0 ? ActualHeight : Height);
                }
                bounds = new WindowBoundsState
                {
                    Left = restore.Left,
                    Top = restore.Top,
                    Width = restore.Width,
                    Height = restore.Height,
                    IsMaximized = true,
                };
            }
            else if (WindowState == WindowState.Minimized)
            {
                var restore = RestoreBounds;
                if (restore.IsEmpty || double.IsInfinity(restore.Width) || restore.Width < 1 || restore.Height < 1) return;
                bounds = new WindowBoundsState
                {
                    Left = restore.Left,
                    Top = restore.Top,
                    Width = restore.Width,
                    Height = restore.Height,
                    IsMaximized = false,
                };
            }
            else
            {
                var width = ActualWidth > 0 && !double.IsNaN(ActualWidth) ? ActualWidth : Width;
                var height = ActualHeight > 0 && !double.IsNaN(ActualHeight) ? ActualHeight : Height;
                if (!double.IsFinite(width) || !double.IsFinite(height) || width < 1 || height < 1) return;
                bounds = new WindowBoundsState
                {
                    Left = Left,
                    Top = Top,
                    Width = width,
                    Height = height,
                    IsMaximized = false,
                };
            }

            _state.SaveWindowBounds(bounds);
        }
        catch (Exception ex)
        {
            HostLog.Warn("Failed to save window bounds.", ex);
        }
    }

    // ================================================================== WebView2 navigation + events

    private async Task NavigateToStartPageAsync()
    {
        var core = WebView.CoreWebView2;
        if (core == null || _closing) return;

        _devRuntimeFallbackAttempted = false;
        _devServerReachable = false;

        if (_cli.Dev)
        {
            // Explicit --dev only: probe the dev server briefly (max two TCP attempts and 1.5 s
            // total). A reachable server keeps the Vite/HMR workflow; otherwise silently load the
            // local app with no error page, no retry loop and no navigation retry flood.
            var reachable = await ProbeDevServerAsync(_cli.DevUrl).ConfigureAwait(true);
            if (_closing) return;

            if (reachable)
            {
                _devServerReachable = true;
                _navigationMode = "dev";
                HostLog.Info($"WebView2 ready (mode=dev, devUrl={_cli.DevUrl.AbsoluteUri}, localSource={_localSource}).");
                try
                {
                    core.Navigate(_cli.DevUrl.AbsoluteUri);
                    return;
                }
                catch (Exception ex)
                {
                    HostLog.Warn("Navigate to dev URL failed; falling back to the local app: " + ex.Message);
                    _devServerReachable = false;
                    _navigationMode = "dev-fallback";
                }
            }
            else
            {
                _navigationMode = "dev-fallback";
                HostLog.Info($"WebView2 ready (mode=dev-fallback, source={_localSource}; dev server unreachable).");
            }
        }
        else
        {
            _navigationMode = "standalone";
            // Never touch, wait for, or log the dev URL / port in standalone mode.
            HostLog.Info($"WebView2 ready (mode=standalone, source={_localSource}).");
        }

        try { core.Navigate(AppStartUrl); }
        catch (Exception ex) { HostLog.Error("Navigate to appassets.example failed.", ex); }
    }

    /// <summary>
    /// Bounded probe for an explicitly requested --dev server: at most two TcpClient connection
    /// attempts and at most 1.5 s wall time in total. Any failure simply reports false.
    /// </summary>
    private static async Task<bool> ProbeDevServerAsync(Uri devUrl)
    {
        var host = devUrl.Host;
        var port = devUrl.Port;
        if (string.IsNullOrEmpty(host) || port <= 0) return false;

        var watch = Stopwatch.StartNew();
        for (var attempt = 0; attempt < 2; attempt++)
        {
            var remaining = 1500 - (int)watch.ElapsedMilliseconds;
            if (remaining <= 0) break;
            var timeoutMs = Math.Min(500, remaining);
            try
            {
                using var client = new TcpClient();
                using var cts = new CancellationTokenSource(timeoutMs);
                await client.ConnectAsync(host, port, cts.Token).AsTask()
                    .WaitAsync(TimeSpan.FromMilliseconds(timeoutMs)).ConfigureAwait(true);
                if (client.Connected) return true;
            }
            catch (Exception ex) when (ex is OperationCanceledException or TimeoutException or SocketException
                or ArgumentException or InvalidOperationException or ObjectDisposedException)
            {
                // Unreachable or timed out; retry once if the total budget still allows it.
            }

            remaining = 1500 - (int)watch.ElapsedMilliseconds;
            if (remaining <= 0) break;
            if (attempt == 0)
            {
                try { await Task.Delay(Math.Min(120, remaining)).ConfigureAwait(true); } catch { /* ignore */ }
            }
        }
        return false;
    }

    private void OnWebResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        // Embedded fallback only. Every managed failure is swallowed here: an exception must never
        // escape into CoreWebView2 from WebResourceRequested.
        try
        {
            var handler = _embedded;
            if (handler == null) return;
            if (!Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var uri)) return;
            if (!uri.Scheme.Equals(Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) ||
                !uri.Host.Equals(AppHostName, StringComparison.OrdinalIgnoreCase))
            {
                return;
            }

            var response = handler.CreateResponse(uri);
            if (response != null) e.Response = response;
        }
        catch (Exception ex)
        {
            HostLog.Warn("Embedded WebResourceRequested handler failed: " + ex.Message);
        }
    }

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        try
        {
            if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri))
            {
                e.Cancel = true;
                return;
            }

            if (uri.Scheme.Equals("about", StringComparison.OrdinalIgnoreCase) &&
                uri.AbsoluteUri.StartsWith("about:blank", StringComparison.OrdinalIgnoreCase))
            {
                return; // WebView2's initial blank document
            }

            if (IsAllowedAppUri(uri))
            {
                return;
            }

            // External top-level navigation is never allowed inside the WebView. The frontend opens
            // links through shell.openExternal instead.
            e.Cancel = true;
            HostLog.Warn("Blocked navigation to: " + e.Uri);
        }
        catch (Exception ex)
        {
            e.Cancel = true;
            HostLog.Warn("NavigationStarting handling failed: " + ex.Message);
        }
    }

    private bool IsAllowedAppUri(Uri uri)
    {
        if (uri.Scheme.Equals(Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) &&
            uri.Host.Equals(AppHostName, StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        // The dev URL is only reachable while the explicit --dev probe succeeded. After a local
        // dev-fallback, dev-server URLs are no longer an allowed navigation target.
        if (_cli.Dev && _devServerReachable &&
            uri.Scheme.Equals(_cli.DevUrl.Scheme, StringComparison.OrdinalIgnoreCase) &&
            uri.Host.Equals(_cli.DevUrl.Host, StringComparison.OrdinalIgnoreCase) &&
            uri.Port == _cli.DevUrl.Port)
        {
            return true;
        }
        return false;
    }

    private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (e.IsSuccess)
        {
            _webReady = true;
            _closeRequestedPending = false;
            LogStartupMetricsOnce();
            SetWebTitleBarActive(true);
            return;
        }

        _webReady = false;
        SetWebTitleBarActive(false);
        HostLog.Warn($"Navigation failed: {e.WebErrorStatus}");

        // A --dev server that answered the probe but failed to load gets exactly one silent local
        // fallback. No retry loop, no navigation retry flood and no error page.
        if (_navigationMode == "dev" && !_closing && !_allowClose && !_devRuntimeFallbackAttempted)
        {
            _devRuntimeFallbackAttempted = true;
            _devServerReachable = false;
            _navigationMode = "dev-fallback";
            HostLog.Info($"mode=dev-fallback source={_localSource}; dev navigation failed, loading the local app.");
            try
            {
                var core = WebView.CoreWebView2;
                if (core != null) core.Navigate(AppStartUrl);
            }
            catch (Exception ex)
            {
                HostLog.Warn("Dev fallback navigation failed: " + ex.Message);
            }
        }
    }

    private void LogStartupMetricsOnce()
    {
        if (_startupMetricsLogged) return;
        _startupMetricsLogged = true;
        _navDoneMs = _startupWatch.ElapsedMilliseconds;
        HostLog.Info(
            $"Startup metrics: windowShown={_windowShownMs ?? -1}ms, " +
            $"wv2Ready={_wv2ReadyMs ?? -1}ms, navDone={_navDoneMs}ms");
    }

    /// <summary>
    /// First UI-ready report from the page: emit one end-to-end startup summary for the run.
    /// </summary>
    public void ReportUiReady(double? frontendInitMs)
    {
        if (_startupReadyLogged) return;
        _startupReadyLogged = true;
        var uiReadyMs = _startupWatch.ElapsedMilliseconds;
        var initText = frontendInitMs.HasValue && double.IsFinite(frontendInitMs.Value)
            ? frontendInitMs.Value.ToString("0.##", CultureInfo.InvariantCulture)
            : "-1";
        HostLog.Info(
            $"Startup ready: windowShown={_windowShownMs ?? -1}ms, wv2Ready={_wv2ReadyMs ?? -1}ms, " +
            $"navDone={_navDoneMs ?? -1}ms, uiReady={uiReadyMs}ms (frontendInit={initText}ms)");
    }

    private static bool SafeFileExists(string path)
    {
        try { return File.Exists(path); }
        catch { return false; }
    }

    private void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true; // never let WebView2 create a popup window
        try
        {
            if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri)) return;

            if (IsAllowedAppUri(uri))
            {
                WebView.CoreWebView2?.Navigate(uri.AbsoluteUri);
                return;
            }

            var scheme = uri.Scheme.ToLowerInvariant();
            if (scheme != "http" && scheme != "https" && scheme != "mailto") return;
            if ((scheme == "http" || scheme == "https") && string.IsNullOrEmpty(uri.Host)) return;

            Process.Start(new ProcessStartInfo { FileName = uri.AbsoluteUri, UseShellExecute = true });
        }
        catch (Exception ex)
        {
            HostLog.Warn("NewWindowRequested handling failed: " + ex.Message);
        }
    }

    private void OnDocumentTitleChanged(object? sender, object e)
    {
        try
        {
            var title = (WebView.CoreWebView2?.DocumentTitle ?? string.Empty).Trim();
            if (title.Length == 0)
            {
                Title = "MarkDownReader";
                UpdateDocumentTitlebarTitle(string.Empty);
            }
            else if (title.Contains("MarkDownReader", StringComparison.OrdinalIgnoreCase))
            {
                // Keeps UIA's window title as the full document title, e.g.
                // "plan-mvp.md — MarkDownReader" when the file is clean.
                Title = title;
                UpdateDocumentTitlebarTitle(ExtractDocumentTitle(title));
            }
            else
            {
                Title = title + " - MarkDownReader";
                UpdateDocumentTitlebarTitle(title);
            }
        }
        catch
        {
            // ignore transient title errors
        }
    }

    /// <summary>Strip the "— MarkDownReader" suffix so the WPF title bar shows just the document name.</summary>
    private static string ExtractDocumentTitle(string title)
    {
        var value = (title ?? string.Empty).Trim();
        if (value.Length == 0 || value.Equals("MarkDownReader", StringComparison.OrdinalIgnoreCase))
            return string.Empty;

        const string emDashSuffix = " — MarkDownReader";
        if (value.EndsWith(emDashSuffix, StringComparison.OrdinalIgnoreCase))
            return value[..^emDashSuffix.Length].TrimEnd();

        const string asciiSuffix = " - MarkDownReader";
        if (value.EndsWith(asciiSuffix, StringComparison.OrdinalIgnoreCase))
            return value[..^asciiSuffix.Length].TrimEnd();

        return value;
    }

    private void UpdateDocumentTitlebarTitle(string documentTitle)
    {
        if (DocTitleText == null) return;
        var text = (documentTitle ?? string.Empty).Trim();
        DocTitleText.Text = text;
        var visible = text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        DocTitleText.Visibility = visible;
        if (DocTitleSeparator != null) DocTitleSeparator.Visibility = visible;
    }

    private void OnProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs e)
    {
        HostLog.Error($"WebView2 process failed: kind={e.ProcessFailedKind}, reason={e.Reason}, exitCode={e.ExitCode}, description={e.ProcessDescription}");
        _webReady = false;
        if (_closing || _allowClose) return;

        // Best-effort recovery: reload the page (WebView2 can recreate exited render/browser
        // processes on reload). If recovery fails the window remains closable because webReady=false.
        _ = ReloadAfterProcessFailureAsync();
    }

    private async Task ReloadAfterProcessFailureAsync()
    {
        try
        {
            await Task.Delay(350);
            if (_closing || _allowClose) return;
            try { WebView.Reload(); }
            catch (Exception ex) { HostLog.Error("Reload after WebView2 process failure failed.", ex); }
        }
        catch (Exception ex)
        {
            HostLog.Error("Recovery after WebView2 process failure failed.", ex);
        }
    }

    private void OnWindowCloseRequested(object? sender, object e)
    {
        // window.close() from the page goes through the same dirty-changes gate.
        try
        {
            Dispatcher.BeginInvoke(new Action(() =>
            {
                if (_allowClose || _closing) return;
                try { Close(); }
                catch (Exception ex) { HostLog.Warn("Close requested by page failed: " + ex.Message); }
            }), DispatcherPriority.Normal);
        }
        catch (Exception ex)
        {
            HostLog.Warn("WindowCloseRequested handling failed: " + ex.Message);
        }
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            var json = e.WebMessageAsJson;
            if (string.IsNullOrWhiteSpace(json)) return;
            _router?.HandleWebMessage(json);
        }
        catch (Exception ex)
        {
            HostLog.Error("WebMessageReceived failed.", ex);
        }
    }

    /// <summary>Posts a JSON payload to the page. Always invoked on the UI thread by BridgeRouter.</summary>
    private void PostJsonToWebView(string json)
    {
        try
        {
            var core = WebView.CoreWebView2;
            if (core == null) return;
            core.PostWebMessageAsJson(json);
        }
        catch (Exception ex)
        {
            HostLog.Warn("PostWebMessageAsJson failed: " + ex.Message);
        }
    }

    private void ShowInitFailure(Exception ex)
    {
        _webReady = false;
        var message = ex is WebView2RuntimeNotFoundException
            ? "未检测到 Microsoft Edge WebView2 运行时，无法显示界面。\n\n请安装 WebView2 Runtime（Evergreen）后重新启动 MarkDownReader。\n\n" + ex.Message
            : "初始化 MarkDownReader 界面失败：\n\n" + ex.Message + "\n\n详细信息已写入日志：" + HostPaths.LogFile;
        try
        {
            MessageBox.Show(this, message, "MarkDownReader", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        catch
        {
            // ignore
        }
    }

    // ================================================================== IHostActions (called on the UI thread)

    /// <summary>Normalized theme currently applied to the native host.</summary>
    public string CurrentTheme => _currentTheme;

    /// <summary>Actual system Acrylic state after startup / the last glass or theme change.</summary>
    public bool AcrylicEnabled => _acrylicActive;

    /// <summary>
    /// Applies the glass setting immediately, updates Acrylic + the opaque title-bar fallback,
    /// and reports the actual Acrylic state. Persistence is handled by BridgeRouter (state.json).
    /// </summary>
    public GlassToggleResult SetGlassEnabled(bool enabled)
    {
        _glassEnabled = enabled;
        _acrylicUnavailableLogged = false;
        RefreshAcrylicBackdrop();
        ApplyThemeVisuals(_currentTheme);
        HostLog.Info($"Glass setting changed: enabled={_glassEnabled}, acrylic={_acrylicActive}.");
        return new GlassToggleResult(_glassEnabled, _acrylicActive);
    }

    public void ApplyTheme(string theme)
    {
        _currentTheme = NormalizeTheme(theme);
        RefreshAcrylicBackdrop();
        ApplyThemeVisuals(_currentTheme);
        if (_sourceInitialized) ApplyNativeTitleBarTheme(_currentTheme);
    }

    public string? PickFolder()
    {
        try
        {
            var dialog = new OpenFolderDialog
            {
                Title = "选择文件夹",
                Multiselect = false,
            };
            try
            {
                var initial = _policy.GetRoots().FirstOrDefault(root => Directory.Exists(root));
                if (!string.IsNullOrEmpty(initial)) dialog.InitialDirectory = initial;
            }
            catch
            {
                // initial directory is only a convenience
            }

            bool? accepted;
            try
            {
                accepted = IsLoaded ? dialog.ShowDialog(this) : dialog.ShowDialog();
            }
            catch (InvalidOperationException)
            {
                accepted = dialog.ShowDialog();
            }

            if (accepted != true || string.IsNullOrWhiteSpace(dialog.FolderName)) return null;
            return Path.TrimEndingDirectorySeparator(Path.GetFullPath(dialog.FolderName));
        }
        catch (Exception ex)
        {
            HostLog.Error("PickFolder failed.", ex);
            throw new BridgeException("IO_ERROR", "打开文件夹选择对话框失败：" + ex.Message, ex);
        }
    }

    public string? PickWallpaperImage()
    {
        return PickWallpaperFile(
            "选择图片壁纸",
            "图片壁纸 (*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp)|*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp",
            "PickWallpaperImage");
    }

    public string? PickWallpaperVideo()
    {
        return PickWallpaperFile(
            "选择视频壁纸",
            "视频壁纸 (*.mp4;*.webm;*.mov)|*.mp4;*.webm;*.mov",
            "PickWallpaperVideo");
    }

    /// <summary>
    /// Native picker shared by the wallpaper import IPC methods. The extension whitelist and size
    /// checks are enforced again by <see cref="WallpaperService"/>; the page never supplies a path.
    /// </summary>
    private string? PickWallpaperFile(string title, string filter, string operation)
    {
        try
        {
            var dialog = new OpenFileDialog
            {
                Title = title,
                Filter = filter,
                FilterIndex = 1,
                CheckFileExists = true,
                CheckPathExists = true,
                Multiselect = false,
                AddExtension = false,
                DereferenceLinks = true,
                RestoreDirectory = true,
            };

            bool? accepted;
            try
            {
                accepted = IsLoaded ? dialog.ShowDialog(this) : dialog.ShowDialog();
            }
            catch (InvalidOperationException)
            {
                accepted = dialog.ShowDialog();
            }

            if (accepted != true || string.IsNullOrWhiteSpace(dialog.FileName)) return null;
            return Path.TrimEndingDirectorySeparator(Path.GetFullPath(dialog.FileName));
        }
        catch (Exception ex)
        {
            HostLog.Error(operation + " failed.", ex);
            throw new BridgeException("IO_ERROR", "打开壁纸文件选择对话框失败：" + ex.Message, ex);
        }
    }

    public async Task<object> ExportPdfAsync(string? defaultName, string? defaultDir)
    {
        var core = WebView.CoreWebView2;
        if (core == null)
        {
            throw new BridgeException("EXPORT_FAILED", "页面尚未就绪，无法导出 PDF。");
        }

        var suggestedName = BuildPdfFileName(defaultName);
        string? initialDirectory = null;
        if (!string.IsNullOrWhiteSpace(defaultDir))
        {
            try
            {
                var candidate = Path.TrimEndingDirectorySeparator(Path.GetFullPath(defaultDir.Trim()));
                if (Directory.Exists(candidate)) initialDirectory = candidate;
            }
            catch
            {
                // ignore an unusable defaultDir
            }
        }

        var dialog = new SaveFileDialog
        {
            Title = "导出为 PDF",
            Filter = "PDF 文档 (*.pdf)|*.pdf",
            DefaultExt = ".pdf",
            AddExtension = true,
            OverwritePrompt = true,
            FileName = suggestedName,
            InitialDirectory = initialDirectory ?? string.Empty,
            RestoreDirectory = true,
        };

        bool? accepted;
        try
        {
            accepted = dialog.ShowDialog(this);
        }
        catch (Exception ex)
        {
            throw new BridgeException("EXPORT_FAILED", "打开保存对话框失败：" + ex.Message, ex);
        }

        if (accepted != true) return new { Cancelled = true };

        string target;
        try
        {
            target = Path.TrimEndingDirectorySeparator(Path.GetFullPath(dialog.FileName));
            if (!target.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase)) target += ".pdf";
        }
        catch (Exception ex)
        {
            throw new BridgeException("EXPORT_FAILED", "保存路径无效：" + ex.Message, ex);
        }

        var directory = Path.GetDirectoryName(target);
        if (string.IsNullOrEmpty(directory) || !Directory.Exists(directory))
        {
            throw new BridgeException("EXPORT_FAILED", "保存位置不存在，无法导出 PDF。");
        }

        var existedBefore = File.Exists(target);
        try
        {
            var settings = core.Environment.CreatePrintSettings();
            settings.Orientation = CoreWebView2PrintOrientation.Portrait;
            settings.PageWidth = 8.27;   // A4 width in inches
            settings.PageHeight = 11.69; // A4 height in inches
            settings.ShouldPrintBackgrounds = true;
            settings.ShouldPrintHeaderAndFooter = false;
            settings.ShouldPrintSelectionOnly = false;
            settings.ScaleFactor = 1.0;
            // Pager margins stay at the WebView2 defaults; the frontend also supplies @page rules.

            var ok = await core.PrintToPdfAsync(target, settings);
            if (!ok)
            {
                CleanupPartialPdf(target, existedBefore);
                throw new BridgeException("EXPORT_FAILED", "导出 PDF 失败：WebView2 未能生成 PDF 文件。");
            }

            FileInfo info;
            try { info = new FileInfo(target); }
            catch { info = null!; }
            if (info == null || !info.Exists || info.Length == 0)
            {
                CleanupPartialPdf(target, existedBefore);
                throw new BridgeException("EXPORT_FAILED", "导出 PDF 失败：没有生成有效的 PDF 文件。");
            }

            HostLog.Info($"Exported PDF: {target} ({info.Length} bytes)");
            return new { Saved = true, Path = target };
        }
        catch (BridgeException)
        {
            throw;
        }
        catch (Exception ex)
        {
            HostLog.Error("ExportPdf failed.", ex);
            CleanupPartialPdf(target, existedBefore);
            throw new BridgeException("EXPORT_FAILED", "导出 PDF 失败：" + ex.Message, ex);
        }
    }

    public async Task<object> SaveExportFileAsync(
        string? defaultName,
        string? defaultDir,
        string? filter,
        string? defaultExt,
        string? content,
        string? base64Content)
    {
        var safeName = string.IsNullOrWhiteSpace(defaultName) ? "export" : Path.GetFileName(defaultName.Trim());
        foreach (var ch in Path.GetInvalidFileNameChars()) safeName = safeName.Replace(ch, '_');
        if (string.IsNullOrWhiteSpace(safeName)) safeName = "export";

        var ext = (defaultExt ?? string.Empty).Trim();
        if (ext.Length > 0 && !ext.StartsWith('.')) ext = "." + ext;
        if (ext.Length > 0 && !safeName.EndsWith(ext, StringComparison.OrdinalIgnoreCase))
        {
            safeName += ext;
        }

        string? initialDirectory = null;
        if (!string.IsNullOrWhiteSpace(defaultDir))
        {
            try
            {
                var candidate = Path.TrimEndingDirectorySeparator(Path.GetFullPath(defaultDir.Trim()));
                if (Directory.Exists(candidate)) initialDirectory = candidate;
            }
            catch
            {
                // ignore an unusable defaultDir
            }
        }

        var dialog = new SaveFileDialog
        {
            Title = "导出文件",
            Filter = string.IsNullOrWhiteSpace(filter) ? "所有文件 (*.*)|*.*" : filter,
            DefaultExt = ext,
            AddExtension = ext.Length > 0,
            OverwritePrompt = true,
            FileName = safeName,
            InitialDirectory = initialDirectory ?? string.Empty,
            RestoreDirectory = true,
        };

        bool? accepted;
        try
        {
            accepted = dialog.ShowDialog(this);
        }
        catch (Exception ex)
        {
            throw new BridgeException("EXPORT_FAILED", "打开保存对话框失败：" + ex.Message, ex);
        }

        if (accepted != true) return new { Cancelled = true };

        string target;
        try
        {
            target = Path.TrimEndingDirectorySeparator(Path.GetFullPath(dialog.FileName));
            if (ext.Length > 0 && !Path.HasExtension(target)) target += ext;
        }
        catch (Exception ex)
        {
            throw new BridgeException("EXPORT_FAILED", "保存路径无效：" + ex.Message, ex);
        }

        var directory = Path.GetDirectoryName(target);
        if (string.IsNullOrEmpty(directory) || !Directory.Exists(directory))
        {
            throw new BridgeException("EXPORT_FAILED", "保存位置不存在，无法导出文件。");
        }

        try
        {
            // Only the dialog stays on the UI thread; decoding and the atomic disk write run on
            // the thread pool so exporting a large file never blocks the window.
            var bytesWritten = await Task.Run(() =>
            {
                byte[] bytes;
                if (!string.IsNullOrEmpty(base64Content))
                {
                    bytes = Convert.FromBase64String(base64Content);
                }
                else
                {
                    bytes = System.Text.Encoding.UTF8.GetBytes(content ?? string.Empty);
                }

                // The temp name ends in ".tmp" so WatcherService ignores it while it exists.
                var tempPath = $"{target}.{Guid.NewGuid():N}.tmp";
                try
                {
                    File.WriteAllBytes(tempPath, bytes);
                    File.Move(tempPath, target, overwrite: true);
                    tempPath = string.Empty;
                }
                finally
                {
                    if (!string.IsNullOrEmpty(tempPath))
                    {
                        try { File.Delete(tempPath); } catch { /* best effort temp cleanup */ }
                    }
                }
                return bytes.Length;
            }).ConfigureAwait(true);

            HostLog.Info($"Exported file: {target} ({bytesWritten} bytes)");
            return new { Saved = true, Path = target };
        }
        catch (FormatException ex)
        {
            throw new BridgeException("EXPORT_FAILED", "导出数据格式无效：" + ex.Message, ex);
        }
        catch (Exception ex)
        {
            HostLog.Error("SaveExportFile failed.", ex);
            throw new BridgeException("EXPORT_FAILED", "保存导出文件失败：" + ex.Message, ex);
        }
    }

    public void ConfirmClose()
    {
        _allowClose = true;
        _closeRequestedPending = false;
        try
        {
            Close();
        }
        catch (Exception ex)
        {
            HostLog.Warn("Close after confirm failed: " + ex.Message);
        }
    }

    private static void CleanupPartialPdf(string target, bool existedBefore)
    {
        // Only remove a file we created; never delete a pre-existing file after a failed overwrite.
        if (existedBefore) return;
        try
        {
            if (File.Exists(target)) File.Delete(target);
        }
        catch
        {
            // best effort
        }
    }

    private static string BuildPdfFileName(string? defaultName)
    {
        var name = (defaultName ?? string.Empty).Trim();
        try { name = Path.GetFileName(name); }
        catch { name = string.Empty; }

        var invalid = Path.GetInvalidFileNameChars();
        var cleaned = new StringBuilder(name.Length);
        foreach (var ch in name)
        {
            if (Array.IndexOf(invalid, ch) < 0 && !char.IsControl(ch)) cleaned.Append(ch);
        }
        name = cleaned.ToString().Trim().TrimEnd('.');
        if (string.IsNullOrEmpty(name)) name = "MarkDownReader.pdf";
        if (!name.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase)) name += ".pdf";
        return name;
    }

    // ================================================================== window chrome buttons / state

    private void OnWindowStateChanged(object? sender, EventArgs e)
    {
        try
        {
            UpdateWindowChromeState();
            _router?.EmitEvent("window:stateChanged", new { IsMaximized = WindowState == WindowState.Maximized });
        }
        catch
        {
            /* ignore transient state errors */
        }
    }

    private void SetWebTitleBarActive(bool active)
    {
        try
        {
            if (active)
            {
                TitleBar.Visibility = Visibility.Collapsed;
                System.Windows.Controls.Grid.SetRow(WebView, 0);
                System.Windows.Controls.Grid.SetRowSpan(WebView, 2);
                var chrome = System.Windows.Shell.WindowChrome.GetWindowChrome(this);
                if (chrome != null) chrome.CaptionHeight = 0;
            }
            else
            {
                System.Windows.Controls.Grid.SetRow(WebView, 1);
                System.Windows.Controls.Grid.SetRowSpan(WebView, 1);
                TitleBar.Visibility = Visibility.Visible;
                var chrome = System.Windows.Shell.WindowChrome.GetWindowChrome(this);
                if (chrome != null) chrome.CaptionHeight = 40;
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn("SetWebTitleBarActive failed: " + ex.Message);
        }
    }

    public bool IsMaximized => WindowState == WindowState.Maximized;

    public void StartWindowDrag()
    {
        try
        {
            var hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd == IntPtr.Zero) return;
            ReleaseCapture();
            SendMessage(hwnd, 0x00A1 /* WM_NCLBUTTONDOWN */, (IntPtr)2 /* HTCAPTION */, IntPtr.Zero);
        }
        catch (Exception ex)
        {
            HostLog.Warn("StartWindowDrag failed: " + ex.Message);
        }
    }

    public void MinimizeWindow()
    {
        try { WindowState = WindowState.Minimized; }
        catch (Exception ex) { HostLog.Warn("MinimizeWindow failed: " + ex.Message); }
    }

    public bool ToggleMaximizeWindow()
    {
        try
        {
            WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;
        }
        catch (Exception ex)
        {
            HostLog.Warn("ToggleMaximizeWindow failed: " + ex.Message);
        }
        return WindowState == WindowState.Maximized;
    }

    public void CloseWindow()
    {
        try { Close(); }
        catch (Exception ex) { HostLog.Warn("CloseWindow failed: " + ex.Message); }
    }

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    /// <summary>Swaps the maximize/restore glyph and accessible name to match WindowState.</summary>
    private void UpdateWindowChromeState()
    {
        if (MaximizeButton == null) return;
        var maximized = WindowState == WindowState.Maximized;
        if (MaximizeIcon != null) MaximizeIcon.Visibility = maximized ? Visibility.Collapsed : Visibility.Visible;
        if (RestoreIcon != null) RestoreIcon.Visibility = maximized ? Visibility.Visible : Visibility.Collapsed;
        var name = maximized ? "还原" : "最大化";
        AutomationProperties.SetName(MaximizeButton, name);
        MaximizeButton.ToolTip = name;
    }

    private void OnMinimizeClick(object sender, RoutedEventArgs e)
    {
        try { WindowState = WindowState.Minimized; }
        catch (Exception ex) { HostLog.Warn("Minimize failed: " + ex.Message); }
    }

    private void OnMaximizeRestoreClick(object sender, RoutedEventArgs e)
    {
        try
        {
            WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;
        }
        catch (Exception ex)
        {
            HostLog.Warn("Maximize/restore failed: " + ex.Message);
        }
    }

    private void OnCloseClick(object sender, RoutedEventArgs e)
    {
        // Goes through the same Closing -> app:closeRequested dirty-changes gate as the system close.
        try { Close(); }
        catch (Exception ex) { HostLog.Warn("Close button failed: " + ex.Message); }
    }

    // ================================================================== theme (WPF shell + Acrylic + DWM)

    private static string NormalizeTheme(string? theme)
    {
        var value = (theme ?? string.Empty).Trim().ToLowerInvariant();
        return value == "light" ? "light" : value == "sepia" ? "sepia" : "dark";
    }

    /// <summary>
    /// Applies the Protocol Lab shell palette to the WPF title bar, the fallback root surface
    /// and the WebView2 background. System Acrylic is only used when both the setting is on and
    /// the OS actually accepted the backdrop; otherwise every surface falls back to opaque theme
    /// colors (never black / transparent over an unknown surface).
    /// </summary>
    private void ApplyThemeVisuals(string theme)
    {
        try
        {
            var palette = HostTheme.Get(theme);
            var acrylic = _glassEnabled && _acrylicActive;
            var visualsChanged =
                !string.Equals(_appliedVisualTheme, theme, StringComparison.Ordinal) ||
                _appliedVisualAcrylic != acrylic;

            if (visualsChanged)
            {
                // Window.Background stays Transparent (XAML). RootGrid is transparent only while the
                // system backdrop is really behind it; otherwise it is the opaque theme Bg.
                RootGrid.Background = acrylic ? Brushes.Transparent : new SolidColorBrush(palette.Bg);

                // With Acrylic active the title bar is a theme tint over the blurred backdrop; without
                // it the fully opaque Top token keeps the caption readable in every theme.
                SetResourceBrush("HostTitleBarBackground", acrylic ? WithAlpha(palette.Top, 0xA8) : palette.Top);
                SetResourceBrush("HostTitleBarIcon", palette.TopInk);
                SetResourceBrush("HostTitleBarBrand", palette.TopInk);
                SetResourceBrush("HostTitleBarDoc", palette.TopMute);
                SetResourceBrush("HostTitleBarHover", acrylic ? WithAlpha(palette.TopHover, 0xCC) : palette.TopHover);
                SetResourceBrush("HostTitleBarActive", acrylic ? WithAlpha(palette.TopActiveBg, 0xDB) : palette.TopActiveBg);
                SetResourceBrush("HostTitleBarHoverIcon", palette.HeadStrong);
                SetResourceBrush("HostLogoBackground", palette.LogoBg);
                SetResourceBrush("HostLogoInk", palette.LogoInk);
                SetResourceBrush("HostTitleBarSeparator", WithAlpha(palette.TopMute, 0x99));
                ApplyTaskbarIcon(theme);
                _appliedVisualTheme = theme;
                _appliedVisualAcrylic = acrylic;
            }

            // Transparent WebView2 background is what lets system Acrylic show through. When glass
            // is off or unavailable, use the opaque theme Bg so the reading surface cannot go black.
            // Keep this cheap property application outside the cache: an early call may run before
            // WebView2 is ready, and InitializeWebViewAsync relies on this call to apply it again.
            try
            {
                WebView.DefaultBackgroundColor = acrylic
                    ? System.Drawing.Color.Transparent
                    : System.Drawing.Color.FromArgb(255, palette.Bg.R, palette.Bg.G, palette.Bg.B);
            }
            catch
            {
                // WebView2 may not be initialized yet; InitializeWebViewAsync applies it again.
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn("ApplyThemeVisuals failed: " + ex.Message);
        }
    }

    private void SetResourceBrush(string key, Color color)
    {
        try
        {
            Resources[key] = new SolidColorBrush(color);
        }
        catch (Exception ex)
        {
            HostLog.Warn($"Failed to update shell brush '{key}': {ex.Message}");
        }
    }

    /// <summary>
    /// Keeps the running window / taskbar icon in step with the current Protocol Lab theme.
    /// The static ApplicationIcon is the Night (default) brand tile; the themed .ico resources
    /// are also copied into the assembly so Window.Icon updates immediately on theme changes.
    /// </summary>
    private void ApplyTaskbarIcon(string theme)
    {
        if (_appliedIconTheme == theme && Icon != null) return;

        try
        {
            if (!_taskbarIconCache.TryGetValue(theme, out var frame))
            {
                var file = theme == "light"
                    ? "MarkDownReader.Day.ico"
                    : theme == "sepia"
                        ? "MarkDownReader.EyeCare.ico"
                        : "MarkDownReader.ico";
                var uri = new Uri($"pack://application:,,,/Assets/{file}", UriKind.Absolute);
                frame = BitmapFrame.Create(uri, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
                frame.Freeze();
                _taskbarIconCache[theme] = frame;
            }
            Icon = frame;
            _appliedIconTheme = theme;
        }
        catch (Exception ex)
        {
            HostLog.Warn("Unable to apply themed taskbar icon: " + ex.Message);
        }
    }

    private static Color WithAlpha(Color color, byte alpha) => Color.FromArgb(alpha, color.R, color.G, color.B);

    /// <summary>
    /// Enables, updates or disables the system Acrylic backdrop for the current window, theme and
    /// glass setting. Never throws; an unavailable / unsupported backdrop simply reports false.
    /// </summary>
    private void RefreshAcrylicBackdrop()
    {
        if (!_sourceInitialized)
        {
            _acrylicActive = false;
            return;
        }

        IntPtr hwnd;
        try { hwnd = new WindowInteropHelper(this).Handle; }
        catch { hwnd = IntPtr.Zero; }
        if (hwnd == IntPtr.Zero)
        {
            _acrylicActive = false;
            return;
        }

        try
        {
            var palette = HostTheme.Get(_currentTheme);
            if (_glassEnabled)
            {
                if (AcrylicBackdrop.IsEnabled)
                {
                    AcrylicBackdrop.Update(hwnd, palette.LegacyTintAbgr, palette.IsDark);
                    _acrylicActive = AcrylicBackdrop.IsEnabled;
                }
                else
                {
                    _acrylicActive = AcrylicBackdrop.TryEnable(hwnd, palette.LegacyTintAbgr, palette.IsDark);
                }

                if (_acrylicActive)
                {
                    _acrylicUnavailableLogged = false;
                }
                else if (!_acrylicUnavailableLogged)
                {
                    _acrylicUnavailableLogged = true;
                    HostLog.Warn("System Acrylic backdrop is unavailable; using the opaque theme fallback.");
                }
            }
            else
            {
                if (AcrylicBackdrop.IsEnabled) AcrylicBackdrop.Disable(hwnd);
                _acrylicActive = false;
            }
        }
        catch (Exception ex)
        {
            _acrylicActive = false;
            HostLog.Warn("Acrylic backdrop update failed: " + ex.Message);
        }
    }

    private static int ToColorRef(Color color) => color.R | (color.G << 8) | (color.B << 16);

    private void ApplyNativeTitleBarTheme(string theme)
    {
        try
        {
            var hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd == IntPtr.Zero) return;

            var palette = HostTheme.Get(theme);

            // DWMWA_USE_IMMERSIVE_DARK_MODE = 20 on Windows 11 / recent Windows 10; older builds
            // only understand the original attribute 19. Try 20 first and fall back to 19.
            var dark = palette.IsDark ? 1 : 0;
            var hr = DwmSetWindowAttribute(hwnd, DwmwaUseImmersiveDarkMode, ref dark, sizeof(int));
            if (hr != 0)
            {
                var legacyDark = palette.IsDark ? 1 : 0;
                DwmSetWindowAttribute(hwnd, DwmwaUseImmersiveDarkModeFallback, ref legacyDark, sizeof(int));
            }

            // Caption / text / border colors (used by the native system menu and snap flyouts):
            // supported on Windows 11 22H2+; failures are harmless on older builds.
            SetDwmColor(hwnd, DwmwaCaptionColor, ToColorRef(palette.Top));
            SetDwmColor(hwnd, DwmwaTextColor, ToColorRef(palette.TopInk));
            SetDwmColor(hwnd, DwmwaBorderColor, ToColorRef(palette.TopStroke));

            // DWMWA_WINDOW_CORNER_PREFERENCE: round the borderless window on Windows 11. Unknown on
            // older builds, where the call just fails and square corners are used.
            var corner = DwmwcpRound;
            DwmSetWindowAttribute(hwnd, DwmwaWindowCornerPreference, ref corner, sizeof(int));
        }
        catch (Exception ex) when (ex is DllNotFoundException or EntryPointNotFoundException)
        {
            HostLog.Warn("DWM title bar theming unavailable: " + ex.Message);
        }
        catch (Exception ex)
        {
            HostLog.Warn("Failed to apply native title bar theme: " + ex.Message);
        }
    }

    private static void SetDwmColor(IntPtr hwnd, int attribute, int colorRef)
    {
        try
        {
            var color = colorRef;
            DwmSetWindowAttribute(hwnd, attribute, ref color, sizeof(int));
        }
        catch
        {
            // unsupported attribute on this Windows build
        }
    }

    [DllImport("dwmapi.dll", PreserveSig = true)]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int attributeValue, int attributeSize);
    // ================================================================== drag & drop (WPF side; WebView2.AllowExternalDrop = false)

    private void OnDragOver(object sender, DragEventArgs e)
    {
        try
        {
            e.Effects = HasAcceptableDrop(e.Data) ? DragDropEffects.Copy : DragDropEffects.None;
        }
        catch
        {
            e.Effects = DragDropEffects.None;
        }
        e.Handled = true;
    }

    private void OnDrop(object sender, DragEventArgs e)
    {
        e.Handled = true;
        try
        {
            var now = Environment.TickCount64;
            if (now - Interlocked.Read(ref _lastDropTick) < 300)
            {
                // Same drop delivered through both the window tunnel and the WebView2 bubble handlers.
                return;
            }

            if (e.Data.GetData(DataFormats.FileDrop) is not string[] files || files.Length == 0)
            {
                e.Effects = DragDropEffects.None;
                return;
            }

            var accepted = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in FileService.ClassifyPaths(files))
            {
                if (!item.Exists) continue;
                if (item.IsDirectory)
                {
                    if (seen.Add(item.Path))
                    {
                        accepted.Add(item.Path);
                        _policy.AddRoot(item.Path); // the user explicitly dropped this folder
                    }
                }
                else if (FsUtil.IsTextFile(item.Path))
                {
                    if (seen.Add(item.Path))
                    {
                        accepted.Add(item.Path);
                        var parent = Path.GetDirectoryName(item.Path);
                        if (!string.IsNullOrEmpty(parent)) _policy.AddRoot(parent);
                    }
                }
            }

            if (accepted.Count == 0)
            {
                e.Effects = DragDropEffects.None;
                return;
            }

            Interlocked.Exchange(ref _lastDropTick, now);
            e.Effects = DragDropEffects.Copy;
            _router?.EmitEvent("app:openPaths", new { Paths = accepted });
        }
        catch (Exception ex)
        {
            HostLog.Warn("Drop handling failed: " + ex.Message);
        }
    }

    private static bool HasAcceptableDrop(IDataObject? data)
    {
        if (data == null) return false;
        if (!data.GetDataPresent(DataFormats.FileDrop)) return false;
        if (data.GetData(DataFormats.FileDrop) is not string[] files || files.Length == 0) return false;
        foreach (var file in files)
        {
            try
            {
                if (Directory.Exists(file)) return true;
                if (File.Exists(file) && FsUtil.IsTextFile(file)) return true;
            }
            catch
            {
                // ignore unreadable drop entries
            }
        }
        return false;
    }
}
