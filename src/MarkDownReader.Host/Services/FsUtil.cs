using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace MarkDownReader.Host.Services;

public sealed record DecodedText(string Content, string Encoding, string Eol);

/// <summary>Shared filesystem / text helpers (encoding, hashing, retries, path comparisons).</summary>
public static class FsUtil
{
    /// <summary>One initial attempt plus up to three retries, 80 ms apart.</summary>
    public const int IoMaxAttempts = 4;
    public const int IoRetryDelayMs = 80;

    public const int MaxSearchHits = 200;
    public const long MaxSearchFileBytes = 5L * 1024 * 1024;
    public const int MaxSnippetLength = 240;

    public static readonly UTF8Encoding Utf8StrictNoBom = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);
    public static readonly UTF8Encoding Utf8LooseNoBom = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: false);

    public static readonly HashSet<string> IgnoredDirNames = new(StringComparer.OrdinalIgnoreCase)
    {
        ".git", "node_modules", "bin", "obj", "dist", ".vs",
        ".next", ".nuxt", ".cache", ".turbo", "__pycache__", ".venv", "target",
    };

    public static readonly HashSet<string> TextExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".md", ".markdown", ".mdx", ".txt",
    };

    public static readonly HashSet<string> ImageExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".bmp", ".ico",
    };

    public static readonly HashSet<string> AllowedEncodings = new(StringComparer.OrdinalIgnoreCase)
    {
        TextEncodings.Utf8, TextEncodings.Utf8Bom, TextEncodings.Gbk,
    };

    public static readonly string EmptySha256 = Sha256Hex(Array.Empty<byte>());

    private static readonly Lazy<Encoding> GbkLoose = new(() =>
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        return Encoding.GetEncoding(936);
    });

    private static readonly Lazy<Encoding> GbkStrict = new(() =>
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        return Encoding.GetEncoding(936, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);
    });

    static FsUtil()
    {
        // Register early so any later Encoding.GetEncoding(936) call works.
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
    }

    // ------------------------------------------------------------------ hashing

    public static string Sha256Hex(byte[] bytes)
    {
        return Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    }

    // ------------------------------------------------------------------ paths

    /// <summary>Full path with a trailing separator removed (drive/UNC roots keep theirs).</summary>
    public static string NormalizeFullPath(string path)
    {
        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
    }

    public static string PathKey(string path)
    {
        return NormalizeFullPath(path).ToLowerInvariant();
    }

    /// <summary>True when candidate is the same path as parent or lives underneath it (separator boundary aware).</summary>
    public static bool IsSameOrInside(string parentFull, string candidateFull)
    {
        if (string.IsNullOrEmpty(parentFull) || string.IsNullOrEmpty(candidateFull)) return false;
        var parent = parentFull.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        var candidate = candidateFull.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        if (parent.Length == 0 || candidate.Length == 0) return false;

        if (candidate.Equals(parent, StringComparison.OrdinalIgnoreCase)) return true;

        // Drive root: parent "C:" (from "C:\") matches candidate "C:\foo" via the "\" prefix check below.
        if (candidate.Length > parent.Length &&
            candidate[parent.Length] == Path.DirectorySeparatorChar &&
            candidate.StartsWith(parent, StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }
        return false;
    }

    /// <summary>Returns the suffix of candidate after parent (including the leading separator), or "".</summary>
    public static string RelativeSuffix(string parentFull, string candidateFull)
    {
        var parent = parentFull.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        if (candidateFull.Length > parent.Length &&
            candidateFull.StartsWith(parent, StringComparison.OrdinalIgnoreCase))
        {
            return candidateFull.Substring(parent.Length);
        }
        return string.Empty;
    }

    public static bool IsTextFile(string path)
    {
        return TextExtensions.Contains(Path.GetExtension(path));
    }

    /// <summary>Leaf-name suffixes used by common atomic-save and editor temp files.</summary>
    private static readonly string[] TempFileSuffixes =
    {
        ".tmp", ".part", ".partial", ".crdownload", ".swp", ".swo", "~", ".bak",
    };

    /// <summary>
    /// True when the leaf name looks like a temporary / in-progress write: common atomic-save
    /// suffixes (.tmp, .part, .partial, .crdownload, .swp, .swo, ~, .bak), a ".tmp." infix
    /// (e.g. "doc.md.tmp.12345"), our own ".mdr-tmp-" names, or editor lock / owner-file
    /// prefixes (".#", "~$"). The existing ".tmp" suffix behaviour is preserved, which also
    /// covers every temp name this app writes itself (.mdr-{guid}.tmp, .mdr-rename-{guid}.tmp).
    /// </summary>
    public static bool IsTempName(string name)
    {
        if (string.IsNullOrEmpty(name)) return false;

        foreach (var suffix in TempFileSuffixes)
        {
            if (name.EndsWith(suffix, StringComparison.OrdinalIgnoreCase)) return true;
        }
        if (name.Contains(".tmp.", StringComparison.OrdinalIgnoreCase)) return true;
        if (name.Contains(".mdr-tmp-", StringComparison.OrdinalIgnoreCase)) return true;
        if (name.StartsWith(".#", StringComparison.Ordinal)) return true;
        if (name.StartsWith("~$", StringComparison.Ordinal)) return true;
        return false;
    }

    /// <summary>True when the path is inside (or is) one of the always-ignored directories below root.</summary>
    public static bool IsInIgnoredDirectory(string rootFull, string candidateFull)
    {
        string relative;
        try
        {
            relative = Path.GetRelativePath(rootFull, candidateFull);
        }
        catch
        {
            return true;
        }
        if (string.IsNullOrEmpty(relative) || relative == ".") return false;
        if (relative == ".." || relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal) ||
            relative.StartsWith(".." + Path.AltDirectorySeparatorChar, StringComparison.Ordinal) ||
            Path.IsPathRooted(relative))
        {
            return true; // outside the watched root: treat as ignorable
        }
        foreach (var segment in relative.Split(new[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries))
        {
            if (IgnoredDirNames.Contains(segment)) return true;
        }
        return false;
    }

    /// <summary>Resolve symlinks / junctions component by component and return the final target path.</summary>
    public static string ResolveFinalPath(string fullPath)
    {
        string original;
        try
        {
            original = Path.TrimEndingDirectorySeparator(Path.GetFullPath(fullPath));
        }
        catch
        {
            return fullPath;
        }

        var current = original;
        for (var depth = 0; depth < 16; depth++)
        {
            try
            {
                var root = Path.GetPathRoot(current);
                if (string.IsNullOrEmpty(root))
                {
                    return current;
                }
                var segments = current.Substring(root.Length).Split(new[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries);
                var cur = root;
                string? redirected = null;
                for (var i = 0; i < segments.Length; i++)
                {
                    var next = Path.Combine(cur, segments[i]);
                    FileSystemInfo info;
                    if (Directory.Exists(next)) info = new DirectoryInfo(next);
                    else if (File.Exists(next)) info = new FileInfo(next);
                    else
                    {
                        // The remainder does not exist yet; just append it lexically.
                        for (var j = i + 1; j < segments.Length; j++) next = Path.Combine(next, segments[j]);
                        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(next));
                    }

                    FileAttributes attributes;
                    try { attributes = info.Attributes; }
                    catch { return original; }

                    if ((attributes & FileAttributes.ReparsePoint) != 0)
                    {
                        FileSystemInfo? target = null;
                        try { target = info.ResolveLinkTarget(returnFinalTarget: false); }
                        catch { target = null; }

                        if (target != null)
                        {
                            var targetFull = Path.GetFullPath(target.FullName);
                            var parts = new List<string> { targetFull };
                            for (var j = i + 1; j < segments.Length; j++) parts.Add(segments[j]);
                            redirected = Path.Combine(parts.ToArray());
                            break;
                        }
                    }
                    cur = next;
                }

                if (redirected == null)
                {
                    return Path.TrimEndingDirectorySeparator(Path.GetFullPath(cur));
                }
                current = Path.TrimEndingDirectorySeparator(Path.GetFullPath(redirected));
            }
            catch
            {
                return original;
            }
        }

        // Too many link hops: treat as unresolvable.
        return current;
    }

    // ------------------------------------------------------------------ bytes / text

    /// <summary>Read all bytes; retries transient sharing / access failures (1 initial + up to 3 retries, 80 ms apart).</summary>
    public static async Task<byte[]> ReadAllBytesWithRetryAsync(string path, CancellationToken ct = default, int maxAttempts = IoMaxAttempts, int delayMs = IoRetryDelayMs)
    {
        Exception? last = null;
        for (var attempt = 0; attempt < maxAttempts; attempt++)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                await using var stream = new FileStream(
                    path,
                    FileMode.Open,
                    FileAccess.Read,
                    FileShare.ReadWrite | FileShare.Delete,
                    bufferSize: 40960,
                    options: FileOptions.Asynchronous | FileOptions.SequentialScan);
                using var buffer = new MemoryStream(stream.CanSeek ? (int)Math.Min(stream.Length, 16 * 1024 * 1024) : 0);
                await stream.CopyToAsync(buffer, ct).ConfigureAwait(false);
                return buffer.ToArray();
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                last = ex;
                if (attempt < maxAttempts - 1)
                {
                    try { await Task.Delay(delayMs, ct).ConfigureAwait(false); }
                    catch (OperationCanceledException) { throw; }
                }
            }
        }
        throw last ?? new IOException("Unable to read file.");
    }

    /// <summary>Decode raw bytes as UTF-8 BOM / strict UTF-8 / GBK and normalize line endings to LF.</summary>
    public static DecodedText DecodeBytes(byte[] raw)
    {
        string encoding;
        string text;

        if (raw.Length >= 3 && raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF)
        {
            encoding = TextEncodings.Utf8Bom;
            text = Utf8LooseNoBom.GetString(raw, 3, raw.Length - 3);
        }
        else
        {
            try
            {
                text = Utf8StrictNoBom.GetString(raw);
                encoding = TextEncodings.Utf8;
            }
            catch (DecoderFallbackException)
            {
                encoding = TextEncodings.Gbk;
                text = GbkLoose.Value.GetString(raw);
            }
        }

        var eol = text.Contains("\r\n", StringComparison.Ordinal) ? TextEols.Crlf : TextEols.Lf;
        var content = text.Replace("\r\n", "\n", StringComparison.Ordinal);
        return new DecodedText(content, encoding, eol);
    }

    /// <summary>Normalize incoming text to LF, then encode it using the requested encoding and line ending.</summary>
    public static byte[] EncodeForWrite(string content, string encoding, string eol)
    {
        var normalized = content.Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n');
        var body = eol == TextEols.Crlf ? normalized.Replace("\n", "\r\n", StringComparison.Ordinal) : normalized;

        byte[] encoded;
        switch (encoding)
        {
            case TextEncodings.Utf8:
                encoded = EncodeUtf8(body);
                break;
            case TextEncodings.Utf8Bom:
            {
                var payload = EncodeUtf8(body);
                encoded = new byte[payload.Length + 3];
                encoded[0] = 0xEF;
                encoded[1] = 0xBB;
                encoded[2] = 0xBF;
                Buffer.BlockCopy(payload, 0, encoded, 3, payload.Length);
                break;
            }
            case TextEncodings.Gbk:
                try
                {
                    encoded = GbkStrict.Value.GetBytes(body);
                }
                catch (EncoderFallbackException)
                {
                    throw new BridgeException(
                        "ENCODING_ERROR",
                        "当前文件使用 GBK 编码，内容中包含 GBK 无法表示的字符，已取消写入以避免数据丢失。请改用 UTF-8 编码后重试。");
                }
                break;
            default:
                throw new BridgeException("INVALID_PARAMS", $"不支持的编码: {encoding}");
        }
        return encoded;
    }

    private static byte[] EncodeUtf8(string text)
    {
        try
        {
            return Utf8StrictNoBom.GetBytes(text);
        }
        catch (EncoderFallbackException)
        {
            throw new BridgeException("ENCODING_ERROR", "内容中包含无法编码的字符，已取消写入以避免数据丢失。");
        }
    }
}
