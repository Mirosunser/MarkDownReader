using System.Globalization;
using System.IO;
using System.Text;
using Microsoft.Web.WebView2.Core;

namespace MarkDownReader.Host.Services;

internal enum WallpaperRangeKind
{
    Full,
    Partial,
    Unsatisfiable,
}

/// <summary>Planned response for one wallpaper request: full 200, partial 206 or 416.</summary>
internal readonly record struct WallpaperRangePlan(WallpaperRangeKind Kind, long Start, long End, long Total)
{
    public int StatusCode => Kind switch
    {
        WallpaperRangeKind.Full => 200,
        WallpaperRangeKind.Partial => 206,
        _ => 416,
    };

    public string ReasonPhrase => Kind switch
    {
        WallpaperRangeKind.Full => "OK",
        WallpaperRangeKind.Partial => "Partial Content",
        _ => "Range Not Satisfiable",
    };

    public long ContentLength => Kind switch
    {
        WallpaperRangeKind.Full => Total,
        WallpaperRangeKind.Partial => End - Start + 1,
        _ => 0,
    };
}

/// <summary>
/// Single-range HTTP byte-range planning for local media ("Range: bytes=start-end|start-|-suffix").
/// Multiple ranges are valid HTTP but unnecessary for local playback; per RFC 9110 the server may
/// ignore Range, so they fall back to the full 200 representation.
/// </summary>
internal static class WallpaperRange
{
    public static WallpaperRangePlan Plan(string? rangeHeader, long total)
    {
        if (total < 0) total = 0;
        if (string.IsNullOrWhiteSpace(rangeHeader))
        {
            return new WallpaperRangePlan(WallpaperRangeKind.Full, 0, total - 1, total);
        }

        var header = rangeHeader.Trim();
        const string prefix = "bytes=";
        if (!header.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
        {
            return Unsatisfiable(total);
        }

        var spec = header.Substring(prefix.Length).Trim();
        if (spec.Length == 0) return Unsatisfiable(total);
        if (spec.IndexOf(',') >= 0)
        {
            return new WallpaperRangePlan(WallpaperRangeKind.Full, 0, total - 1, total);
        }

        var dash = spec.IndexOf('-');
        if (dash < 0 || spec.IndexOf('-', dash + 1) >= 0) return Unsatisfiable(total);

        var startText = spec.Substring(0, dash).Trim();
        var endText = spec.Substring(dash + 1).Trim();

        if (startText.Length == 0)
        {
            // Suffix range "-N": the last N bytes of the representation.
            if (endText.Length == 0 || !TryParseNonNegative(endText, out var suffix) || suffix <= 0)
            {
                return Unsatisfiable(total);
            }
            if (total == 0) return Unsatisfiable(total);
            var suffixStart = suffix >= total ? 0 : total - suffix;
            return new WallpaperRangePlan(WallpaperRangeKind.Partial, suffixStart, total - 1, total);
        }

        if (!TryParseNonNegative(startText, out var start)) return Unsatisfiable(total);
        if (total == 0 || start >= total) return Unsatisfiable(total);

        long end;
        if (endText.Length == 0)
        {
            end = total - 1;
        }
        else if (!TryParseNonNegative(endText, out end) || end < start)
        {
            return Unsatisfiable(total);
        }
        if (end >= total) end = total - 1;

        return new WallpaperRangePlan(WallpaperRangeKind.Partial, start, end, total);
    }

    public static string BuildHeaders(string contentType, WallpaperRangePlan plan)
    {
        var headers = new StringBuilder();
        headers.Append("Content-Type: ").Append(contentType).Append("\r\n");
        headers.Append("X-Content-Type-Options: nosniff\r\n");
        headers.Append("Cache-Control: no-cache\r\n");
        headers.Append("Accept-Ranges: bytes\r\n");
        if (plan.Kind == WallpaperRangeKind.Partial)
        {
            headers.Append("Content-Range: bytes ").Append(plan.Start).Append('-').Append(plan.End).Append('/').Append(plan.Total).Append("\r\n");
        }
        else if (plan.Kind == WallpaperRangeKind.Unsatisfiable)
        {
            headers.Append("Content-Range: bytes */").Append(plan.Total).Append("\r\n");
        }
        headers.Append("Content-Length: ").Append(plan.ContentLength).Append("\r\n");
        return headers.ToString();
    }

    private static WallpaperRangePlan Unsatisfiable(long total)
    {
        return new WallpaperRangePlan(WallpaperRangeKind.Unsatisfiable, 0, 0, total);
    }

    private static bool TryParseNonNegative(string text, out long value)
    {
        value = 0;
        if (text.Length == 0 || text.Length > 19) return false;
        foreach (var c in text)
        {
            if (c < '0' || c > '9') return false;
        }
        return long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out value);
    }
}

