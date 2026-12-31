using System.IO;
using System.Reflection;
using System.Text;
using Microsoft.Web.WebView2.Core;

namespace MarkDownReader.Host.Services;

/// <summary>
/// Serves the built frontend from manifest resources embedded in the host assembly. It is used
/// when <c>wwwroot\index.html</c> is missing on disk, so a single copied MarkDownReader.exe (plus
/// its DLLs) starts the complete UI without a web server or a wwwroot folder.
///
/// Lookup only ever touches embedded manifests: traversal paths, absolute paths and unknown
/// names return 404 and nothing is read from the filesystem or the network.
/// </summary>
public sealed class EmbeddedAppHandler
{
    /// <summary>Logical manifest prefix produced by MarkDownReader.Host.csproj.</summary>
    public const string ResourcePrefix = "EmbeddedApp/";
    public const string IndexPath = "index.html";

    private const int StatusOk = 200;
    private const int StatusNotFound = 404;
    private const string NoCacheAndNosniff = "Cache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\n";

    private readonly CoreWebView2Environment _environment;
    private readonly Assembly _assembly;
    private readonly Dictionary<string, string> _manifestByPath;

    public EmbeddedAppHandler(CoreWebView2Environment environment)
        : this(environment, typeof(EmbeddedAppHandler).Assembly)
    {
    }

    public EmbeddedAppHandler(CoreWebView2Environment environment, Assembly assembly)
    {
        _environment = environment ?? throw new ArgumentNullException(nameof(environment));
        _assembly = assembly ?? throw new ArgumentNullException(nameof(assembly));
        _manifestByPath = BuildResourceMap(_assembly.GetManifestResourceNames());
    }

    /// <summary>Number of embedded app files (0 for an unbuilt / empty wwwroot).</summary>
    public int ResourceCount => _manifestByPath.Count;

    public bool HasIndex => _manifestByPath.ContainsKey(IndexPath);

    /// <summary>Normalized relative paths (e.g. "index.html", "assets/index-xxxx.js").</summary>
    public IReadOnlyCollection<string> ResourcePaths => _manifestByPath.Keys;

    /// <summary>
    /// Build the WebView2 response for an https://appassets.example/... request. Never throws; failures
    /// become a 404 response (or null only when WebView2 itself cannot create a response).
    /// </summary>
    public CoreWebView2WebResourceResponse? CreateResponse(Uri? requestUri)
    {
        try
        {
            if (requestUri is null) return CreateNotFoundResponse();
            var normalized = NormalizeRequestPath(DecodePath(requestUri));
            return CreateResponseForPath(normalized);
        }
        catch (Exception ex)
        {
            HostLog.Warn("Embedded app response creation failed: " + ex.Message);
            return TryCreateNotFoundResponse();
        }
    }

    /// <summary>
    /// Build the WebView2 response for an already-normalized relative path (for example
    /// "assets/index-xxxx.js"). Null / unknown paths return 404.
    /// </summary>
    public CoreWebView2WebResourceResponse? CreateResponseForPath(string? normalizedPath)
    {
        try
        {
            if (string.IsNullOrEmpty(normalizedPath) ||
                !_manifestByPath.TryGetValue(normalizedPath, out var manifestName))
            {
                return CreateNotFoundResponse();
            }

            var stream = _assembly.GetManifestResourceStream(manifestName);
            if (stream is null) return CreateNotFoundResponse();

            try
            {
                return _environment.CreateWebResourceResponse(
                    stream, StatusOk, "OK", BuildHeaders(GetContentType(normalizedPath)));
            }
            catch
            {
                // WebView2 did not take ownership of the stream.
                stream.Dispose();
                throw;
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn("Embedded app response creation failed: " + ex.Message);
            return TryCreateNotFoundResponse();
        }
    }

    // ------------------------------------------------------------------ resource catalog

    /// <summary>
    /// Builds the lookup from normalized relative path to the actual manifest resource name.
    /// Handles both "EmbeddedApp/assets\file.js" (MSBuild RecursiveDir backslash) and
    /// "EmbeddedApp/assets/file.js"; unrelated manifest resources (e.g. WPF .g.resources) are
    /// ignored.
    /// </summary>
    public static Dictionary<string, string> BuildResourceMap(IEnumerable<string>? manifestNames)
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (manifestNames is null) return map;
        foreach (var name in manifestNames)
        {
            var relative = ExtractRelativePath(name);
            if (relative is null) continue;
            map.TryAdd(relative, name);
        }
        return map;
    }

