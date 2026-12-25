using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;

namespace MarkDownReader.Host.Services;

/// <summary>Kind values stored in the wallpaper manifest and sent over IPC.</summary>
public static class WallpaperKinds
{
    public const string Image = "image";
    public const string Video = "video";
}

/// <summary>One managed wallpaper. Serialized camelCase through <see cref="JsonDefaults.Options"/>.</summary>
public sealed record WallpaperItem
{
    public string Id { get; init; } = string.Empty;
    public string Kind { get; init; } = WallpaperKinds.Image;
    public string Name { get; init; } = string.Empty;
    public string FileName { get; init; } = string.Empty;
    public string Ext { get; init; } = string.Empty;
    public long Size { get; init; }
    public string CreatedAt { get; init; } = string.Empty;
    public string? PosterFileName { get; init; }
}

/// <summary>
/// Owns imported wallpaper files and %LOCALAPPDATA%\MarkDownReader\wallpapers\manifest.json.
/// Only files picked through the native dialog reach the Import methods; the renderer itself can
/// only list, delete by manifest id and read through the local-media handler.
/// </summary>
public sealed class WallpaperService
{
    public const long MaxImageBytes = 20L * 1024 * 1024;
    public const long MaxVideoBytes = 200L * 1024 * 1024;
    public const int MaxVideoCount = 3;
    public const string ManifestFileName = "manifest.json";

