using System.IO;
using System.Text.Json.Serialization;

namespace MarkDownReader.Host.Services;

/// <summary>An existing command-line path, classified for the frontend.</summary>
public sealed class InitialPathInfo
{
    public required string Path { get; init; }
    public bool IsDirectory { get; init; }
}

/// <summary>A path classified from raw text (used by app.classifyPaths and drag/drop).</summary>
public sealed class ClassifiedPathInfo
{
    public required string Path { get; init; }
    public bool IsDirectory { get; init; }
    public bool Exists { get; init; }
}

/// <summary>Node of the recursive file tree returned by fs.listTree.</summary>
public sealed class FileNode
{
    public required string Name { get; init; }
    public required string Path { get; init; }
    public bool IsDirectory { get; init; }
    public IReadOnlyList<FileNode>? Children { get; init; }
    public long? Size { get; init; }
    public long? MtimeMs { get; init; }
}

public sealed class ReadFileResult
{
    public required string Path { get; init; }
    public required string Content { get; init; }
    public required string Encoding { get; init; }
    public required string Eol { get; init; }
    public long Size { get; init; }
    public long MtimeMs { get; init; }
    public required string Sha256 { get; init; }
}

public sealed class WriteFileResult
{
    public required string Path { get; init; }
    public required string Sha256 { get; init; }
    public long Size { get; init; }
    public long MtimeMs { get; init; }
    public required string Encoding { get; init; }
    public required string Eol { get; init; }
}

/// <summary>Result of fs.statFile: lightweight metadata only (no content read, no hash).</summary>
public sealed class StatFileResult
{
    public bool Exists { get; init; }
    public long? Size { get; init; }
    public long? MtimeMs { get; init; }
}

public sealed class CreateResult
{
    public required string Path { get; init; }
    public required string Name { get; init; }
    public bool IsDirectory { get; init; }
}

public sealed class RenameResult
{
    public required string OldPath { get; init; }
    public required string NewPath { get; init; }
    public required string Name { get; init; }
}

public sealed class SearchHit
{
    public required string Path { get; init; }
    public required string RelativePath { get; init; }
    public string? RootPath { get; init; }
    public int Line { get; init; }
    public int Column { get; init; }
    public required string LineText { get; init; }
}

public sealed class SearchResult
{
    public required IReadOnlyList<SearchHit> Hits { get; init; }
    public bool Truncated { get; init; }
    public int FilesScanned { get; init; }
}

public sealed class WatchRootResult
{
    public required string RootPath { get; init; }
    public bool Watching { get; init; }
}

/// <summary>Payload of the fs:changed push event.</summary>
public sealed class FsChangedPayload
{
    public required string Kind { get; init; }
    public required string Path { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? OldPath { get; init; }

    public bool Exists { get; init; }
    public bool IsDirectory { get; init; }
    public string? Sha256 { get; init; }
    public long? Size { get; init; }
    public long? MtimeMs { get; init; }
}

/// <summary>Backend-owned window geometry stored in state.json under "windowBounds".</summary>
public sealed class WindowBoundsState
{
    public double Left { get; set; }
    public double Top { get; set; }
    public double Width { get; set; }
    public double Height { get; set; }
    public bool IsMaximized { get; set; }
}

public static class TextEncodings
{
    public const string Utf8 = "utf8";
    public const string Utf8Bom = "utf8-bom";
    public const string Gbk = "gbk";
}

public static class TextEols
{
    public const string Lf = "LF";
    public const string Crlf = "CRLF";
}

/// <summary>Parsed command line: initial paths plus dev-server options.</summary>
public sealed class CliOptions
{
    public const string DefaultDevUrl = "http://127.0.0.1:5173/";

    public bool Dev { get; private init; }
    public Uri DevUrl { get; private init; } = new(DefaultDevUrl);
    public IReadOnlyList<string> RawPaths { get; private init; } = Array.Empty<string>();

    public static CliOptions Parse(IEnumerable<string> args)
    {
        var dev = false;
        string? devUrlRaw = null;
        var rawPaths = new List<string>();

        using var enumerator = args.GetEnumerator();
        while (enumerator.MoveNext())
        {
            var arg = enumerator.Current;
            if (string.IsNullOrWhiteSpace(arg)) continue;

            if (arg.Equals("--dev", StringComparison.OrdinalIgnoreCase))
            {
                dev = true;
                continue;
            }
            if (arg.StartsWith("--dev-url=", StringComparison.OrdinalIgnoreCase))
            {
                devUrlRaw = arg["--dev-url=".Length..];
                dev = true;
                continue;
            }
            if (arg.Equals("--dev-url", StringComparison.OrdinalIgnoreCase))
            {
                dev = true;
                if (enumerator.MoveNext() && !string.IsNullOrWhiteSpace(enumerator.Current))
                {
                    devUrlRaw = enumerator.Current;
                }
                continue;
            }
            if (arg.StartsWith("--", StringComparison.Ordinal))
            {
                // Unknown long flags are ignored so future flags do not break startup.
                continue;
            }
            rawPaths.Add(arg);
        }

        var devUri = new Uri(DefaultDevUrl);
        if (dev && !string.IsNullOrWhiteSpace(devUrlRaw))
        {
            var candidate = devUrlRaw.Trim();
            if (Uri.TryCreate(candidate, UriKind.Absolute, out var parsed) &&
                (parsed.Scheme == Uri.UriSchemeHttp || parsed.Scheme == Uri.UriSchemeHttps) &&
                !string.IsNullOrEmpty(parsed.Host))
            {
                devUri = parsed;
            }
            else
            {
                HostLog.Warn($"Invalid --dev-url value '{candidate}'; falling back to {DefaultDevUrl}");
            }
        }

        return new CliOptions { Dev = dev, DevUrl = devUri, RawPaths = rawPaths };
    }

    /// <summary>Resolve the raw path args to existing, deduplicated full paths.</summary>
    public IReadOnlyList<InitialPathInfo> ResolveInitialPaths()
    {
        var result = new List<InitialPathInfo>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var raw in RawPaths)
        {
            string full;
            try
            {
                if (string.IsNullOrWhiteSpace(raw) || !Path.IsPathFullyQualified(raw.Trim()))
                {
                    // Relative paths are allowed on the command line: resolve against the working directory.
                    full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(raw.Trim(), Environment.CurrentDirectory));
                }
                else
                {
                    full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(raw.Trim()));
                }
            }
            catch
            {
                continue;
            }

            bool isDirectory;
            try
            {
                isDirectory = Directory.Exists(full);
                if (!isDirectory && !File.Exists(full)) continue;
            }
            catch
            {
                continue;
            }
            if (!seen.Add(full)) continue;
            result.Add(new InitialPathInfo { Path = full, IsDirectory = isDirectory });
        }
        return result;
    }
}
