using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows;
using System.Windows.Threading;
using MarkDownReader.Host.Services;
using Microsoft.Web.WebView2.Core;

namespace MarkDownReader.Host;

public partial class App : Application
{
    private WatcherService? _watcher;
    private MainWindow? _hostWindow;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        var startupWatch = Stopwatch.StartNew();

        // GBK (code page 936) must be available before any file is decoded.
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);

        DispatcherUnhandledException += OnDispatcherUnhandledException;
        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
            HostLog.Error("Unhandled AppDomain exception.", args.ExceptionObject as Exception);
        TaskScheduler.UnobservedTaskException += (_, args) =>
        {
            HostLog.Error("Unobserved task exception.", args.Exception);
            args.SetObserved();
        };

        try
        {
            StartHost(startupWatch);
        }
        catch (Exception ex)
        {
            HostLog.Error("Startup failed.", ex);
            try
            {
                MessageBox.Show(
                    "MarkDownReader 启动失败：\n\n" + ex.Message + "\n\n详细信息已写入日志：" + HostPaths.LogFile,
                    "MarkDownReader",
                    MessageBoxButton.OK,
                    MessageBoxImage.Error);
            }
            catch
            {
                // ignore message box failures
            }
            Shutdown(1);
        }
    }

    private void StartHost(Stopwatch startupWatch)
    {
        // Start WebView2 environment creation before any window/XAML work so it runs in parallel
        // with window construction, Acrylic setup and the first WPF layout.
        var webView2DataDirectory = HostPaths.WebView2DataDirectory;
        Directory.CreateDirectory(webView2DataDirectory);
        var webView2EnvironmentTask = CoreWebView2Environment.CreateAsync(
            browserExecutableFolder: null,
            userDataFolder: webView2DataDirectory,
            options: new CoreWebView2EnvironmentOptions { IsCustomCrashReportingEnabled = false });

        var args = Environment.GetCommandLineArgs().Skip(1).ToArray();
        var cli = CliOptions.Parse(args);
        var initialPaths = cli.ResolveInitialPaths();

        var state = new StateStore();
        var policy = new WorkspacePolicy();

        // Seed allowed roots from persisted state first: on startup the frontend re-reads persisted
        // tabs via fs.readFile before it calls workspace.setRoots.
        policy.SetRoots(state.GetStoredRoots());

        // CLI paths are "opened" immediately, so authorize them before the frontend syncs roots.
        foreach (var item in initialPaths)
        {
            if (item.IsDirectory)
            {
                policy.AddRoot(item.Path);
            }
            else
            {
                var parent = Path.GetDirectoryName(item.Path);
                if (!string.IsNullOrEmpty(parent)) policy.AddRoot(parent);
            }
        }

        var watcher = new WatcherService();
        _watcher = watcher;
        var files = new FileService(policy, watcher);
        var wallpapers = new WallpaperService();

        // Warm the first-screen file (and wallpapers only when a custom background is actually
        // selected) in parallel with the WebView2/window initialization started above.
        var preloadPaths = new List<string>();
        var preloadSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        void AddPrewarmPath(string? path)
        {
            if (string.IsNullOrWhiteSpace(path)) return;
            try
            {
                var full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
                if (full.Length > 0 && preloadSeen.Add(full)) preloadPaths.Add(full);
            }
            catch
            {
                // Invalid persisted/CLI path: the frontend will fall back and report normally.
            }
        }
        foreach (var item in initialPaths)
        {
            if (!item.IsDirectory) AddPrewarmPath(item.Path);
        }
        if (preloadPaths.Count == 0) AddPrewarmPath(state.GetActiveTabPathForPrewarm());
        var needsWallpapers = state.NeedsWallpaperPreload();
        var initPrewarmTask = Task.Run(async () =>
        {
            var preloaded = new List<ReadFileResult>();
            foreach (var path in preloadPaths)
            {
                try
                {
                    preloaded.Add(await files.ReadFileAsync(path).ConfigureAwait(false));
                }
                catch
                {
                    // Missing / unauthorized prewarm file: silently skip; the frontend still reads
                    // on demand and applies its normal missing-file handling.
                }
            }

            IReadOnlyList<WallpaperItem>? preloadedWallpapers = null;
            if (needsWallpapers)
            {
                try
                {
                    preloadedWallpapers = wallpapers.List();
                }
                catch (Exception ex)
                {
                    HostLog.Warn("Wallpaper preload failed: " + ex.Message);
                    preloadedWallpapers = Array.Empty<WallpaperItem>();
                }
            }
            return new InitPrewarmResult(preloaded, preloadedWallpapers);
        });

        var window = new MainWindow(
            cli, state, policy, files, watcher, wallpapers, initialPaths,
            webView2EnvironmentTask, initPrewarmTask, startupWatch);
        _hostWindow = window;
        MainWindow = window;
        window.Show();
        window.MarkWindowShown();
    }

    private void OnDispatcherUnhandledException(object sender, DispatcherUnhandledExceptionEventArgs e)
    {
        HostLog.Error("Unhandled UI exception.", e.Exception);
        // Keep the reader alive; details are in the diagnostics log. The window can still be
        // closed through the normal close-request flow.
        e.Handled = true;
    }

    protected override void OnExit(ExitEventArgs e)
    {
        try { _watcher?.Dispose(); } catch { /* ignore */ }
        _ = _hostWindow;
        base.OnExit(e);
    }
}