    private static readonly HashSet<string> ImageExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp",
    };

    private static readonly HashSet<string> VideoExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mp4", ".webm", ".mov",
    };

    private static readonly Dictionary<string, string> ImageContentTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".png"] = "image/png",
        [".jpg"] = "image/jpeg",
        [".jpeg"] = "image/jpeg",
        [".webp"] = "image/webp",
        [".gif"] = "image/gif",
        [".bmp"] = "image/bmp",
    };

    private static readonly Dictionary<string, string> VideoContentTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".mp4"] = "video/mp4",
        [".webm"] = "video/webm",
        [".mov"] = "video/quicktime",
    };

    private static readonly char[] UnsafeFileNameChars = { '\\', '/', ':', '*', '?', '"', '<', '>', '|', '\0' };

    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly string _directory;
    private readonly string _manifestPath;

    /// <summary>
    /// <paramref name="wallpapersDirectory"/> defaults to <see cref="HostPaths.WallpapersDirectory"/>.
    /// The optional override exists so the folder and manifest can be isolated in tests.
    /// </summary>
    public WallpaperService(string? wallpapersDirectory = null)
    {
        var directory = string.IsNullOrWhiteSpace(wallpapersDirectory) ? HostPaths.WallpapersDirectory : wallpapersDirectory;
        _directory = FsUtil.NormalizeFullPath(directory);
        _manifestPath = Path.Combine(_directory, ManifestFileName);
    }

    /// <summary>Absolute directory that owns every managed wallpaper file (no trailing separator).</summary>
    public string WallpapersDirectory => _directory;

    /// <summary>Absolute path of the persisted manifest.</summary>
    public string ManifestPath => _manifestPath;

    // ================================================================== public contract

    /// <summary>Manifest entries whose stored file still resolves safely inside the wallpaper folder.</summary>
    public IReadOnlyList<WallpaperItem> List()
    {
        var result = new List<WallpaperItem>();
        foreach (var item in LoadManifest())
        {
            if (TryResolveItem(item, out _, out _)) result.Add(item);
        }
        return result;
    }

    /// <summary>Import an image picked through the native dialog (absolute path; never supplied by the page).</summary>
    public Task<WallpaperItem> ImportImageAsync(string sourcePath, CancellationToken ct = default)
    {
        return ImportAsync(sourcePath, WallpaperKinds.Image, ct);
    }

    /// <summary>Import a video picked through the native dialog (absolute path; never supplied by the page).</summary>
    public Task<WallpaperItem> ImportVideoAsync(string sourcePath, CancellationToken ct = default)
    {
        return ImportAsync(sourcePath, WallpaperKinds.Video, ct);
    }

    /// <summary>
    /// Delete a wallpaper. The id is looked up in the manifest only (never turned into a path), and
    /// both lexical and symlink-resolved paths must stay inside the wallpaper directory.
    /// Returns true when an entry was removed; false when the id is not in the manifest.
    /// </summary>
    public bool Delete(string id)
    {
        if (!IsSafeId(id))
        {
            throw new BridgeException("INVALID_PARAMS", "壁纸 ID 无效。");
        }

        _gate.Wait();
        try
        {
            var manifest = LoadManifest();
            var index = manifest.FindIndex(item => string.Equals(item.Id, id, StringComparison.OrdinalIgnoreCase));
            if (index < 0) return false;

            var item = manifest[index];

            // Payload: only a simple manifest-listed file name inside the wallpaper folder is ever deleted.
            if (TryResolveStoredFile(item.FileName, out var payloadFull))
            {
                DeleteFileIfExists(payloadFull);
            }

            // Optional poster: same containment rules, image extensions only, never the payload itself.
            if (!string.IsNullOrEmpty(item.PosterFileName) &&
                IsSafePosterFileName(item.PosterFileName) &&
                TryResolveStoredFile(item.PosterFileName, out var posterFull) &&
                !string.Equals(posterFull, payloadFull, StringComparison.OrdinalIgnoreCase))
            {
                DeleteFileIfExists(posterFull);
            }

            manifest.RemoveAt(index);
            SaveManifest(manifest);
            HostLog.Info($"Wallpaper deleted: id={item.Id}.");
            return true;
        }
        finally
        {
            _gate.Release();
        }
    }

    /// <summary>
    /// Resolve an id to a readable file inside the wallpaper folder. Unknown / malformed ids, entries
    /// escaping the folder (lexically or through a link), and missing payloads all return false.
    /// </summary>
    public bool TryResolveWallpaperPath(string id, out string fullPath, out string contentType)
    {
        fullPath = string.Empty;
        contentType = string.Empty;
        if (!IsSafeId(id)) return false;

        try
        {
            foreach (var item in LoadManifest())
            {
                if (!string.Equals(item.Id, id, StringComparison.OrdinalIgnoreCase)) continue;
                return TryResolveItem(item, out fullPath, out contentType);
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn("Failed to resolve wallpaper path: " + ex.Message);
        }
        return false;
    }

    // ================================================================== import

    private async Task<WallpaperItem> ImportAsync(string sourcePath, string kind, CancellationToken ct)
    {
        var isImage = kind == WallpaperKinds.Image;
        var allowedExtensions = isImage ? ImageExtensions : VideoExtensions;
        var maxBytes = isImage ? MaxImageBytes : MaxVideoBytes;
        var typeLabel = isImage ? "图片壁纸" : "视频壁纸";
        var allowedLabel = isImage ? "png / jpg / jpeg / webp / gif / bmp" : "mp4 / webm / mov";
        var limitLabel = isImage ? "20 MB" : "200 MB";

        string sourceFull;
        try
        {
            if (string.IsNullOrWhiteSpace(sourcePath) || sourcePath.IndexOf('\0') >= 0)
            {
                throw new BridgeException("INVALID_PARAMS", "未选择要导入的壁纸文件。");
            }
            var trimmed = sourcePath.Trim();
            if (!Path.IsPathFullyQualified(trimmed))
            {
                throw new BridgeException("INVALID_PARAMS", "壁纸源文件必须使用绝对路径。");
            }
            sourceFull = Path.TrimEndingDirectorySeparator(Path.GetFullPath(trimmed));
        }
        catch (BridgeException)
        {
            throw;
        }
        catch (Exception ex) when (ex is ArgumentException or NotSupportedException or PathTooLongException or System.Security.SecurityException)
        {
            throw new BridgeException("INVALID_PARAMS", "壁纸源文件路径无效。", ex);
        }

        var ext = Path.GetExtension(sourceFull).ToLowerInvariant();
        if (string.IsNullOrEmpty(ext) || !allowedExtensions.Contains(ext))
        {
            throw new BridgeException("UNSUPPORTED_TYPE", $"{typeLabel}仅支持 {allowedLabel} 格式，已拒绝导入。");
        }

        long sourceSize;
        try
        {
            var info = new FileInfo(sourceFull);
            if (!info.Exists)
            {
                throw new BridgeException("NOT_FOUND", "所选壁纸文件不存在或已被移动。");
            }
            if ((info.Attributes & FileAttributes.Directory) != 0)
            {
                throw new BridgeException("INVALID_PARAMS", "所选路径不是文件。");
            }
            sourceSize = info.Length;
        }
        catch (BridgeException)
        {
            throw;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException or ArgumentException or NotSupportedException)
        {
            throw new BridgeException("IO_ERROR", "无法读取所选壁纸文件：" + ex.Message, ex);
        }

        if (sourceSize > maxBytes)
        {
            throw new BridgeException("FILE_TOO_LARGE", $"{typeLabel}大小不能超过 {limitLabel}（当前 {FormatMegabytes(sourceSize)}）。");
        }

        await _gate.WaitAsync(ct).ConfigureAwait(false);
        string? targetFull = null;
        var committed = false;
        try
        {
            var manifest = LoadManifest();
            if (!isImage)
            {
                var existingVideos = 0;
                foreach (var candidate in manifest)
                {
                    if (candidate.Kind != WallpaperKinds.Video) continue;
                    if (TryResolveItem(candidate, out _, out _)) existingVideos++;
                }
                if (existingVideos >= MaxVideoCount)
                {
                    throw new BridgeException("VIDEO_LIMIT", $"视频壁纸最多只能保留 {MaxVideoCount} 个，请先删除一个后再导入。");
                }
            }

            var id = Guid.NewGuid().ToString("N");
            var fileName = id + ext;
            targetFull = Path.GetFullPath(Path.Combine(_directory, fileName));
            if (!FsUtil.IsSameOrInside(_directory, targetFull) ||
                !string.Equals(Path.GetDirectoryName(targetFull), _directory, StringComparison.OrdinalIgnoreCase))
            {
                targetFull = null;
                throw new BridgeException("INVALID_PATH", "壁纸保存路径无效，已取消导入。");
            }

            Directory.CreateDirectory(_directory);

            long copied;
            try
            {
                await using var source = new FileStream(
                    sourceFull, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete,
                    81920, FileOptions.Asynchronous | FileOptions.SequentialScan);
                await using var destination = new FileStream(
                    targetFull, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                    81920, FileOptions.Asynchronous);
                var tooLarge = new BridgeException("FILE_TOO_LARGE", $"{typeLabel}大小不能超过 {limitLabel}，已取消导入。");
                copied = await CopyWithLimitAsync(source, destination, maxBytes, tooLarge, ct).ConfigureAwait(false);
                await destination.FlushAsync(ct).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not BridgeException && ex is not OperationCanceledException)
            {
                throw new BridgeException("IO_ERROR", "复制壁纸文件失败：" + ex.Message, ex);
            }

            var storedSize = new FileInfo(targetFull).Length;
            if (copied > maxBytes || storedSize > maxBytes || storedSize != copied)
            {
                throw new BridgeException("IO_ERROR", "壁纸文件复制校验失败，已取消导入。");
            }

            var item = new WallpaperItem
            {
                Id = id,
                Kind = kind,
                Name = BuildDisplayName(sourceFull, kind),
                FileName = fileName,
                Ext = ext,
                Size = storedSize,
                CreatedAt = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture),
                PosterFileName = null,
            };

            manifest.Add(item);
            try
            {
                SaveManifest(manifest);
            }
            catch
            {
                TryDeleteFileQuietly(targetFull);
                targetFull = null;
                throw;
            }

            targetFull = null;
            committed = true;
            HostLog.Info($"Wallpaper imported: kind={kind}, id={id}, size={storedSize}.");
            return item;
        }
        finally
        {
            _gate.Release();
            if (!committed && targetFull != null) TryDeleteFileQuietly(targetFull);
        }
    }

    private static async Task<long> CopyWithLimitAsync(Stream source, Stream destination, long maxBytes, BridgeException tooLarge, CancellationToken ct)
    {
        var buffer = new byte[81920];
        long total = 0;
        while (true)
        {
            ct.ThrowIfCancellationRequested();
            var read = await source.ReadAsync(buffer.AsMemory(0, buffer.Length), ct).ConfigureAwait(false);
            if (read == 0) break;
            total += read;
            if (total > maxBytes) throw tooLarge;
            await destination.WriteAsync(buffer.AsMemory(0, read), ct).ConfigureAwait(false);
        }
        return total;
    }

    private static string BuildDisplayName(string sourceFull, string kind)
    {
        string name;
        try { name = Path.GetFileNameWithoutExtension(sourceFull); }
        catch { name = string.Empty; }

        var builder = new StringBuilder(name.Length);
        foreach (var ch in name)
        {
            builder.Append(char.IsControl(ch) ? ' ' : ch);
        }
        name = builder.ToString().Trim();
        if (name.Length == 0) name = kind == WallpaperKinds.Image ? "图片壁纸" : "视频壁纸";
        return name.Length > 160 ? name.Substring(0, 160).TrimEnd() : name;
    }

    private static string FormatMegabytes(long bytes)
    {
        return (bytes / (1024.0 * 1024.0)).ToString("0.##", CultureInfo.InvariantCulture) + " MB";
    }

    // ================================================================== manifest

    /// <summary>Read the manifest, skipping malformed/unsafe entries. Missing or corrupt -> empty.</summary>
    private List<WallpaperItem> LoadManifest()
    {
        var items = new List<WallpaperItem>();
        try
        {
            if (!File.Exists(_manifestPath)) return items;

            // Share delete/write so an atomic replace can happen while a media request reads the list.
            string text;
            using (var stream = new FileStream(_manifestPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var reader = new StreamReader(stream, Encoding.UTF8, detectEncodingFromByteOrderMarks: true))
            {
                text = reader.ReadToEnd();
            }
            if (string.IsNullOrWhiteSpace(text)) return items;

            using var document = JsonDocument.Parse(text, new JsonDocumentOptions
            {
                AllowTrailingCommas = true,
                CommentHandling = JsonCommentHandling.Skip,
            });
            var root = document.RootElement;
            JsonElement array;
            if (root.ValueKind == JsonValueKind.Array)
            {
                array = root;
            }
            else if (root.ValueKind == JsonValueKind.Object &&
                     root.TryGetProperty("items", out var wrapped) && wrapped.ValueKind == JsonValueKind.Array)
            {
                // Tolerate an envelope form on read; the service always writes a plain array.
                array = wrapped;
            }
            else
            {
                HostLog.Warn("Wallpaper manifest root is not an array; treating it as empty.");
                return items;
            }

            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var element in array.EnumerateArray())
            {
                WallpaperItem? item;
                try
                {
                    item = element.Deserialize<WallpaperItem>(JsonDefaults.Options);
                }
                catch (JsonException)
                {
                    continue;
                }
                if (item is null) continue;

                if (item.PosterFileName is not null &&
                    (item.PosterFileName.Length == 0 || !IsSafePosterFileName(item.PosterFileName)))
                {
                    item = item with { PosterFileName = null };
                }

                if (!IsWellFormedItem(item)) continue;
                if (!seen.Add(item.Id)) continue;
                items.Add(item);
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn("Failed to read wallpaper manifest; treating it as empty: " + ex.Message);
            return new List<WallpaperItem>();
        }
        return items;
    }

    /// <summary>Persist the manifest atomically (same-folder temp file + flush + replace).</summary>
    private void SaveManifest(IReadOnlyList<WallpaperItem> items)
    {
        string temp = string.Empty;
        try
        {
            Directory.CreateDirectory(_directory);
            var json = JsonSerializer.Serialize(items, JsonDefaults.StateFileOptions);
            var bytes = FsUtil.Utf8LooseNoBom.GetBytes(json);
            temp = Path.Combine(_directory, $".manifest-{Guid.NewGuid():N}.tmp");
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            {
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, _manifestPath, overwrite: true);
            temp = string.Empty;
        }
        catch (Exception ex) when (ex is not BridgeException)
        {
            throw new BridgeException("IO_ERROR", "保存壁纸清单失败：" + ex.Message, ex);
        }
        finally
        {
            if (temp.Length > 0) TryDeleteFileQuietly(temp);
        }
    }

    // ================================================================== validation / resolution

    private static bool IsWellFormedItem(WallpaperItem? item)
    {
        if (item is null) return false;
        if (!IsSafeId(item.Id)) return false;
        if (item.Kind != WallpaperKinds.Image && item.Kind != WallpaperKinds.Video) return false;
        if (string.IsNullOrWhiteSpace(item.Name) || item.Name.Length > 512) return false;

        var ext = item.Ext;
        if (string.IsNullOrEmpty(ext) || ext.Length > 16 || !string.Equals(ext, ext.ToLowerInvariant(), StringComparison.Ordinal)) return false;
        if (item.Kind == WallpaperKinds.Image ? !ImageExtensions.Contains(ext) : !VideoExtensions.Contains(ext)) return false;

        // We always store "<id><ext>"; anything else in a hand-edited manifest is not trusted.
        if (!string.Equals(item.FileName, item.Id + ext, StringComparison.OrdinalIgnoreCase)) return false;
        if (!IsSimpleFileName(item.FileName)) return false;
        if (item.Size < 0) return false;
        if (string.IsNullOrWhiteSpace(item.CreatedAt) ||
            !DateTimeOffset.TryParse(item.CreatedAt, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out _))
        {
            return false;
        }
        return true;
    }

    private bool TryResolveItem(WallpaperItem item, out string fullPath, out string contentType)
    {
        fullPath = string.Empty;
        contentType = string.Empty;
        if (!IsWellFormedItem(item)) return false;

        var extensions = item.Kind == WallpaperKinds.Image ? ImageExtensions : VideoExtensions;
        if (!TryGetContentType(item.Ext, out var resolvedContentType)) return false;
        if (!TryResolveStoredFile(item.FileName, out var resolved)) return false;

        try
        {
            if (!File.Exists(resolved) || Directory.Exists(resolved)) return false;

            // A link inside the wallpaper folder must not change what kind of file is served either.
            var actualExt = Path.GetExtension(resolved);
            if (!extensions.Contains(actualExt) || !string.Equals(actualExt, item.Ext, StringComparison.OrdinalIgnoreCase)) return false;

            fullPath = resolved;
            contentType = resolvedContentType;
            return true;
        }
        catch
        {
            fullPath = string.Empty;
            contentType = string.Empty;
            return false;
        }
    }

    /// <summary>
    /// Build the path of a manifest file name. The name must be a plain file name, and both the
    /// lexical path and the final symlink/junction-resolved target must stay inside the folder.
    /// </summary>
    private bool TryResolveStoredFile(string? fileName, out string resolvedFullPath)
    {
        resolvedFullPath = string.Empty;
        if (!IsSimpleFileName(fileName)) return false;
        try
        {
            var candidate = Path.GetFullPath(Path.Combine(_directory, fileName!));
            if (!FsUtil.IsSameOrInside(_directory, candidate)) return false;
            var resolved = Path.GetFullPath(FsUtil.ResolveFinalPath(candidate));
            if (!FsUtil.IsSameOrInside(_directory, resolved)) return false;
            resolvedFullPath = resolved;
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static bool TryGetContentType(string? ext, out string contentType)
    {
        if (!string.IsNullOrEmpty(ext))
        {
            if (ImageContentTypes.TryGetValue(ext, out var imageType)) { contentType = imageType; return true; }
            if (VideoContentTypes.TryGetValue(ext, out var videoType)) { contentType = videoType; return true; }
        }
        contentType = string.Empty;
        return false;
    }

    private static bool IsSafeId(string? id)
    {
        if (string.IsNullOrEmpty(id) || id.Length > 64) return false;
        var hasHex = false;
        foreach (var c in id)
        {
            if (c >= '0' && c <= '9') { hasHex = true; continue; }
            if (c >= 'a' && c <= 'f') { hasHex = true; continue; }
            if (c >= 'A' && c <= 'F') { hasHex = true; continue; }
            if (c == '-') continue;
            return false;
        }
        return hasHex;
    }

    private static bool IsSimpleFileName(string? fileName)
    {
        if (string.IsNullOrWhiteSpace(fileName) || fileName.Length > 200) return false;
        if (fileName != fileName.Trim()) return false;
        if (fileName == "." || fileName == "..") return false;
        if (fileName.IndexOfAny(UnsafeFileNameChars) >= 0) return false;
        if (fileName.Contains("..", StringComparison.Ordinal)) return false;
        if (fileName.EndsWith(".", StringComparison.Ordinal) || fileName.EndsWith(" ", StringComparison.Ordinal)) return false;
        try
        {
            return string.Equals(Path.GetFileName(fileName), fileName, StringComparison.Ordinal);
        }
        catch
        {
            return false;
        }
    }

    private static bool IsSafePosterFileName(string? fileName)
    {
        if (!IsSimpleFileName(fileName)) return false;
        try
        {
            return ImageExtensions.Contains(Path.GetExtension(fileName!));
        }
        catch
        {
            return false;
        }
    }

    // ================================================================== small file helpers

    private static void DeleteFileIfExists(string fullPath)
    {
        try
        {
            if (File.Exists(fullPath)) File.Delete(fullPath);
        }
        catch (DirectoryNotFoundException)
        {
            // Already gone.
        }
        catch (FileNotFoundException)
        {
            // Already gone.
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            throw new BridgeException("IO_ERROR", "删除壁纸文件失败：" + ex.Message, ex);
        }
    }

    private static void TryDeleteFileQuietly(string fullPath)
    {
        try
        {
            if (File.Exists(fullPath)) File.Delete(fullPath);
        }
        catch
        {
            // Best-effort cleanup only.
        }
    }
}
