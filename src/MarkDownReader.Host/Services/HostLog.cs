using System.Diagnostics;
using System.IO;
using System.Text;

namespace MarkDownReader.Host.Services;

/// <summary>Well-known host locations under %LOCALAPPDATA%\MarkDownReader.</summary>
public static class HostPaths
{
    public static readonly string AppDataDirectory = ResolveAppDataDirectory();

    public static string StateFile => Path.Combine(AppDataDirectory, "state.json");
    public static string WebView2DataDirectory => Path.Combine(AppDataDirectory, "WebView2");
    public static string LogsDirectory => Path.Combine(AppDataDirectory, "logs");
    public static string LogFile => Path.Combine(LogsDirectory, "host.log");
    public static string WallpapersDirectory => Path.Combine(AppDataDirectory, "wallpapers");
    public static string WallpaperManifestFile => Path.Combine(WallpapersDirectory, "manifest.json");

    private static string ResolveAppDataDirectory()
    {
        try
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (!string.IsNullOrWhiteSpace(local))
            {
                return Path.Combine(local, "MarkDownReader");
            }
        }
        catch
        {
            // fall through to a user-profile based fallback
        }
        try
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "AppData", "Local", "MarkDownReader");
        }
        catch
        {
            return Path.Combine(AppContext.BaseDirectory, ".mdr-data");
        }
    }
}

/// <summary>Best-effort diagnostics log. Logging must never throw into callers.</summary>
public static class HostLog
{
    private static readonly object Gate = new();
    private const long MaxLogBytes = 4 * 1024 * 1024;

    public static void Info(string message) => Write("INFO", message, null);
    public static void Warn(string message, Exception? ex = null) => Write("WARN", message, ex);
    public static void Error(string message, Exception? ex = null) => Write("ERROR", message, ex);

    private static void Write(string level, string message, Exception? ex)
    {
        var line = $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} [{level}] {message}";
        if (ex != null) line += Environment.NewLine + ex;
        Debug.WriteLine("[MarkDownReader] " + line);
        try
        {
            lock (Gate)
            {
                Directory.CreateDirectory(HostPaths.LogsDirectory);
                var file = HostPaths.LogFile;
                if (File.Exists(file))
                {
                    var info = new FileInfo(file);
                    if (info.Length > MaxLogBytes)
                    {
                        try { File.Move(file, file + ".1", true); } catch { /* ignore rotation failure */ }
                    }
                }
                File.AppendAllText(file, line + Environment.NewLine, new UTF8Encoding(false));
            }
        }
        catch
        {
            // Diagnostics are best-effort only.
        }
    }
}
