using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using Microsoft.VisualBasic.FileIO;

namespace MarkDownReader.Host.Services;

/// <summary>
/// All filesystem operations exposed to the frontend. Every public method runs its work on the
/// thread pool (or inside Task.Run) and authorizes paths through <see cref="WorkspacePolicy"/>.
/// </summary>
public sealed class FileService
{
    private readonly WorkspacePolicy _policy;
    private readonly WatcherService _watcher;
    private readonly SemaphoreSlim _mutationGate = new(1, 1);

    public FileService(WorkspacePolicy policy, WatcherService watcher)
    {
        _policy = policy ?? throw new ArgumentNullException(nameof(policy));
        _watcher = watcher ?? throw new ArgumentNullException(nameof(watcher));
    }

    // ================================================================== classifyPaths

    /// <summary>Normalize/classify raw paths for drag &amp; drop and app.classifyPaths.</summary>
    public static IReadOnlyList<ClassifiedPathInfo> ClassifyPaths(IEnumerable<string>? paths)
    {
        var result = new List<ClassifiedPathInfo>();
        if (paths == null) return result;
        foreach (var raw in paths)
        {
            if (string.IsNullOrWhiteSpace(raw)) continue;
            var text = raw.Trim();
            string full;
            try
            {
                full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(text));
            }
            catch
            {
                full = text;
            }

            var exists = false;
            var isDirectory = false;
            try
            {
                var attrs = File.GetAttributes(full);
                exists = true;
                isDirectory = (attrs & FileAttributes.Directory) != 0;
            }
            catch
            {
                exists = false;
                isDirectory = false;
            }

            result.Add(new ClassifiedPathInfo { Path = full, IsDirectory = isDirectory, Exists = exists });
        }
        return result;
    }

    // ================================================================== listTree

    public Task<FileNode> ListTreeAsync(string rootPath, bool onlyMarkdown, CancellationToken ct = default)
    {
        return Task.Run(() =>
        {
            var rootFull = _policy.EnsureAllowed(rootPath);
            RequireDirectory(rootFull, "根目录");
            return BuildTreeRoot(rootFull, onlyMarkdown, ct);
        }, ct);
    }

    private static FileNode BuildTreeRoot(string rootFull, bool onlyMarkdown, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var children = BuildDirectoryChildren(rootFull, onlyMarkdown, ct);
        return new FileNode
        {
            Name = GetDirectoryDisplayName(rootFull),
            Path = rootFull,
            IsDirectory = true,
            Children = children,
            Size = null,
            MtimeMs = null,
        };
    }

    private static List<FileNode> BuildDirectoryChildren(string dir, bool onlyMarkdown, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var directories = new List<FileNode>();
        var files = new List<FileNode>();

        List<string> entries;
        try
        {
            entries = Directory.EnumerateFileSystemEntries(dir).ToList();
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or IOException or System.Security.SecurityException)
        {
            return new List<FileNode>(); // unreadable directory: skip silently
        }

        foreach (var entry in entries)
        {
            ct.ThrowIfCancellationRequested();

            string name;
            try { name = Path.GetFileName(entry); }
            catch { continue; }
            if (string.IsNullOrEmpty(name)) continue;

            FileAttributes attributes;
            try { attributes = File.GetAttributes(entry); }
            catch { continue; }

            if ((attributes & FileAttributes.ReparsePoint) != 0) continue; // never list or traverse symlinks/junctions

            if ((attributes & FileAttributes.Directory) != 0)
            {
                if (FsUtil.IgnoredDirNames.Contains(name)) continue;

                string subPath;
                try { subPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(entry)); }
                catch { continue; }

                var children = BuildDirectoryChildren(subPath, onlyMarkdown, ct);
                if (onlyMarkdown && children.Count == 0) continue; // drop directories without markdown/text matches

                long? dirMtimeMs = null;
                try
                {
                    dirMtimeMs = new DateTimeOffset(new DirectoryInfo(entry).LastWriteTimeUtc)
                        .ToUnixTimeMilliseconds();
                }
                catch
                {
                    dirMtimeMs = null; // directory vanished or timestamp unreadable
                }

                directories.Add(new FileNode
                {
                    Name = name,
                    Path = subPath,
                    IsDirectory = true,
                    Children = children,
                    Size = null,
                    MtimeMs = dirMtimeMs,
                });
            }
            else
            {
                var extension = Path.GetExtension(name);
                if (onlyMarkdown && !FsUtil.TextExtensions.Contains(extension)) continue;

                long size;
                long mtimeMs;
                try
                {
                    var info = new FileInfo(entry);
                    if (!info.Exists) continue;
                    size = info.Length;
                    mtimeMs = new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds();
                }
                catch
                {
                    continue; // vanished or unreadable entry
                }

                string filePath;
                try { filePath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(entry)); }
                catch { continue; }

                files.Add(new FileNode
                {
                    Name = name,
                    Path = filePath,
                    IsDirectory = false,
                    Children = null,
                    Size = size,
                    MtimeMs = mtimeMs,
                });
            }
        }

        directories.Sort(CompareNodes);
        files.Sort(CompareNodes);
        directories.AddRange(files);
        return directories;
    }

    private static int CompareNodes(FileNode a, FileNode b)
    {
        var byName = StringComparer.OrdinalIgnoreCase.Compare(a.Name, b.Name);
        return byName != 0 ? byName : StringComparer.Ordinal.Compare(a.Name, b.Name);
    }

    private static string GetDirectoryDisplayName(string rootFull)
    {
        var trimmed = rootFull.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        string name;
        try { name = Path.GetFileName(trimmed); }
        catch { name = string.Empty; }
        return string.IsNullOrEmpty(name) ? rootFull : name;
    }

    // ================================================================== readFile

    public Task<ReadFileResult> ReadFileAsync(string path, CancellationToken ct = default)
    {
        return Task.Run(() => ReadFileCoreAsync(path, ct), ct);
    }

    private async Task<ReadFileResult> ReadFileCoreAsync(string path, CancellationToken ct)
    {
        var full = _policy.EnsureAllowed(path);
        if (Directory.Exists(full))
        {
            throw new BridgeException("NOT_A_FILE", $"目标不是文件（这是一个文件夹）: {full}");
        }

        byte[] raw;
        try
        {
            raw = await FsUtil.ReadAllBytesWithRetryAsync(full, ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (FileNotFoundException ex)
        {
            throw new BridgeException("NOT_FOUND", $"文件不存在: {full}", ex);
        }
        catch (DirectoryNotFoundException ex)
        {
            throw new BridgeException("NOT_FOUND", $"文件不存在（目录不存在）: {full}", ex);
        }
        catch (UnauthorizedAccessException ex)
        {
            throw new BridgeException("ACCESS_DENIED", $"没有权限读取文件: {full}", ex);
        }
        catch (IOException ex)
        {
            throw new BridgeException("IO_ERROR", $"读取文件失败: {full}（{ex.Message}）", ex);
        }

        var decoded = FsUtil.DecodeBytes(raw);
        var mtimeMs = TryGetMtimeMs(full);
        var sha = FsUtil.Sha256Hex(raw);

        // The active file directory is part of the allowed media scope.
        _policy.SetActiveFile(full);

        // Let the watcher know this file already exists with this content, so the first external
        // atomic overwrite (temp -> target) is recognised as an in-place change of a known file.
        _watcher.RememberFile(full, sha, raw.LongLength, mtimeMs);

        return new ReadFileResult
        {
            Path = full,
            Content = decoded.Content,
            Encoding = decoded.Encoding,
            Eol = decoded.Eol,
            Size = raw.LongLength,
            MtimeMs = mtimeMs,
            Sha256 = sha,
        };
    }

    // ================================================================== statFile

    /// <summary>
    /// Lightweight stat for active-tab reconciliation: returns only exists / size / mtimeMs, never
    /// reads content or hashes it. EnsureAllowed runs first, so an outside or symlinked path is
    /// still rejected with FORBIDDEN even when the file does not exist. A directory (or a path that
    /// vanishes mid-stat) is reported as exists = false for this file-oriented RPC.
    /// </summary>
    public Task<StatFileResult> StatFileAsync(string path, CancellationToken ct = default)
    {
        return Task.Run(() =>
        {
            ct.ThrowIfCancellationRequested();
            var full = _policy.EnsureAllowed(path);

            try
            {
                var info = new FileInfo(full);
                if (!info.Exists)
                {
                    return new StatFileResult { Exists = false, Size = null, MtimeMs = null };
                }
                return new StatFileResult
                {
                    Exists = true,
                    Size = info.Length,
                    MtimeMs = new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds(),
                };
            }
            catch (FileNotFoundException)
            {
                return new StatFileResult { Exists = false, Size = null, MtimeMs = null };
            }
            catch (DirectoryNotFoundException)
            {
                return new StatFileResult { Exists = false, Size = null, MtimeMs = null };
            }
            catch (UnauthorizedAccessException ex)
            {
                throw new BridgeException("ACCESS_DENIED", $"没有权限读取文件信息: {full}", ex);
            }
            catch (IOException ex)
            {
                throw new BridgeException("IO_ERROR", $"读取文件信息失败: {full}（{ex.Message}）", ex);
            }
        }, ct);
    }

    // ================================================================== writeFile

    public Task<WriteFileResult> WriteFileAsync(
        string path,
        string content,
        string? encoding,
        string? eol,
        string? baseSha256,
        CancellationToken ct = default)
    {
        return Task.Run(() => WriteFileCoreAsync(path, content, encoding, eol, baseSha256, ct), ct);
    }

    private static string? NormalizeEncoding(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var normalized = value.Trim().ToLowerInvariant();
        if (!FsUtil.AllowedEncodings.Contains(normalized))
        {
            throw new BridgeException("INVALID_PARAMS", $"不支持的编码: {value}（可选 utf8 / utf8-bom / gbk）。");
        }
        return normalized;
    }

    private static string? NormalizeEol(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var normalized = value.Trim().ToUpperInvariant();
        if (normalized != TextEols.Lf && normalized != TextEols.Crlf)
        {
            throw new BridgeException("INVALID_PARAMS", $"不支持的换行符: {value}（可选 LF / CRLF）。");
        }
        return normalized;
    }

    private async Task<WriteFileResult> WriteFileCoreAsync(
        string path,
        string content,
        string? encoding,
        string? eol,
        string? baseSha256,
        CancellationToken ct)
    {
        var full = _policy.EnsureAllowed(path);
        if (Directory.Exists(full))
        {
            throw new BridgeException("NOT_A_FILE", $"目标不是文件（这是一个文件夹）: {full}");
        }

        var requestedEncoding = NormalizeEncoding(encoding);
        var requestedEol = NormalizeEol(eol);
        var expectedBase = string.IsNullOrWhiteSpace(baseSha256) ? null : baseSha256.Trim();

        await _mutationGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            ct.ThrowIfCancellationRequested();

            // ----- read current file for conflict check + encoding/EOL detection
            byte[]? existingRaw = null;
            if (File.Exists(full))
            {
                try
                {
                    existingRaw = await FsUtil.ReadAllBytesWithRetryAsync(full, ct).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    throw;
                }
                catch (FileNotFoundException)
                {
                    existingRaw = null;
                }
                catch (DirectoryNotFoundException)
                {
                    existingRaw = null;
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    if (expectedBase != null)
                    {
                        throw new BridgeException("CONFLICT", "无法确认磁盘文件的当前内容（文件可能被占用），已取消写入，请稍后重试。", ex);
                    }
                    if (ex is UnauthorizedAccessException)
                    {
                        throw new BridgeException("ACCESS_DENIED", $"没有权限读取文件: {full}", ex);
                    }
                    throw new BridgeException("IO_ERROR", $"读取现有文件失败: {full}（{ex.Message}）", ex);
                }
            }

            if (expectedBase != null)
            {
                if (existingRaw == null)
                {
                    throw new BridgeException("CONFLICT", "磁盘文件已被外部移动或删除，当前编辑内容未写入磁盘。请重新载入或另存后再试。");
                }
                var currentSha = FsUtil.Sha256Hex(existingRaw);
                if (!currentSha.Equals(expectedBase, StringComparison.OrdinalIgnoreCase))
                {
                    throw new BridgeException("CONFLICT", "磁盘文件已被外部修改，当前编辑内容未写入磁盘。请查看最新版本后再决定是否覆盖。");
                }
            }

            string effectiveEncoding;
            string effectiveEol;
            if (existingRaw != null)
            {
                var detected = FsUtil.DecodeBytes(existingRaw);
                effectiveEncoding = requestedEncoding ?? detected.Encoding;
                effectiveEol = requestedEol ?? detected.Eol;
            }
            else
            {
                effectiveEncoding = requestedEncoding ?? TextEncodings.Utf8;
                effectiveEol = requestedEol ?? TextEols.Lf;
            }

            // ----- encode (strict GBK / UTF-8 so unencodable characters never silently corrupt data)
            var bytes = FsUtil.EncodeForWrite(content ?? string.Empty, effectiveEncoding, effectiveEol);

            var dir = Path.GetDirectoryName(full);
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir))
            {
                throw new BridgeException("NOT_FOUND", $"目标文件夹不存在: {dir ?? full}");
            }

            // ----- atomic write: unique temp in same directory -> flush to disk -> replace
            var temp = Path.Combine(dir, $".mdr-{Guid.NewGuid():N}.tmp");
            try
            {
                await using (var stream = new FileStream(
                    temp,
                    FileMode.CreateNew,
                    FileAccess.Write,
                    FileShare.None,
                    bufferSize: 4096,
                    options: FileOptions.WriteThrough | FileOptions.Asynchronous))
                {
                    await stream.WriteAsync(bytes.AsMemory(0, bytes.Length), ct).ConfigureAwait(false);
                    await stream.FlushAsync(ct).ConfigureAwait(false);
                    stream.Flush(flushToDisk: true);
                }
                ct.ThrowIfCancellationRequested();
                File.Move(temp, full, overwrite: true);
                temp = string.Empty;
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (UnauthorizedAccessException ex)
            {
                throw new BridgeException("ACCESS_DENIED", $"没有权限写入文件: {full}", ex);
            }
            catch (IOException ex)
            {
                throw new BridgeException("IO_ERROR", $"写入文件失败: {full}（{ex.Message}）", ex);
            }
            finally
            {
                if (!string.IsNullOrEmpty(temp))
                {
                    try { File.Delete(temp); } catch { /* best effort temp cleanup */ }
                }
            }

            var newSha = FsUtil.Sha256Hex(bytes);
            var mtimeMs = TryGetMtimeMs(full);

            // Suppress the watcher echo only for this exact content hash (external writes with a
            // different hash are never suppressed).
            _watcher.SuppressSelfWrite(full, newSha);

            return new WriteFileResult
            {
                Path = full,
                Sha256 = newSha,
                Size = bytes.LongLength,
                MtimeMs = mtimeMs,
                Encoding = effectiveEncoding,
                Eol = effectiveEol,
            };
        }
        finally
        {
            _mutationGate.Release();
        }
    }

    // ================================================================== createFile / createFolder

    public Task<CreateResult> CreateFileAsync(string dirPath, string name, CancellationToken ct = default)
    {
        return Task.Run(() => CreateFileCoreAsync(dirPath, name, ct), ct);
    }

    private async Task<CreateResult> CreateFileCoreAsync(string dirPath, string name, CancellationToken ct)
    {
        var dirFull = _policy.EnsureAllowed(dirPath);
        RequireDirectory(dirFull, "目标文件夹");

        var leaf = ValidateLeafName(name, "文件名");
        var extension = Path.GetExtension(leaf);
        if (extension.Length == 0)
        {
            leaf += ".md";
        }
        else if (!FsUtil.TextExtensions.Contains(extension))
        {
            throw new BridgeException("INVALID_NAME", "只能新建 Markdown 或文本文件（.md / .markdown / .mdx / .txt）。");
        }

        var target = Path.TrimEndingDirectorySeparator(Path.GetFullPath(Path.Combine(dirFull, leaf)));
        if (!_policy.IsWithinAllowedScope(target))
        {
            throw new BridgeException("FORBIDDEN", "目标路径不在已打开的工作区范围内，已拒绝操作。");
        }
        var parent = Path.GetDirectoryName(target);
        if (!string.Equals(parent, dirFull, StringComparison.OrdinalIgnoreCase))
        {
            throw new BridgeException("INVALID_NAME", "文件名不能包含路径分隔符。");
        }

        await _mutationGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            ct.ThrowIfCancellationRequested();
            if (File.Exists(target) || Directory.Exists(target))
            {
                throw new BridgeException("ALREADY_EXISTS", $"已存在同名文件或文件夹: {leaf}");
            }

            try
            {
                using (var stream = new FileStream(
                    target,
                    FileMode.CreateNew,
                    FileAccess.Write,
                    FileShare.None,
                    bufferSize: 4096,
                    options: FileOptions.WriteThrough))
                {
                    stream.Flush(flushToDisk: true);
                }
            }
            catch (IOException ex) when (File.Exists(target) || Directory.Exists(target))
            {
                throw new BridgeException("ALREADY_EXISTS", $"已存在同名文件或文件夹: {leaf}", ex);
            }
            catch (UnauthorizedAccessException ex)
            {
                throw new BridgeException("ACCESS_DENIED", $"没有权限在该文件夹中创建文件: {dirFull}", ex);
            }
            catch (IOException ex)
            {
                throw new BridgeException("IO_ERROR", $"创建文件失败: {ex.Message}", ex);
            }

            _watcher.SuppressSelfWrite(target, FsUtil.EmptySha256); // empty UTF-8 file, no BOM
            return new CreateResult { Path = target, Name = leaf, IsDirectory = false };
        }
        finally
        {
            _mutationGate.Release();
        }
    }

    public Task<CreateResult> CreateFolderAsync(string dirPath, string name, CancellationToken ct = default)
    {
        return Task.Run(() => CreateFolderCoreAsync(dirPath, name, ct), ct);
    }

    private async Task<CreateResult> CreateFolderCoreAsync(string dirPath, string name, CancellationToken ct)
    {
        var dirFull = _policy.EnsureAllowed(dirPath);
        RequireDirectory(dirFull, "目标文件夹");

        var leaf = ValidateLeafName(name, "文件夹名");
        var target = Path.TrimEndingDirectorySeparator(Path.GetFullPath(Path.Combine(dirFull, leaf)));
        if (!_policy.IsWithinAllowedScope(target))
        {
            throw new BridgeException("FORBIDDEN", "目标路径不在已打开的工作区范围内，已拒绝操作。");
        }
        var parent = Path.GetDirectoryName(target);
        if (!string.Equals(parent, dirFull, StringComparison.OrdinalIgnoreCase))
        {
            throw new BridgeException("INVALID_NAME", "文件夹名不能包含路径分隔符。");
        }

        await _mutationGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            ct.ThrowIfCancellationRequested();
            if (File.Exists(target) || Directory.Exists(target))
            {
                throw new BridgeException("ALREADY_EXISTS", $"已存在同名文件或文件夹: {leaf}");
            }

            try
            {
                Directory.CreateDirectory(target);
            }
            catch (UnauthorizedAccessException ex)
            {
                throw new BridgeException("ACCESS_DENIED", $"没有权限在该文件夹中创建子文件夹: {dirFull}", ex);
            }
            catch (IOException ex)
            {
                if (File.Exists(target) || Directory.Exists(target))
                {
                    throw new BridgeException("ALREADY_EXISTS", $"已存在同名文件或文件夹: {leaf}", ex);
                }
                throw new BridgeException("IO_ERROR", $"创建文件夹失败: {ex.Message}", ex);
            }

            if (!Directory.Exists(target))
            {
                throw new BridgeException("IO_ERROR", $"创建文件夹失败: {target}");
            }

            _watcher.SuppressCreatedDirectory(target);
            return new CreateResult { Path = target, Name = leaf, IsDirectory = true };
        }
        finally
        {
            _mutationGate.Release();
        }
    }

    // ================================================================== rename

    public Task<RenameResult> RenameAsync(string path, string newName, CancellationToken ct = default)
    {
        return Task.Run(() => RenameCoreAsync(path, newName, ct), ct);
    }

    private async Task<RenameResult> RenameCoreAsync(string path, string newName, CancellationToken ct)
    {
        var oldFull = _policy.EnsureAllowed(path);

        bool isDirectory;
        if (Directory.Exists(oldFull)) isDirectory = true;
        else if (File.Exists(oldFull)) isDirectory = false;
        else throw new BridgeException("NOT_FOUND", $"文件或文件夹不存在: {oldFull}");

        if (_policy.IsRoot(oldFull))
        {
            throw new BridgeException("ROOT_PROTECTED", "不能重命名已打开的工作区根目录。");
        }

        var leaf = ValidateLeafName(newName, isDirectory ? "文件夹名" : "文件名");
        var parent = Path.GetDirectoryName(oldFull);
        if (string.IsNullOrEmpty(parent))
        {
            throw new BridgeException("FORBIDDEN", "不能重命名磁盘根目录。");
        }

        var newFull = Path.TrimEndingDirectorySeparator(Path.GetFullPath(Path.Combine(parent, leaf)));
        if (!string.Equals(Path.GetDirectoryName(newFull), parent, StringComparison.OrdinalIgnoreCase))
        {
            throw new BridgeException("INVALID_NAME", "新名称不能包含路径分隔符。");
        }
        if (!_policy.IsWithinAllowedScope(newFull))
        {
            throw new BridgeException("FORBIDDEN", "目标路径不在已打开的工作区范围内，已拒绝操作。");
        }

        await _mutationGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            ct.ThrowIfCancellationRequested();

            if (oldFull.Equals(newFull, StringComparison.Ordinal))
            {
                return new RenameResult { OldPath = oldFull, NewPath = oldFull, Name = leaf };
            }

            var caseOnly = oldFull.Equals(newFull, StringComparison.OrdinalIgnoreCase);
            if (!caseOnly && (File.Exists(newFull) || Directory.Exists(newFull)))
            {
                throw new BridgeException("ALREADY_EXISTS", $"已存在同名文件或文件夹: {leaf}");
            }

            try
            {
                if (caseOnly)
                {
                    // Case-only renames need a temporary hop on case-insensitive filesystems.
                    var temp = Path.Combine(parent, $".mdr-rename-{Guid.NewGuid():N}.tmp");
                    if (isDirectory) Directory.Move(oldFull, temp);
                    else File.Move(oldFull, temp);

                    try
                    {
                        if (isDirectory) Directory.Move(temp, newFull);
                        else File.Move(temp, newFull);
                    }
                    catch
                    {
                        try
                        {
                            if (isDirectory) Directory.Move(temp, oldFull);
                            else File.Move(temp, oldFull);
                        }
                        catch
                        {
                            // rollback failed; the error below is still the primary failure
                        }
                        throw;
                    }
                }
                else
                {
                    if (isDirectory) Directory.Move(oldFull, newFull);
                    else File.Move(oldFull, newFull);
                }
            }
            catch (UnauthorizedAccessException ex)
            {
                throw new BridgeException("ACCESS_DENIED", $"没有权限重命名: {oldFull}", ex);
            }
            catch (IOException ex)
            {
                if (File.Exists(newFull) || Directory.Exists(newFull))
                {
                    throw new BridgeException("ALREADY_EXISTS", $"已存在同名文件或文件夹: {leaf}", ex);
                }
                throw new BridgeException("IO_ERROR", $"重命名失败: {ex.Message}", ex);
            }

            _policy.HandlePathRenamed(oldFull, newFull);
            _watcher.SuppressRename(oldFull, newFull, isDirectory);

            return new RenameResult { OldPath = oldFull, NewPath = newFull, Name = leaf };
        }
        finally
        {
            _mutationGate.Release();
        }
    }

    // ================================================================== delete (recycle bin)

    public Task<bool> DeleteAsync(string path, CancellationToken ct = default)
    {
        return Task.Run(() => DeleteCoreAsync(path, ct), ct);
    }

    private async Task<bool> DeleteCoreAsync(string path, CancellationToken ct)
    {
        var full = _policy.EnsureAllowed(path);

        if (_policy.IsRoot(full))
        {
            throw new BridgeException("ROOT_PROTECTED", "不能删除已打开的工作区根目录。请先从工作区中移除该根目录。");
        }

        var rootOfPath = Path.GetPathRoot(full);
        if (!string.IsNullOrEmpty(rootOfPath) &&
            Path.TrimEndingDirectorySeparator(rootOfPath).Equals(full, StringComparison.OrdinalIgnoreCase))
        {
            throw new BridgeException("ROOT_PROTECTED", "不能删除磁盘根目录。");
        }

        bool isDirectory;
        if (Directory.Exists(full)) isDirectory = true;
        else if (File.Exists(full)) isDirectory = false;
        else throw new BridgeException("NOT_FOUND", $"文件或文件夹不存在: {full}");

        await _mutationGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            ct.ThrowIfCancellationRequested();

            try
            {
                if (isDirectory)
                {
                    FileSystem.DeleteDirectory(full, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
                }
                else
                {
                    FileSystem.DeleteFile(full, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
                }
            }
            catch (OperationCanceledException ex)
            {
                throw new BridgeException("CANCELLED", "已取消删除。", ex);
            }
            catch (FileNotFoundException ex)
            {
                throw new BridgeException("NOT_FOUND", $"文件或文件夹不存在: {full}", ex);
            }
            catch (DirectoryNotFoundException ex)
            {
                throw new BridgeException("NOT_FOUND", $"文件或文件夹不存在: {full}", ex);
            }
            catch (UnauthorizedAccessException ex)
            {
                throw new BridgeException("ACCESS_DENIED", $"没有权限删除: {full}", ex);
            }
            catch (IOException ex)
            {
                throw new BridgeException("IO_ERROR", $"无法移入回收站: {full}（{ex.Message}）", ex);
            }

            _watcher.SuppressDeleted(full, isDirectory);
            _policy.HandlePathDeleted(full);
            return true;
        }
        finally
        {
            _mutationGate.Release();
        }
    }

    // ================================================================== revealInExplorer

    public Task<bool> RevealInExplorerAsync(string path, CancellationToken ct = default)
    {
        return Task.Run(() =>
        {
            var full = _policy.EnsureAllowed(path);
            if (!File.Exists(full) && !Directory.Exists(full))
            {
                throw new BridgeException("NOT_FOUND", $"文件或文件夹不存在: {full}");
            }
            if (full.Contains('"'))
            {
                throw new BridgeException("INVALID_PATH", "路径中包含非法字符，无法在资源管理器中显示。");
            }

            try
            {
                // ArgumentList applies the Windows quoting rules, so a trailing backslash (drive /
                // UNC root) or spaces in the path can no longer break or inject into the arguments.
                var startInfo = new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    UseShellExecute = false,
                };
                if (full.EndsWith(Path.DirectorySeparatorChar) || full.EndsWith(Path.AltDirectorySeparatorChar))
                {
                    // Drive / UNC root: a root cannot be selected in its parent, so open the folder.
                    startInfo.ArgumentList.Add(full);
                }
                else
                {
                    startInfo.ArgumentList.Add("/select,");
                    startInfo.ArgumentList.Add(full);
                }
                Process.Start(startInfo);
                return true;
            }
            catch (Exception ex) when (ex is Win32Exception or InvalidOperationException or IOException)
            {
                throw new BridgeException("IO_ERROR", $"无法打开资源管理器: {ex.Message}", ex);
            }
        }, ct);
    }

    // ================================================================== searchContent

    private sealed class SearchState
    {
        public int FilesScanned;
        public bool Truncated;
    }

    public Task<SearchResult> SearchContentAsync(string rootPath, string query, bool caseSensitive, CancellationToken ct = default)
    {
        return Task.Run(() => SearchCoreAsync(rootPath, query ?? string.Empty, caseSensitive, ct), ct);
    }

    public Task<SearchResult> SearchContentMultiAsync(IReadOnlyList<string> rootPaths, string query, bool caseSensitive, CancellationToken ct = default)
    {
        return Task.Run(() => SearchMultiCoreAsync(rootPaths, query ?? string.Empty, caseSensitive, ct), ct);
    }

    private async Task<SearchResult> SearchCoreAsync(string rootPath, string query, bool caseSensitive, CancellationToken ct)
    {
        var rootFull = _policy.EnsureAllowed(rootPath);
        RequireDirectory(rootFull, "搜索根目录");

        var state = new SearchState();
        var hits = new List<SearchHit>();
        if (query.Length == 0)
        {
            return new SearchResult { Hits = hits, Truncated = false, FilesScanned = 0 };
        }

        var comparison = caseSensitive ? StringComparison.Ordinal : StringComparison.OrdinalIgnoreCase;
        var seenFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        await SearchDirectoryAsync(rootFull, rootFull, query, comparison, hits, state, seenFiles, ct).ConfigureAwait(false);
        return new SearchResult { Hits = hits, Truncated = state.Truncated, FilesScanned = state.FilesScanned };
    }

    private async Task<SearchResult> SearchMultiCoreAsync(IReadOnlyList<string> rootPaths, string query, bool caseSensitive, CancellationToken ct)
    {
        var state = new SearchState();
        var hits = new List<SearchHit>();
        if (query.Length == 0 || rootPaths.Count == 0)
        {
            return new SearchResult { Hits = hits, Truncated = false, FilesScanned = 0 };
        }

        // Single-root callers still get strict directory validation errors.
        if (rootPaths.Count == 1)
        {
            return await SearchCoreAsync(rootPaths[0], query, caseSensitive, ct).ConfigureAwait(false);
        }

        var comparison = caseSensitive ? StringComparison.Ordinal : StringComparison.OrdinalIgnoreCase;
        var seenRoots = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var seenFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var validRootCount = 0;
        Exception? lastRootError = null;

        foreach (var rawRoot in rootPaths)
        {
            if (state.Truncated) break;
            ct.ThrowIfCancellationRequested();
            if (string.IsNullOrWhiteSpace(rawRoot)) continue;

            string rootFull;
            try
            {
                rootFull = _policy.EnsureAllowed(rawRoot);
                RequireDirectory(rootFull, "搜索根目录");
            }
            catch (Exception ex) when (ex is BridgeException or IOException or UnauthorizedAccessException)
            {
                lastRootError = ex;
                continue; // skip unreachable / vanished root when searching across multiple roots
            }

            if (!seenRoots.Add(rootFull)) continue;
            validRootCount++;
            await SearchDirectoryAsync(rootFull, rootFull, query, comparison, hits, state, seenFiles, ct).ConfigureAwait(false);
        }

        if (validRootCount == 0 && lastRootError != null)
        {
            throw lastRootError;
        }

        return new SearchResult { Hits = hits, Truncated = state.Truncated, FilesScanned = state.FilesScanned };
    }

    private async Task SearchDirectoryAsync(
        string rootFull,
        string dir,
        string query,
        StringComparison comparison,
        List<SearchHit> hits,
        SearchState state,
        HashSet<string> seenFiles,
        CancellationToken ct)
    {
        if (state.Truncated) return;
        ct.ThrowIfCancellationRequested();

        List<string> entries;
        try
        {
            entries = Directory.EnumerateFileSystemEntries(dir).ToList();
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or IOException or System.Security.SecurityException)
        {
            return; // skip unreadable directories
        }
        entries.Sort(StringComparer.OrdinalIgnoreCase);

        var subDirectories = new List<string>();
        var files = new List<string>();

        foreach (var entry in entries)
        {
            ct.ThrowIfCancellationRequested();

            string name;
            try { name = Path.GetFileName(entry); }
            catch { continue; }

            FileAttributes attributes;
            try { attributes = File.GetAttributes(entry); }
            catch { continue; }

            if ((attributes & FileAttributes.Directory) != 0)
            {
                if (FsUtil.IgnoredDirNames.Contains(name)) continue;
                if ((attributes & FileAttributes.ReparsePoint) != 0) continue; // skip reparse-point dirs to avoid cycles
                subDirectories.Add(entry);
            }
            else
            {
                if ((attributes & FileAttributes.ReparsePoint) != 0) continue; // keep search inside the real tree
                if (!FsUtil.TextExtensions.Contains(Path.GetExtension(name))) continue;
                files.Add(entry);
            }
        }

        foreach (var file in files)
        {
            if (state.Truncated) return;
            ct.ThrowIfCancellationRequested();

            string fullFile;
            try { fullFile = Path.TrimEndingDirectorySeparator(Path.GetFullPath(file)); }
            catch { continue; }
            if (!seenFiles.Add(fullFile)) continue; // avoid duplicate hits across nested roots

            long length;
            try
            {
                var info = new FileInfo(fullFile);
                if (!info.Exists) continue;
                length = info.Length;
            }
            catch
            {
                continue;
            }
            if (length > FsUtil.MaxSearchFileBytes) continue; // skip files larger than 5 MB

            byte[] raw;
            try
            {
                raw = await FsUtil.ReadAllBytesWithRetryAsync(fullFile, ct, maxAttempts: 3, delayMs: 60).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch
            {
                continue; // locked / unreadable file: skip gracefully
            }

            var decoded = FsUtil.DecodeBytes(raw);
            state.FilesScanned++;

            var lines = decoded.Content.Split('\n');
            for (var i = 0; i < lines.Length; i++)
            {
                var line = lines[i];
                var index = line.IndexOf(query, comparison);
                if (index < 0) continue;

                if (hits.Count >= FsUtil.MaxSearchHits)
                {
                    state.Truncated = true;
                    return;
                }

                hits.Add(new SearchHit
                {
                    Path = fullFile,
                    RelativePath = Path.GetRelativePath(rootFull, fullFile).Replace('\\', '/'),
                    RootPath = rootFull,
                    Line = i + 1,
                    Column = index + 1,
                    LineText = BuildSnippet(line, index, query.Length),
                });
            }
        }

        foreach (var subDirectory in subDirectories)
        {
            if (state.Truncated) return;
            await SearchDirectoryAsync(rootFull, subDirectory, query, comparison, hits, state, seenFiles, ct).ConfigureAwait(false);
        }
    }

    private static string BuildSnippet(string line, int matchIndex, int matchLength)
    {
        if (line.Length <= FsUtil.MaxSnippetLength) return line;

        var window = Math.Max(FsUtil.MaxSnippetLength, matchLength + 40);
        const int contextBefore = 60;
        var start = Math.Max(0, matchIndex - contextBefore);
        var end = Math.Min(line.Length, start + window);
        if (end - start < window) start = Math.Max(0, end - window);

        var snippet = line.Substring(start, end - start);
        if (start > 0) snippet = "…" + snippet;
        if (end < line.Length) snippet += "…";
        return snippet;
    }

    // ================================================================== helpers

    private static void RequireDirectory(string full, string what)
    {
        FileAttributes attributes;
        try
        {
            attributes = File.GetAttributes(full);
        }
        catch (FileNotFoundException ex)
        {
            throw new BridgeException("NOT_FOUND", $"{what}不存在: {full}", ex);
        }
        catch (DirectoryNotFoundException ex)
        {
            throw new BridgeException("NOT_FOUND", $"{what}不存在: {full}", ex);
        }
        catch (UnauthorizedAccessException ex)
        {
            throw new BridgeException("ACCESS_DENIED", $"没有权限访问{what}: {full}", ex);
        }
        catch (IOException ex)
        {
            throw new BridgeException("IO_ERROR", $"无法访问{what}: {full}（{ex.Message}）", ex);
        }

        if ((attributes & FileAttributes.Directory) == 0)
        {
            throw new BridgeException("NOT_A_DIRECTORY", $"目标不是文件夹: {full}");
        }
    }

    private static long TryGetMtimeMs(string path)
    {
        try
        {
            return new DateTimeOffset(File.GetLastWriteTimeUtc(path)).ToUnixTimeMilliseconds();
        }
        catch
        {
            return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        }
    }

    private static string ValidateLeafName(string? raw, string what)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            throw new BridgeException("INVALID_NAME", $"{what}不能为空。");
        }

        var name = raw.Trim();
        if (name.Length > 200)
        {
            throw new BridgeException("INVALID_NAME", $"{what}过长（最多 200 个字符）。");
        }
        if (name == "." || name == "..")
        {
            throw new BridgeException("INVALID_NAME", $"{what}无效。");
        }

        if (name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
        {
            throw new BridgeException("INVALID_NAME", $"{what}包含非法字符（不能包含 \\ / : * ? \" < > | 等字符）。");
        }
        foreach (var ch in name)
        {
            if (char.IsControl(ch))
            {
                throw new BridgeException("INVALID_NAME", $"{what}包含非法控制字符。");
            }
        }
        if (name.EndsWith('.') || name.EndsWith(' '))
        {
            throw new BridgeException("INVALID_NAME", $"{what}不能以空格或点结尾。");
        }
        if (IsReservedDeviceName(name))
        {
            throw new BridgeException("INVALID_NAME", $"{what}使用了系统保留名称（如 CON、NUL、COM1 等）。");
        }
        return name;
    }

    private static bool IsReservedDeviceName(string name)
    {
        var stem = name;
        var dot = stem.IndexOf('.');
        if (dot >= 0) stem = stem.Substring(0, dot);
        stem = stem.TrimEnd(' ');
        if (stem.Length == 0) return false;

        if (stem.Equals("CON", StringComparison.OrdinalIgnoreCase) ||
            stem.Equals("PRN", StringComparison.OrdinalIgnoreCase) ||
            stem.Equals("AUX", StringComparison.OrdinalIgnoreCase) ||
            stem.Equals("NUL", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        if (stem.Length == 4 &&
            (stem.StartsWith("COM", StringComparison.OrdinalIgnoreCase) || stem.StartsWith("LPT", StringComparison.OrdinalIgnoreCase)) &&
            stem[3] >= '1' && stem[3] <= '9')
        {
            return true;
        }
        return false;
    }
}