/// <summary>
/// Secure local media proxy. Intercepts
/// https://local-media.invalid/?path=&lt;encodeURIComponent(absPath)&gt; (workspace-scoped images) and
/// https://local-media.invalid/wallpaper?id=&lt;id&gt; (manifest-managed wallpapers, resolved only
/// through <see cref="WallpaperService.TryResolveWallpaperPath"/>).
/// Wallpaper responses support a single HTTP byte Range for smooth local video playback.
/// </summary>
public sealed class LocalMediaHandler : IDisposable
{
    public const string HostName = "local-media.invalid";
    private const string FilterPattern = "https://local-media.invalid/*";
    private const string WallpaperPath = "/wallpaper";

    private static readonly Dictionary<string, string> ContentTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".png"] = "image/png",
        [".jpg"] = "image/jpeg",
        [".jpeg"] = "image/jpeg",
        [".gif"] = "image/gif",
        [".svg"] = "image/svg+xml",
        [".webp"] = "image/webp",
        [".bmp"] = "image/bmp",
        [".ico"] = "image/x-icon",
    };

    private readonly CoreWebView2 _core;
    private readonly WorkspacePolicy _policy;
    private readonly WallpaperService _wallpapers;
    private bool _attached;
    private bool _disposed;

    public LocalMediaHandler(CoreWebView2 core, WorkspacePolicy policy, WallpaperService wallpapers)
    {
        _core = core ?? throw new ArgumentNullException(nameof(core));
        _policy = policy ?? throw new ArgumentNullException(nameof(policy));
        _wallpapers = wallpapers ?? throw new ArgumentNullException(nameof(wallpapers));
    }

    /// <summary>Register the WebResourceRequested filter + handler. Must be called on the UI thread.</summary>
    public void Attach()
    {
        if (_attached || _disposed) return;
        _core.AddWebResourceRequestedFilter(FilterPattern, CoreWebView2WebResourceContext.All);
        _core.WebResourceRequested += OnWebResourceRequested;
        _attached = true;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (!_attached) return;
        try
        {
            _core.WebResourceRequested -= OnWebResourceRequested;
        }
        catch
        {
            // CoreWebView2 may already be gone when the window closes.
        }
        try
        {
            _core.RemoveWebResourceRequestedFilter(FilterPattern, CoreWebView2WebResourceContext.All);
        }
        catch
        {
            // ignore
        }
        _attached = false;
    }

    private void OnWebResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        // Never let an exception escape into WebView2's event dispatch.
        try
        {
            if (!Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var uri)) return;
            if (!uri.Scheme.Equals(Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) ||
                !uri.Host.Equals(HostName, StringComparison.OrdinalIgnoreCase))
            {
                return;
            }

            if (!string.Equals(e.Request.Method, "GET", StringComparison.OrdinalIgnoreCase))
            {
                RespondError(e, 405, "Method Not Allowed", "只允许 GET 请求。");
                return;
            }

            HandleMediaRequest(e, uri);
        }
        catch (Exception ex)
        {
            HostLog.Warn("LocalMediaHandler unexpected failure: " + ex.Message);
            try { RespondError(e, 500, "Internal Server Error", "媒体代理发生内部错误。"); } catch { /* ignore */ }
        }
    }

    private void HandleMediaRequest(CoreWebView2WebResourceRequestedEventArgs e, Uri uri)
    {
        // Wallpapers live in their own allow-list (the manifest) and never go through WorkspacePolicy.
        if (string.Equals(uri.AbsolutePath, WallpaperPath, StringComparison.OrdinalIgnoreCase))
        {
            HandleWallpaperRequest(e, uri);
            return;
        }

        var encodedPath = ExtractQueryParameter(uri.Query, "path");
        if (string.IsNullOrEmpty(encodedPath))
        {
            RespondError(e, 403, "Forbidden", "缺少 path 参数。");
            return;
        }

        string decoded;
        try
        {
            decoded = Uri.UnescapeDataString(encodedPath);
        }
        catch
        {
            RespondError(e, 403, "Forbidden", "path 参数编码无效。");
            return;
        }

        if (string.IsNullOrWhiteSpace(decoded) || decoded.IndexOf('\0') >= 0)
        {
            RespondError(e, 403, "Forbidden", "path 参数无效。");
            return;
        }

        string full;
        try
        {
            if (!Path.IsPathFullyQualified(decoded))
            {
                RespondError(e, 403, "Forbidden", "只允许绝对路径。");
                return;
            }
            full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(decoded));
        }
        catch
        {
            RespondError(e, 403, "Forbidden", "path 参数无效。");
            return;
        }

        var extension = Path.GetExtension(full);
        if (string.IsNullOrEmpty(extension) || !FsUtil.ImageExtensions.Contains(extension))
        {
            RespondError(e, 415, "Unsupported Media Type", "只允许读取图片文件（png/jpg/jpeg/gif/svg/webp/bmp/ico）。");
            return;
        }

        // Lexical scope + symlink/junction-aware resolved scope.
        if (!_policy.IsAllowedResolved(full))
        {
            RespondError(e, 403, "Forbidden", "该图片不在已打开的工作区范围内，已拒绝访问。");
            return;
        }

        // Read through the resolved final target (never follow a link that escaped the policy).
        string target;
        try { target = FsUtil.ResolveFinalPath(full); }
        catch { target = full; }
        if (!_policy.IsAllowedResolved(target))
        {
            RespondError(e, 403, "Forbidden", "该图片不在已打开的工作区范围内，已拒绝访问。");
            return;
        }

        if (Directory.Exists(target))
        {
            RespondError(e, 404, "Not Found", "图片不存在。");
            return;
        }

        byte[] bytes;
        try
        {
            bytes = File.ReadAllBytes(target);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            RespondError(e, 404, "Not Found", "图片不存在。");
            return;
        }
        catch (UnauthorizedAccessException)
        {
            RespondError(e, 403, "Forbidden", "没有权限读取该图片。");
            return;
        }
        catch (IOException ex)
        {
            HostLog.Warn($"Local media read failed: {ex.Message}");
            RespondError(e, 500, "Internal Server Error", "读取图片失败。");
            return;
        }

        if (!ContentTypes.TryGetValue(extension, out var contentType))
        {
            RespondError(e, 415, "Unsupported Media Type", "不支持的图片类型。");
            return;
        }

        var headers = new StringBuilder();
        headers.Append("Content-Type: ").Append(contentType).Append("\r\n");
        headers.Append("X-Content-Type-Options: nosniff\r\n");
        headers.Append("Cache-Control: no-cache\r\n");
        headers.Append("Content-Length: ").Append(bytes.Length).Append("\r\n");
        if (extension.Equals(".svg", StringComparison.OrdinalIgnoreCase))
        {
            // SVG can carry active content; lock it down when served same-origin-ish.
            headers.Append("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox\r\n");
        }

        try
        {
            var stream = new MemoryStream(bytes, writable: false);
            e.Response = _core.Environment.CreateWebResourceResponse(stream, 200, "OK", headers.ToString());
        }
        catch (Exception ex)
        {
            HostLog.Warn("Failed to create media response: " + ex.Message);
        }
    }

    // ================================================================== wallpapers

    /// <summary>
    /// Serve https://local-media.invalid/wallpaper?id=&lt;id&gt;. The id is resolved exclusively through
    /// <see cref="WallpaperService.TryResolveWallpaperPath"/>; no path from the query is ever opened.
    /// </summary>
    private void HandleWallpaperRequest(CoreWebView2WebResourceRequestedEventArgs e, Uri uri)
    {
        var rawId = ExtractQueryParameter(uri.Query, "id");
        if (string.IsNullOrWhiteSpace(rawId))
        {
            RespondError(e, 404, "Not Found", "壁纸不存在。");
            return;
        }

        string id;
        try
        {
            id = Uri.UnescapeDataString(rawId);
        }
        catch
        {
            RespondError(e, 404, "Not Found", "壁纸不存在。");
            return;
        }

        if (string.IsNullOrWhiteSpace(id) || id.IndexOf('\0') >= 0 || id.Length > 128)
        {
            RespondError(e, 404, "Not Found", "壁纸不存在。");
            return;
        }

        if (!_wallpapers.TryResolveWallpaperPath(id, out var fullPath, out var contentType))
        {
            RespondError(e, 404, "Not Found", "壁纸不存在或已被删除。");
            return;
        }

        // Defense in depth: the manifest resolution already verified this; check the folder again.
        try
        {
            var wallpapersDirectory = FsUtil.NormalizeFullPath(_wallpapers.WallpapersDirectory);
            var finalTarget = FsUtil.ResolveFinalPath(fullPath);
            if (!FsUtil.IsSameOrInside(wallpapersDirectory, finalTarget))
            {
                RespondError(e, 404, "Not Found", "壁纸不存在。");
                return;
            }
            fullPath = finalTarget;
        }
        catch
        {
            RespondError(e, 404, "Not Found", "壁纸不存在。");
            return;
        }

        FileStream? stream = null;
        try
        {
            // FileShare.Delete lets the user delete a wallpaper while the <video> element still reads it.
            stream = new FileStream(
                fullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete,
                81920, FileOptions.SequentialScan);
            var total = stream.Length;

            var rangeHeader = TryGetRequestHeader(e.Request.Headers, "Range");
            var plan = WallpaperRange.Plan(rangeHeader, total);
            var effectiveContentType = plan.Kind == WallpaperRangeKind.Unsatisfiable ? "text/plain; charset=utf-8" : contentType;
            var headers = WallpaperRange.BuildHeaders(effectiveContentType, plan);

            if (plan.Kind == WallpaperRangeKind.Unsatisfiable)
            {
                // 416: Content-Range: bytes */total, zero-length body.
                stream.Dispose();
                stream = null;
                var empty = new MemoryStream(Array.Empty<byte>(), writable: false);
                e.Response = _core.Environment.CreateWebResourceResponse(empty, plan.StatusCode, plan.ReasonPhrase, headers);
                return;
            }

            var body = new BoundedReadStream(stream, plan.Start, plan.ContentLength);
            stream = null; // the response body owns the file handle now
            try
            {
                e.Response = _core.Environment.CreateWebResourceResponse(body, plan.StatusCode, plan.ReasonPhrase, headers);
            }
            catch
            {
                body.Dispose();
                throw;
            }
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            RespondError(e, 404, "Not Found", "壁纸不存在或已被删除。");
        }
        catch (UnauthorizedAccessException)
        {
            RespondError(e, 403, "Forbidden", "没有权限读取该壁纸。");
        }
        catch (IOException ex)
        {
            HostLog.Warn("Wallpaper read failed: " + ex.Message);
            RespondError(e, 500, "Internal Server Error", "读取壁纸失败。");
        }
        catch (Exception ex)
        {
            HostLog.Warn("Wallpaper response failed: " + ex.Message);
            try { RespondError(e, 500, "Internal Server Error", "读取壁纸失败。"); } catch { /* ignore */ }
        }
        finally
        {
            stream?.Dispose();
        }
    }

    private static string? TryGetRequestHeader(CoreWebView2HttpRequestHeaders headers, string name)
    {
        try
        {
            if (!headers.Contains(name)) return null;
            return headers.GetHeader(name);
        }
        catch
        {
            // A missing header must behave like "no Range", never fail the response.
            return null;
        }
    }

    /// <summary>
    /// Read-only seekable view over a FileStream limited to [start, start + length). The response
    /// exposes exactly the requested bytes while the file stays on disk (no full-file buffering).
    /// </summary>
    private sealed class BoundedReadStream : Stream
    {
        private readonly FileStream _inner;
        private readonly long _start;
        private readonly long _length;
        private long _position;

        public BoundedReadStream(FileStream inner, long start, long length)
        {
            _inner = inner ?? throw new ArgumentNullException(nameof(inner));
            if (start < 0 || length < 0 || start > inner.Length || length > inner.Length - start)
            {
                throw new ArgumentOutOfRangeException(nameof(length));
            }
            _start = start;
            _length = length;
            _position = 0;
            _inner.Position = start;
        }

        public override bool CanRead => true;
        public override bool CanSeek => true;
        public override bool CanWrite => false;
        public override long Length => _length;

        public override long Position
        {
            get => _position;
            set
            {
                if (value < 0) throw new ArgumentOutOfRangeException(nameof(value));
                _position = value;
            }
        }

        public override int Read(byte[] buffer, int offset, int count)
        {
            if (buffer is null) throw new ArgumentNullException(nameof(buffer));
            if (offset < 0 || count < 0 || offset > buffer.Length - count) throw new ArgumentOutOfRangeException(nameof(offset));
            if (count == 0) return 0;
            var available = _length - _position;
            if (available <= 0) return 0;
            var want = (int)Math.Min(count, available);
            SyncInnerPosition();
            var read = _inner.Read(buffer, offset, want);
            _position += read;
            return read;
        }

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            if (buffer.Length == 0) return 0;
            var available = _length - _position;
            if (available <= 0) return 0;
            var want = (int)Math.Min(buffer.Length, available);
            SyncInnerPosition();
            var read = await _inner.ReadAsync(buffer.Slice(0, want), cancellationToken).ConfigureAwait(false);
            _position += read;
            return read;
        }

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken)
        {
            return ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();
        }

        public override long Seek(long offset, SeekOrigin origin)
        {
            long target;
            switch (origin)
            {
                case SeekOrigin.Begin: target = offset; break;
                case SeekOrigin.Current: target = _position + offset; break;
                case SeekOrigin.End: target = _length + offset; break;
                default: throw new ArgumentOutOfRangeException(nameof(origin));
            }
            if (target < 0) throw new IOException("Cannot seek before the beginning of the stream.");
            _position = target;
            return _position;
        }

        private void SyncInnerPosition()
        {
            var absolute = _start + _position;
            if (_inner.Position != absolute) _inner.Position = absolute;
        }

        public override void Flush()
        {
        }

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        public override void Write(ReadOnlySpan<byte> buffer) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing) _inner.Dispose();
            base.Dispose(disposing);
        }
    }

    // ================================================================== helpers

    private void RespondError(CoreWebView2WebResourceRequestedEventArgs e, int statusCode, string reason, string message)
    {
        try
        {
            var body = Encoding.UTF8.GetBytes(message);
            var headers = new StringBuilder();
            headers.Append("Content-Type: text/plain; charset=utf-8\r\n");
            headers.Append("X-Content-Type-Options: nosniff\r\n");
            headers.Append("Cache-Control: no-cache\r\n");
            headers.Append("Content-Length: ").Append(body.Length).Append("\r\n");
            var stream = new MemoryStream(body, writable: false);
            e.Response = _core.Environment.CreateWebResourceResponse(stream, statusCode, reason, headers.ToString());
        }
        catch (Exception ex)
        {
            HostLog.Warn($"Failed to create media error response ({statusCode}): {ex.Message}");
        }
    }

    /// <summary>Extract and return the raw (still percent-encoded) value of a named query parameter.</summary>
    private static string? ExtractQueryParameter(string? query, string name)
    {
        if (string.IsNullOrEmpty(query)) return null;
        var text = query.StartsWith('?') ? query.Substring(1) : query;
        foreach (var pair in text.Split('&'))
        {
            if (pair.Length == 0) continue;
            var eq = pair.IndexOf('=');
            var key = eq >= 0 ? pair.Substring(0, eq) : pair;
            if (!key.Equals(name, StringComparison.OrdinalIgnoreCase)) continue;
            if (eq < 0) return null;
            return pair.Substring(eq + 1);
        }
        return null;
    }
}