    /// <summary>Map a manifest resource name to a normalized "/"-separated relative path.</summary>
    public static string? ExtractRelativePath(string? manifestName)
    {
        if (string.IsNullOrEmpty(manifestName)) return null;

        string rest;
        if (manifestName.StartsWith(ResourcePrefix, StringComparison.Ordinal))
        {
            rest = manifestName[ResourcePrefix.Length..];
        }
        else if (manifestName.StartsWith("EmbeddedApp.", StringComparison.Ordinal))
        {
            // Tolerate a fully dotted logical name if the project ever switches to one.
            rest = manifestName["EmbeddedApp.".Length..];
        }
        else
        {
            return null;
        }

        rest = rest.Replace('\\', '/').Trim('/');
        if (rest.Length == 0) return null;

        // Tolerate the Vite assets folder encoded as dots ("assets.foo.js" -> "assets/foo.js").
        if (!rest.Contains('/') && rest.StartsWith("assets.", StringComparison.OrdinalIgnoreCase))
        {
            rest = "assets/" + rest["assets.".Length..];
        }

        var segments = rest.Split('/');
        foreach (var segment in segments)
        {
            if (segment.Length == 0 || segment == "." || segment == "..") return null;
        }
        return string.Join('/', segments);
    }

    /// <summary>
    /// Normalize the decoded URL path: "/" and "" map to index.html. Traversal ("..", ".",
    /// encoded/backslash variants), control characters and root-relative paths are rejected with
    /// null, which the caller turns into a 404. The returned path is always relative to wwwroot.
    /// </summary>
    public static string? NormalizeRequestPath(string? decodedPath)
    {
        if (string.IsNullOrEmpty(decodedPath)) return IndexPath;

        foreach (var ch in decodedPath)
        {
            if (ch < 0x20 || ch == '\u007f') return null;
        }

        var path = decodedPath.Replace('\\', '/');
        var query = path.IndexOf('?');
        if (query >= 0) path = path[..query];
        var hash = path.IndexOf('#');
        if (hash >= 0) path = path[..hash];

        if (!path.StartsWith('/')) return null;

        var segments = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (segments.Length == 0) return IndexPath;

        var clean = new List<string>(segments.Length);
        foreach (var segment in segments)
        {
            if (segment == ".") continue;
            if (segment == "..") return null;
            // A Windows drive/stream separator has no business in a web asset path.
            if (segment.Contains(':')) return null;
            clean.Add(segment);
        }
        return clean.Count == 0 ? IndexPath : string.Join('/', clean);
    }

    // ------------------------------------------------------------------ content types / headers

    public static string GetContentType(string? path)
    {
        var extension = Path.GetExtension(path ?? string.Empty).ToLowerInvariant();
        return extension switch
        {
            ".html" or ".htm" => "text/html; charset=utf-8",
            ".js" or ".mjs" or ".cjs" => "text/javascript; charset=utf-8",
            ".css" => "text/css; charset=utf-8",
            ".json" or ".map" => "application/json; charset=utf-8",
            ".webmanifest" => "application/manifest+json; charset=utf-8",
            ".svg" => "image/svg+xml; charset=utf-8",
            ".txt" => "text/plain; charset=utf-8",
            ".xml" => "application/xml; charset=utf-8",
            ".woff2" => "font/woff2",
            ".woff" => "font/woff",
            ".ttf" => "font/ttf",
            ".otf" => "font/otf",
            ".eot" => "application/vnd.ms-fontobject",
            ".png" => "image/png",
            ".jpg" or ".jpeg" => "image/jpeg",
            ".gif" => "image/gif",
            ".webp" => "image/webp",
            ".avif" => "image/avif",
            ".bmp" => "image/bmp",
            ".ico" => "image/x-icon",
            ".wasm" => "application/wasm",
            ".mp4" => "video/mp4",
            ".webm" => "video/webm",
            ".mp3" => "audio/mpeg",
            ".wav" => "audio/wav",
            _ => "application/octet-stream",
        };
    }

    private static string BuildHeaders(string contentType) =>
        "Content-Type: " + contentType + "\r\n" + NoCacheAndNosniff;

    // ------------------------------------------------------------------ helpers

    private static string? DecodePath(Uri uri)
    {
        try
        {
            var escaped = uri.AbsolutePath;
            return string.IsNullOrEmpty(escaped) ? "/" : Uri.UnescapeDataString(escaped);
        }
        catch
        {
            return null;
        }
    }

    private CoreWebView2WebResourceResponse CreateNotFoundResponse()
    {
        var body = Encoding.UTF8.GetBytes("Not Found");
        var stream = new MemoryStream(body, writable: false);
        return _environment.CreateWebResourceResponse(
            stream, StatusNotFound, "Not Found", "Content-Type: text/plain; charset=utf-8\r\n" + NoCacheAndNosniff);
    }

    private CoreWebView2WebResourceResponse? TryCreateNotFoundResponse()
    {
        try { return CreateNotFoundResponse(); }
        catch { return null; }
    }
}
