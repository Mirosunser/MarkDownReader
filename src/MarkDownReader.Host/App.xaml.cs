using System.IO;
using System.Text;
using System.Windows;
using System.Windows.Threading;
using MarkDownReader.Host.Services;

namespace MarkDownReader.Host;

public partial class App : Application
{
    private WatcherService? _watcher;
    private MainWindow? _hostWindow;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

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
            StartHost();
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

    private void StartHost()
    {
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

        var window = new MainWindow(cli, state, policy, files, watcher, initialPaths);
        _hostWindow = window;
        MainWindow = window;
        window.Show();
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
